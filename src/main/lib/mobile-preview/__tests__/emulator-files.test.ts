import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { FileJobError, MAX_TEXT_BYTES, downloadVerified, extractZip, fetchTextSafe } from "../emulator-files"

const dirs: string[] = []
const tmp = async () => { const d = await mkdtemp(join(tmpdir(), "ef-")); dirs.push(d); return d }
afterEach(async () => { for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true }) })
const sha1 = (b: Buffer) => createHash("sha1").update(b).digest("hex")
const URL_OK = "https://dl.google.com/android/repository/x.zip"

/** A fetch that serves `body` and honours Range, optionally dropping the connection after `cut` bytes the first time. */
function fakeFetch(body: Buffer, state: { cut?: number; calls: Array<string | null>; ignoreRange?: boolean; badRange?: number }): typeof fetch {
  return (async (_url: unknown, init?: { headers?: Record<string, string> }) => {
    const range = init?.headers?.Range ?? null
    state.calls.push(range)
    const start = range && !state.ignoreRange ? Number(/bytes=(\d+)-/.exec(range)![1]) : 0
    let chunk = body.subarray(start)
    let failAfter = false
    if (state.cut !== undefined && start === 0) { chunk = chunk.subarray(0, state.cut); failAfter = true; state.cut = undefined }
    const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(chunk)); if (failAfter) setTimeout(() => c.error(new Error("connection reset")), 15); else c.close() } })
    const partial = Boolean(range && !state.ignoreRange)
    return new Response(stream, { status: partial ? 206 : 200, headers: partial ? { "content-range": `bytes ${state.badRange ?? start}-${body.length - 1}/${body.length}` } : {} })
  }) as never
}

describe("downloadVerified", () => {
  it("downloads, verifies the sha1 and renames", async () => {
    const dir = await tmp(); const body = Buffer.alloc(5000, 7)
    const seen: number[] = []
    await downloadVerified({ url: URL_OK, dest: join(dir, "a.zip"), size: body.length, sha1: sha1(body), onBytes: (n) => seen.push(n), fetch: fakeFetch(body, { calls: [] }), sleep: async () => undefined })
    expect((await readFile(join(dir, "a.zip"))).equals(body)).toBe(true)
    expect(seen.at(-1)).toBe(body.length)
    await expect(stat(join(dir, "a.zip.part"))).rejects.toBeTruthy()
  })

  it("resumes from the bytes already on disk (Range) after a dropped connection", async () => {
    const dir = await tmp(); const body = Buffer.from(Array.from({ length: 9000 }, (_, i) => i % 251))
    const state = { cut: 4000, calls: [] as Array<string | null> }
    await downloadVerified({ url: URL_OK, dest: join(dir, "a.zip"), size: body.length, sha1: sha1(body), onBytes: () => undefined, fetch: fakeFetch(body, state), sleep: async () => undefined })
    expect(state.calls[0]).toBeNull()
    expect(state.calls[1]).toMatch(/^bytes=\d+-$/)
    expect((await readFile(join(dir, "a.zip"))).equals(body)).toBe(true)
  })

  it("continues an earlier run's .part file", async () => {
    const dir = await tmp(); const body = Buffer.alloc(6000, 3)
    await writeFile(join(dir, "a.zip.part"), body.subarray(0, 2500))
    const state = { calls: [] as Array<string | null> }
    await downloadVerified({ url: URL_OK, dest: join(dir, "a.zip"), size: body.length, sha1: sha1(body), onBytes: () => undefined, fetch: fakeFetch(body, state) })
    expect(state.calls).toEqual(["bytes=2500-"])
  })

  it("a server that ignores Range starts over instead of corrupting the file", async () => {
    const dir = await tmp(); const body = Buffer.alloc(4000, 9)
    await writeFile(join(dir, "a.zip.part"), body.subarray(0, 1000))
    await downloadVerified({ url: URL_OK, dest: join(dir, "a.zip"), size: body.length, sha1: sha1(body), onBytes: () => undefined, fetch: fakeFetch(body, { calls: [], ignoreRange: true }) })
    expect((await readFile(join(dir, "a.zip"))).equals(body)).toBe(true)
  })

  it("a wrong checksum discards the file and says CHECKSUM", async () => {
    const dir = await tmp(); const body = Buffer.alloc(3000, 1)
    await expect(downloadVerified({ url: URL_OK, dest: join(dir, "a.zip"), size: body.length, sha1: "0".repeat(40), onBytes: () => undefined, fetch: fakeFetch(body, { calls: [] }), sleep: async () => undefined })).rejects.toMatchObject({ code: "CHECKSUM" })
    await expect(stat(join(dir, "a.zip"))).rejects.toBeTruthy()
    await expect(stat(join(dir, "a.zip.part"))).rejects.toBeTruthy()
  })

  it("refuses another host and redirects to one", async () => {
    const dir = await tmp()
    await expect(downloadVerified({ url: "https://evil.example/x.zip", dest: join(dir, "a.zip"), size: 10, sha1: "0".repeat(40), onBytes: () => undefined, fetch: (async () => new Response("x")) as never, attempts: 1 })).rejects.toBeInstanceOf(FileJobError)
    const redirect = (async () => new Response(null, { status: 302, headers: { location: "https://evil.example/y" } })) as never
    await expect(downloadVerified({ url: URL_OK, dest: join(dir, "b.zip"), size: 10, sha1: "0".repeat(40), onBytes: () => undefined, fetch: redirect, attempts: 1 })).rejects.toMatchObject({ code: "DOWNLOAD" })
  })
})

function makeZip(path: string, script: string) { execFileSync("python3", ["-I", "-c", script, path]) }

describe("extractZip", () => {
  it("drops the top folder, keeps the executable bit and nests files", async () => {
    const dir = await tmp()
    makeZip(join(dir, "ok.zip"), `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w") as z:
    i = zipfile.ZipInfo("emulator/emulator"); i.external_attr = 0o755 << 16; z.writestr(i, "bin")
    i = zipfile.ZipInfo("emulator/lib/a.so"); i.external_attr = 0o644 << 16; z.writestr(i, "lib")
`)
    await extractZip(join(dir, "ok.zip"), join(dir, "out"), 1 << 20)
    expect((await stat(join(dir, "out", "emulator"))).mode & 0o111).not.toBe(0)
    expect(await readFile(join(dir, "out", "lib", "a.so"), "utf8")).toBe("lib")
  })

  it("refuses a path that climbs out, a symlink and an oversized archive", async () => {
    const dir = await tmp()
    makeZip(join(dir, "evil.zip"), `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w") as z:
    z.writestr("top/../../escape.txt", "x")
`)
    await expect(extractZip(join(dir, "evil.zip"), join(dir, "o1"), 1 << 20)).rejects.toMatchObject({ code: "EXTRACT" })
    await expect(stat(join(dir, "escape.txt"))).rejects.toBeTruthy()
    makeZip(join(dir, "link.zip"), `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w") as z:
    i = zipfile.ZipInfo("top/link"); i.external_attr = (0o120777 << 16); z.writestr(i, "/etc/passwd")
`)
    await expect(extractZip(join(dir, "link.zip"), join(dir, "o2"), 1 << 20)).rejects.toMatchObject({ code: "EXTRACT" })
    makeZip(join(dir, "big.zip"), `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w") as z:
    z.writestr("top/big", "x" * 5000)
`)
    await expect(extractZip(join(dir, "big.zip"), join(dir, "o3"), 1000)).rejects.toMatchObject({ code: "EXTRACT" })
    await mkdir(join(dir, "keep"), { recursive: true })
  })
})

describe("Content-Range on resume", () => {
  it("a 206 that starts somewhere else is not appended: the .part is dropped and the download restarts clean", async () => {
    const dir = await tmp(); const body = Buffer.from(Array.from({ length: 6000 }, (_, i) => i % 241))
    await writeFile(join(dir, "a.zip.part"), body.subarray(0, 2000))
    const state = { calls: [] as Array<string | null>, badRange: 100 }
    const wrapped: typeof fetch = ((url: string, init: never) => { const r = fakeFetch(body, state)(url, init); state.badRange = undefined as never; return r }) as never
    await downloadVerified({ url: URL_OK, dest: join(dir, "a.zip"), size: body.length, sha1: sha1(body), onBytes: () => undefined, fetch: wrapped, sleep: async () => undefined })
    expect(state.calls).toEqual(["bytes=2000-", null])
    expect((await readFile(join(dir, "a.zip"))).equals(body)).toBe(true)
  })
})

describe("fetchTextSafe", () => {
  const ok = (text: string, init: ResponseInit = {}) => new Response(text, { status: 200, ...init })
  it("follows a redirect inside Google's host and returns the text", async () => {
    const seen: string[] = []
    const f = (async (url: string) => { seen.push(url); return seen.length === 1 ? new Response(null, { status: 302, headers: { location: "/android/repository/other.xml" } }) : ok("<x/>") }) as never
    expect(await fetchTextSafe("https://dl.google.com/android/repository/a.xml", undefined, f)).toBe("<x/>")
    expect(seen[1]).toBe("https://dl.google.com/android/repository/other.xml")
  })
  it("refuses a redirect to another host, and does not fetch it", async () => {
    const seen: string[] = []
    const f = (async (url: string) => { seen.push(url); return new Response(null, { status: 302, headers: { location: "https://evil.example/x.xml" } }) }) as never
    await expect(fetchTextSafe("https://dl.google.com/android/repository/a.xml", undefined, f)).rejects.toThrow(/Google/)
    expect(seen).toEqual(["https://dl.google.com/android/repository/a.xml"])
  })
  it("caps the body, by declared length and by what actually arrives", async () => {
    await expect(fetchTextSafe("https://dl.google.com/a.xml", undefined, (async () => ok("x", { headers: { "content-length": String(MAX_TEXT_BYTES + 1) } })) as never)).rejects.toThrow(/larger/)
    await expect(fetchTextSafe("https://dl.google.com/a.xml", undefined, (async () => ok("x".repeat(MAX_TEXT_BYTES + 10))) as never)).rejects.toThrow(/larger/)
  })
  it("still times out when the caller passes a signal", async () => {
    const f = ((_u: string, init: { signal: AbortSignal }) => new Promise((_r, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))))) as never
    await expect(fetchTextSafe("https://dl.google.com/a.xml", new AbortController().signal, f, 30)).rejects.toThrow(/abort/)
  })
})
