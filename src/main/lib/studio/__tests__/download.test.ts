import { mkdtemp, readFile, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { AUDIO_MAX_BYTES, downloadToFile } from "../download"
import { StudioFailure } from "../errors"

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)])

const publicResolve = async (host: string) => (host === "internal.test" ? ["10.0.0.5"] : ["93.184.216.34"])
let dir: string
let dest: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "gora-studio-dl-")); dest = join(dir, "out.part") })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

interface Call { url: string; authorization: string | null }
/** A fetch that answers per host and records what it was asked. */
function fakeFetch(answer: (url: URL) => Response) {
  const calls: Call[] = []
  const impl = (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input))
    calls.push({ url: url.toString(), authorization: (init?.headers as Record<string, string> | undefined)?.Authorization ?? null })
    expect(init?.redirect).toBe("manual")
    return answer(url)
  }) as typeof fetch
  return { impl, calls }
}

const image = (headers: Record<string, string> = { "content-type": "image/png" }) => new Response(PNG, { status: 200, headers })
const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } })
const code = async (promise: Promise<unknown>) => ((await promise.catch((e) => e)) as StudioFailure).code

describe("studio download", () => {
  it("stores a picture and reports its type from the bytes", async () => {
    const { impl } = fakeFetch(() => image())
    const result = await downloadToFile("https://cdn.example.com/a.png", { kind: "image", destPath: dest, fetch: impl, resolve: publicResolve })
    expect(result).toEqual({ bytes: PNG.length, mime: "image/png" })
    expect((await readFile(dest)).equals(PNG)).toBe(true)
  })

  it("accepts an unlabeled answer when the bytes are a picture, and refuses a page", async () => {
    const unlabeled = fakeFetch(() => image({ "content-type": "application/octet-stream" }))
    expect((await downloadToFile("https://cdn.example.com/a", { kind: "image", destPath: dest, fetch: unlabeled.impl, resolve: publicResolve })).mime).toBe("image/png")
    const page = fakeFetch(() => new Response("<html>nope</html>", { headers: { "content-type": "text/html" } }))
    expect(await code(downloadToFile("https://cdn.example.com/a", { kind: "image", destPath: dest, fetch: page.impl, resolve: publicResolve }))).toBe("download-failed")
    const lying = fakeFetch(() => new Response("<html>nope</html>", { headers: { "content-type": "image/png" } }))
    expect(await code(downloadToFile("https://cdn.example.com/a", { kind: "image", destPath: dest, fetch: lying.impl, resolve: publicResolve }))).toBe("download-failed")
    await expect(stat(dest)).rejects.toThrow()
  })

  it("refuses anything but a public https address, before any request", async () => {
    const { impl, calls } = fakeFetch(() => image())
    for (const url of ["http://cdn.example.com/a.png", "https://127.0.0.1/a.png", "https://10.1.2.3/a.png", "https://169.254.169.254/latest/meta-data", "https://[::1]/a.png",
      "https://localhost/a.png", "https://printer.local/a.png", "https://intranet/a.png", "https://internal.test/a.png", "https://user:pw@cdn.example.com/a.png", "ftp://cdn.example.com/a.png", "not a url"]) {
      expect(await code(downloadToFile(url, { kind: "image", destPath: dest, fetch: impl, resolve: publicResolve })), url).toBe("download-failed")
    }
    expect(calls).toEqual([])
  })

  it("refuses a redirect into a private network", async () => {
    const { impl, calls } = fakeFetch((url) => (url.hostname === "cdn.example.com" ? redirect("https://internal.test/a.png") : image()))
    expect(await code(downloadToFile("https://cdn.example.com/a.png", { kind: "image", destPath: dest, fetch: impl, resolve: publicResolve }))).toBe("download-failed")
    expect(calls).toHaveLength(1)
  })

  it("follows at most three redirects", async () => {
    const hops = (n: number) => fakeFetch((url) => (url.pathname === `/h${n}` ? image() : redirect(`/h${Number(url.pathname.slice(2)) + 1}`)))
    const three = hops(3)
    expect((await downloadToFile("https://cdn.example.com/h0", { kind: "image", destPath: dest, fetch: three.impl, resolve: publicResolve })).bytes).toBe(PNG.length)
    expect(three.calls).toHaveLength(4)
    const four = hops(4)
    expect(await code(downloadToFile("https://cdn.example.com/h0", { kind: "image", destPath: dest, fetch: four.impl, resolve: publicResolve }))).toBe("download-failed")
  })

  it("sends the provider's Authorization only to its own host, and loses it after a redirect elsewhere", async () => {
    const own = (url: URL) => (url.hostname === "api.provider.test" ? "Bearer secret-token" : null)
    const direct = fakeFetch(() => image())
    await downloadToFile("https://api.provider.test/content", { kind: "image", destPath: dest, fetch: direct.impl, resolve: publicResolve, authorization: own })
    expect(direct.calls[0]!.authorization).toBe("Bearer secret-token")
    const elsewhere = fakeFetch((url) => (url.hostname === "api.provider.test" ? redirect("https://storage.other.test/file.png") : image()))
    await downloadToFile("https://api.provider.test/content", { kind: "image", destPath: dest, fetch: elsewhere.impl, resolve: publicResolve, authorization: own })
    expect(elsewhere.calls.map((c) => c.authorization)).toEqual(["Bearer secret-token", null])
    const foreign = fakeFetch(() => image())
    await downloadToFile("https://cdn.example.com/a.png", { kind: "image", destPath: dest, fetch: foreign.impl, resolve: publicResolve, authorization: own })
    expect(foreign.calls[0]!.authorization).toBeNull()
  })

  it("enforces the size cap from the header and while streaming, and leaves no file", async () => {
    const declared = fakeFetch(() => new Response(PNG, { headers: { "content-type": "image/png", "content-length": "999999999" } }))
    expect(await code(downloadToFile("https://cdn.example.com/a.png", { kind: "image", destPath: dest, fetch: declared.impl, resolve: publicResolve, maxBytes: 1000 }))).toBe("too-large")
    const stream = new ReadableStream({ start(controller) { controller.enqueue(PNG); controller.enqueue(Buffer.alloc(5000)); controller.close() } })
    const streamed = fakeFetch(() => new Response(stream, { headers: { "content-type": "image/png" } }))
    expect(await code(downloadToFile("https://cdn.example.com/a.png", { kind: "image", destPath: dest, fetch: streamed.impl, resolve: publicResolve, maxBytes: 1000 }))).toBe("too-large")
    await expect(stat(dest)).rejects.toThrow()
  })

  it("reports an HTTP failure as a download failure", async () => {
    const { impl } = fakeFetch(() => new Response("gone", { status: 410 }))
    const error = (await downloadToFile("https://cdn.example.com/a.png", { kind: "image", destPath: dest, fetch: impl, resolve: publicResolve }).catch((e) => e)) as StudioFailure
    expect(error.code).toBe("download-failed")
    expect(error.message).toContain("410")
  })
})

describe("studio download: audio", () => {
  const MP3 = Buffer.concat([Buffer.from("ID3\u0004\u0000", "latin1"), Buffer.alloc(64, 7)])
  const sound = (body: Buffer, headers: Record<string, string> = { "content-type": "audio/mpeg" }) => new Response(new Uint8Array(body), { status: 200, headers })

  it("stores audio and reports its type from the bytes", async () => {
    const { impl } = fakeFetch(() => sound(MP3))
    const result = await downloadToFile("https://cdn.example.com/a.mp3", { kind: "audio", destPath: dest, fetch: impl, resolve: publicResolve })
    expect(result).toEqual({ bytes: MP3.length, mime: "audio/mpeg" })
    expect((await readFile(dest)).equals(MP3)).toBe(true)
  })

  it("accepts a webm or mp4 container for audio (the job runner relabels it after a probe), but not for an image", async () => {
    const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(40)])
    const { impl } = fakeFetch(() => sound(webm, { "content-type": "audio/webm" }))
    expect((await downloadToFile("https://cdn.example.com/a.webm", { kind: "audio", destPath: dest, fetch: impl, resolve: publicResolve })).mime).toBe("video/webm")
    expect(await code(downloadToFile("https://cdn.example.com/a.webm", { kind: "image", destPath: dest, fetch: impl, resolve: publicResolve }))).toBe("download-failed")
  })

  it("refuses a picture or a page where audio was expected, and leaves no file behind", async () => {
    const { impl } = fakeFetch(() => image({}))
    expect(await code(downloadToFile("https://cdn.example.com/a.mp3", { kind: "audio", destPath: dest, fetch: impl, resolve: publicResolve }))).toBe("download-failed")
    await expect(stat(dest)).rejects.toThrow()
    const page = fakeFetch(() => sound(Buffer.from("<html>nope</html>"), { "content-type": "text/html" }))
    expect(await code(downloadToFile("https://cdn.example.com/a.mp3", { kind: "audio", destPath: dest, fetch: page.impl, resolve: publicResolve }))).toBe("download-failed")
  })

  it("caps audio at 200 MB, by the declared length and while streaming", async () => {
    expect(AUDIO_MAX_BYTES).toBe(200 * 1024 * 1024)
    const { impl } = fakeFetch(() => sound(MP3, { "content-type": "audio/mpeg", "content-length": String(AUDIO_MAX_BYTES + 1) }))
    expect(await code(downloadToFile("https://cdn.example.com/a.mp3", { kind: "audio", destPath: dest, fetch: impl, resolve: publicResolve }))).toBe("too-large")
    const small = fakeFetch(() => sound(Buffer.concat([MP3, Buffer.alloc(100)])))
    expect(await code(downloadToFile("https://cdn.example.com/a.mp3", { kind: "audio", destPath: dest, fetch: small.impl, resolve: publicResolve, maxBytes: 100 }))).toBe("too-large")
  })

  it("still refuses a private address for audio", async () => {
    const { impl, calls } = fakeFetch(() => sound(MP3))
    expect(await code(downloadToFile("https://internal.test/a.mp3", { kind: "audio", destPath: dest, fetch: impl, resolve: publicResolve }))).toBe("download-failed")
    expect(calls).toEqual([])
  })
})
