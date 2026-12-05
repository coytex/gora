import { createHash } from "node:crypto"
import { access, lstat, mkdir, readFile, readlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mkdtemp, rm } from "node:fs/promises"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { StudioEngineFile } from "../../../../../../shared/studio-engines"
import { downloadHfFiles, placeInHubCache, verifyHubSnapshot } from "../download"

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex")
const COMMIT = "b".repeat(40)
const DATA = Buffer.alloc(3000, 7)
const ref = (over: Partial<StudioEngineFile> = {}): StudioEngineFile => ({ repo: "a/b", revision: COMMIT, path: "dir/model.gguf", bytes: DATA.length, sha256: sha(DATA), ...over })

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "hf-dl-")) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

interface Hop { url: string; auth: string | null; range: string | null }

/** huggingface.co redirects to its CDN, which serves the bytes. */
function cdn(body: () => Buffer, options: { status?: number; redirectTo?: string } = {}) {
  const hops: Hop[] = []
  const fetchImpl = (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input))
    const headers = (init?.headers ?? {}) as Record<string, string>
    hops.push({ url: url.toString(), auth: headers.Authorization ?? null, range: headers.Range ?? null })
    if (options.status) return new Response("no", { status: options.status })
    if (url.hostname === "huggingface.co") return new Response(null, { status: 302, headers: { location: options.redirectTo ?? "https://cdn-lfs.huggingface.co/blob/xyz" } })
    return new Response(body() as unknown as BodyInit, { status: 200 })
  }) as typeof fetch
  return { hops, fetchImpl }
}

const noop = () => undefined

describe("downloadHfFiles", () => {
  it("downloads at the pinned commit, sends the token to huggingface.co only, and verifies the sha256", async () => {
    const server = cdn(() => DATA)
    const progress: number[] = []
    await downloadHfFiles({ jobs: [{ ref: ref(), dir: join(dir, "m"), name: "model.gguf" }], token: "hf_tok", fetch: server.fetchImpl, signal: new AbortController().signal, report: (p) => { if (p.bytes !== undefined) progress.push(p.bytes) } })
    expect(server.hops.map((h) => h.url)).toEqual([`https://huggingface.co/a/b/resolve/${COMMIT}/dir/model.gguf`, "https://cdn-lfs.huggingface.co/blob/xyz"])
    expect(server.hops.map((h) => h.auth)).toEqual(["Bearer hf_tok", null])
    expect((await readFile(join(dir, "m", "model.gguf"))).equals(DATA)).toBe(true)
    expect(progress.at(-1)).toBe(DATA.length)
  })

  it("sends no Authorization header without a token", async () => {
    const server = cdn(() => DATA)
    await downloadHfFiles({ jobs: [{ ref: ref(), dir, name: "m.gguf" }], token: null, fetch: server.fetchImpl, signal: new AbortController().signal, report: noop })
    expect(server.hops.every((h) => h.auth === null)).toBe(true)
  })

  it("a sha256 mismatch deletes the file, tries once more, then fails for good", async () => {
    const bad = Buffer.from(DATA)
    bad[0] = 1
    const server = cdn(() => bad)
    await expect(downloadHfFiles({ jobs: [{ ref: ref(), dir, name: "m.gguf" }], token: null, fetch: server.fetchImpl, signal: new AbortController().signal, report: noop })).rejects.toMatchObject({ code: "download-failed", message: expect.stringContaining("checksum") })
    await expect(access(join(dir, "m.gguf"))).rejects.toThrow()
    await expect(access(join(dir, "m.gguf.part"))).rejects.toThrow()
    expect(server.hops.filter((h) => h.url.startsWith("https://huggingface.co")).length).toBe(2)
  })

  it("a file without a published checksum is size-checked", async () => {
    const server = cdn(() => DATA)
    await downloadHfFiles({ jobs: [{ ref: ref({ sha256: "", bytes: DATA.length }), dir, name: "config.json" }], token: null, fetch: server.fetchImpl, signal: new AbortController().signal, report: noop })
    expect((await readFile(join(dir, "config.json"))).length).toBe(DATA.length)
  })

  it("a 403 means «token and accepted terms», without retrying", async () => {
    const server = cdn(() => DATA, { status: 403 })
    await expect(downloadHfFiles({ jobs: [{ ref: ref(), dir, name: "m.gguf" }], token: "hf_tok", fetch: server.fetchImpl, signal: new AbortController().signal, report: noop })).rejects.toMatchObject({ code: "unauthorized", message: expect.not.stringContaining("hf_tok") })
    expect(server.hops).toHaveLength(1)
  })

  it("a redirect off Hugging Face is refused, and so are bad names and revisions", async () => {
    const evil = cdn(() => DATA, { redirectTo: "https://evil.example.com/steal" })
    await expect(downloadHfFiles({ jobs: [{ ref: ref(), dir, name: "m.gguf" }], token: "hf_tok", fetch: evil.fetchImpl, signal: new AbortController().signal, report: noop })).rejects.toMatchObject({ code: "download-failed" })
    expect(evil.hops.map((h) => new URL(h.url).hostname)).toEqual(["huggingface.co"])
    const ok = cdn(() => DATA)
    const run = (over: { ref?: Partial<StudioEngineFile>; name?: string }) => downloadHfFiles({ jobs: [{ ref: ref(over.ref), dir, name: over.name ?? "m.gguf" }], token: null, fetch: ok.fetchImpl, signal: new AbortController().signal, report: noop })
    await expect(run({ name: "../escape.gguf" })).rejects.toMatchObject({ code: "bad-request" })
    await expect(run({ ref: { path: "../../x.gguf" } })).rejects.toBeTruthy()
    await expect(run({ ref: { revision: "main/../x" } })).rejects.toBeTruthy()
    await expect(run({ ref: { repo: "evil" } })).rejects.toBeTruthy()
    expect(ok.hops).toEqual([])
  })
})

describe("speaches cache layout", () => {
  it("places verified files as blobs with a snapshot of links and a ref", async () => {
    const onnx = Buffer.alloc(2000, 3)
    const cfg = Buffer.from('{"a":1}')
    const server = (async (input: URL | string) => {
      const url = new URL(String(input))
      return new Response(url.pathname.endsWith(".onnx") ? onnx : cfg, { status: 200 })
    }) as typeof fetch
    const folder = join(dir, "hub", "models--gora-user--piper-x")
    await placeInHubCache({
      folder, commit: COMMIT, token: null, fetch: server, signal: new AbortController().signal, report: noop,
      jobs: [
        { ref: ref({ path: "v/x.onnx", bytes: onnx.length, sha256: sha(onnx) }), dest: "model.onnx" },
        { ref: ref({ path: "v/x.onnx.json", bytes: cfg.length, sha256: "" }), dest: "config.json" },
      ],
    })
    expect(await readFile(join(folder, "refs", "main"), "utf8")).toBe(COMMIT)
    expect(await readlink(join(folder, "snapshots", COMMIT, "model.onnx"))).toBe(join("..", "..", "blobs", sha(onnx)))
    expect((await lstat(join(folder, "snapshots", COMMIT, "config.json"))).isSymbolicLink()).toBe(true)
    expect((await readFile(join(folder, "snapshots", COMMIT, "model.onnx"))).equals(onnx)).toBe(true)
    expect((await readFile(join(folder, "snapshots", COMMIT, "config.json"), "utf8"))).toBe('{"a":1}')
    await verifyHubSnapshot({ folder, commit: COMMIT, files: [ref({ path: "model.onnx", bytes: onnx.length, sha256: sha(onnx) })] })
  })

  async function cacheWith(content: Buffer, head = COMMIT): Promise<string> {
    const folder = join(dir, "hub", "models--a--b")
    const name = sha(Buffer.alloc(3000, 7))
    await mkdir(join(folder, "blobs"), { recursive: true })
    await mkdir(join(folder, "snapshots", COMMIT), { recursive: true })
    await mkdir(join(folder, "refs"), { recursive: true })
    await writeFile(join(folder, "blobs", name), content)
    const { symlink } = await import("node:fs/promises")
    await symlink(join("..", "..", "blobs", name), join(folder, "snapshots", COMMIT, "model.bin"))
    await writeFile(join(folder, "refs", "main"), head)
    return folder
  }

  it("verifies what speaches pulled: the commit, every checksummed file, its size", async () => {
    const files = [ref({ path: "model.bin" })]
    await verifyHubSnapshot({ folder: await cacheWith(DATA), commit: COMMIT, files })
    const mismatch = Buffer.from(DATA); mismatch[10] = 0
    await rm(join(dir, "hub"), { recursive: true })
    await expect(verifyHubSnapshot({ folder: await cacheWith(mismatch), commit: COMMIT, files })).rejects.toMatchObject({ code: "download-failed", message: expect.stringContaining("sha256") })
    await rm(join(dir, "hub"), { recursive: true })
    await expect(verifyHubSnapshot({ folder: await cacheWith(Buffer.alloc(10)), commit: COMMIT, files })).rejects.toMatchObject({ message: expect.stringContaining("size") })
    await rm(join(dir, "hub"), { recursive: true })
    await expect(verifyHubSnapshot({ folder: await cacheWith(DATA, "c".repeat(40)), commit: COMMIT, files })).rejects.toMatchObject({ message: expect.stringContaining("changed after the preview") })
    await rm(join(dir, "hub"), { recursive: true })
    await expect(verifyHubSnapshot({ folder: await cacheWith(DATA), commit: COMMIT, files: [ref({ path: "absent.bin" })] })).rejects.toMatchObject({ message: expect.stringContaining("missing") })
    await expect(verifyHubSnapshot({ folder: join(dir, "hub", "models--a--b"), commit: COMMIT, files: [ref({ path: "../../../etc/passwd" })] })).rejects.toMatchObject({ code: "bad-request" })
  })
})
