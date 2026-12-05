import { createHash } from "node:crypto"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { readFile, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { downloadArtifact, DownloadError } from "../download"
import { tempDir } from "./release-fixture"

const body = Buffer.from("x".repeat(5000) + "end")
const sha = createHash("sha256").update(body).digest("hex")
let server: Server
let url: string
let dir: string
let seen: Array<string | undefined>
let mode: "normal" | "ignore-range" | "always-416" | "short"

beforeEach(async () => {
  dir = await tempDir("dl")
  seen = []
  mode = "normal"
  server = createServer((req, res) => {
    seen.push(req.headers.range)
    const m = /bytes=(\d+)-/.exec(req.headers.range ?? "")
    if (mode === "always-416" && m) { res.writeHead(416); res.end(); return }
    if (mode === "short") { res.writeHead(200, { "Content-Length": "100" }); res.end(body.subarray(0, 100)); return }
    if (m && mode === "normal") {
      const start = Number(m[1])
      res.writeHead(206, { "Content-Range": `bytes ${start}-${body.length - 1}/${body.length}`, "Content-Length": String(body.length - start) })
      res.end(body.subarray(start))
      return
    }
    res.writeHead(200, { "Content-Length": String(body.length) })
    res.end(body)
  })
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(async () => { await new Promise((done) => server.close(done)) })

const run = (extra: Partial<Parameters<typeof downloadArtifact>[0]> = {}) =>
  downloadArtifact({ fetchResource: (p, init) => fetch(`${url}${p}`, init), path: "/a", dest: join(dir, "a.bin"), size: body.length, sha256: sha, ...extra })

describe("downloadArtifact", () => {
  it("downloads, verifies and renames, reporting progress", async () => {
    const progress: number[] = []
    await run({ onProgress: (r) => progress.push(r) })
    expect((await readFile(join(dir, "a.bin"))).equals(body)).toBe(true)
    expect(await stat(join(dir, "a.bin.part")).catch(() => null)).toBeNull()
    expect(progress.at(-1)).toBe(body.length)
  })
  it("resumes a partial file with Range", async () => {
    await writeFile(join(dir, "a.bin.part"), body.subarray(0, 1234))
    await run()
    expect(seen).toEqual(["bytes=1234-"])
    expect((await readFile(join(dir, "a.bin"))).equals(body)).toBe(true)
  })
  it("restarts when the server ignores Range and answers 200", async () => {
    mode = "ignore-range"
    await writeFile(join(dir, "a.bin.part"), body.subarray(0, 1234))
    await run()
    expect((await readFile(join(dir, "a.bin"))).equals(body)).toBe(true)
  })
  it("restarts from zero after a 416", async () => {
    mode = "always-416"
    await writeFile(join(dir, "a.bin.part"), Buffer.from("garbage"))
    await run()
    expect((await readFile(join(dir, "a.bin"))).equals(body)).toBe(true)
  })
  it("rejects a wrong hash and deletes the partial file", async () => {
    await expect(run({ sha256: "0".repeat(64) })).rejects.toMatchObject({ code: "sha256" })
    expect(await stat(join(dir, "a.bin.part")).catch(() => null)).toBeNull()
    expect(await stat(join(dir, "a.bin")).catch(() => null)).toBeNull()
  })
  it("rejects a short body and a body larger than the manifest says", async () => {
    mode = "short"
    await expect(run()).rejects.toBeInstanceOf(Error)
    await expect(run({ size: 10 })).rejects.toBeInstanceOf(DownloadError)
  })
  it("reports an HTTP error", async () => {
    await expect(run({ fetchResource: async () => new Response("no", { status: 404 }) })).rejects.toMatchObject({ code: "http" })
  })
})
