import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createFileManager } from "../core"
import { createFilesHandler, findFfmpeg } from "../http"

// 1×1 red PNG
const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8cfc000000301010018dd8db00000000049454e44ae426082", "hex")

let base: string
let server: Server
let url: string

async function start(ffmpegPath: string | null) {
  const fm = createFileManager({ filesRoot: join(base, "files"), roots: [{ id: "library", label: "Библиотека" }] })
  const handler = createFilesHandler({ getFileManager: () => fm, cacheDir: join(base, "thumbs"), ffmpegPath, log: () => {} })
  server = createServer((req, res) => { void handler(req, res, new URL(req.url!, "http://x").pathname) })
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "gora-fm-http-"))
  await mkdir(join(base, "files", "library", "Фото"), { recursive: true })
  await writeFile(join(base, "files", "library", "a.txt"), "0123456789")
  await writeFile(join(base, "files", "library", "Фото", "red.png"), PNG)
  await writeFile(join(base, "outside.txt"), "secret")
})
afterEach(async () => { await new Promise((done) => server?.close(done)); await rm(base, { recursive: true, force: true }) })

const q = (path: string) => encodeURIComponent(path)

describe("GET /files/raw", () => {
  it("serves whole files, byte ranges, ETag revalidation and downloads", async () => {
    await start(null)
    const whole = await fetch(`${url}/files/raw?path=${q("library/a.txt")}`)
    expect(whole.status).toBe(200)
    expect(whole.headers.get("accept-ranges")).toBe("bytes")
    expect(await whole.text()).toBe("0123456789")

    const part = await fetch(`${url}/files/raw?path=${q("library/a.txt")}`, { headers: { Range: "bytes=2-5" } })
    expect(part.status).toBe(206)
    expect(part.headers.get("content-range")).toBe("bytes 2-5/10")
    expect(await part.text()).toBe("2345")

    const bad = await fetch(`${url}/files/raw?path=${q("library/a.txt")}`, { headers: { Range: "bytes=50-60" } })
    expect(bad.status).toBe(416)

    const again = await fetch(`${url}/files/raw?path=${q("library/a.txt")}`, { headers: { "If-None-Match": whole.headers.get("etag")! } })
    expect(again.status).toBe(304)

    const download = await fetch(`${url}/files/raw?path=${q("library/Фото/red.png")}&download=1`)
    expect(download.headers.get("content-disposition")).toMatch(/^attachment;.*filename\*=UTF-8''red\.png/)
  })

  it("refuses paths outside the drive and unknown files", async () => {
    await start(null)
    expect((await fetch(`${url}/files/raw?path=${q("library/../../outside.txt")}`)).status).toBe(403)
    expect((await fetch(`${url}/files/raw?path=${q("vault/x")}`)).status).toBe(403)
    expect((await fetch(`${url}/files/raw?path=${q("library/missing.txt")}`)).status).toBe(404)
    expect((await fetch(`${url}/files/raw?path=${q("library/Фото")}`)).status).toBe(404)
  })
})

describe("GET /files/thumb", () => {
  it("falls back to the original small image without ffmpeg and refuses non-media", async () => {
    await start(null)
    const thumb = await fetch(`${url}/files/thumb?path=${q("library/Фото/red.png")}&size=128`)
    expect(thumb.status).toBe(200)
    expect(thumb.headers.get("content-type")).toBe("image/png")
    expect((await fetch(`${url}/files/thumb?path=${q("library/a.txt")}`)).status).toBe(415)
  })

  it("makes and caches a JPEG with ffmpeg when available", async () => {
    const ffmpeg = await findFfmpeg()
    if (!ffmpeg) return
    await start(ffmpeg)
    const first = await fetch(`${url}/files/thumb?path=${q("library/Фото/red.png")}&size=64`)
    expect(first.status).toBe(200)
    expect(first.headers.get("content-type")).toBe("image/jpeg")
    const body = Buffer.from(await first.arrayBuffer())
    expect(body.subarray(0, 2).toString("hex")).toBe("ffd8")
    const second = await fetch(`${url}/files/thumb?path=${q("library/Фото/red.png")}&size=64`)
    expect(Buffer.from(await second.arrayBuffer()).equals(body)).toBe(true)
  })
})

describe("staged writes /files/incoming", () => {
  const id = "0123456789abcdef0123456789abcdef"
  const put = (offset: number, body: string, upload = id) => fetch(`${url}/files/incoming/${upload}?offset=${offset}`, { method: "PUT", body })
  const commit = (body: unknown, upload = id) => fetch(`${url}/files/incoming/${upload}/commit`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } })

  it("assembles out-of-order chunks and publishes a new file", async () => {
    await start(null)
    expect((await put(5, "56789")).status).toBe(204)
    expect((await put(0, "01234")).status).toBe(204)
    const created = await commit({ path: "library/Фото/new.bin", size: 10, base: null })
    expect(created.status).toBe(200)
    expect(await created.json()).toMatchObject({ name: "new.bin", kind: "file", size: 10 })
    expect(await (await fetch(`${url}/files/raw?path=${q("library/Фото/new.bin")}`)).text()).toBe("0123456789")
  })

  it("replaces only the version the writer saw; a stale base is a conflict that keeps the staged bytes", async () => {
    await start(null)
    const list = (await (await fetch(`${url}/files/raw?path=${q("library/a.txt")}`, { method: "HEAD" })).headers.get("content-length"))
    expect(list).toBe("10")
    await put(0, "new")
    const stale = await commit({ path: "library/a.txt", size: 3, base: "10-1" })
    expect(stale.status).toBe(409)
    const exists = await commit({ path: "library/a.txt", size: 3, base: null })
    expect(exists.status).toBe(409)
    const copy = await commit({ path: "library/a (конфликт).txt", size: 3, base: null })
    expect(copy.status).toBe(200)
    expect(await (await fetch(`${url}/files/raw?path=${q("library/a.txt")}`)).text()).toBe("0123456789")
  })

  it("replaces atomically with a matching base", async () => {
    await start(null)
    const { fileVersion } = await import("../core")
    const { stat } = await import("node:fs/promises")
    const info = await stat(join(base, "files", "library", "a.txt"))
    await put(0, "replaced")
    const done = await commit({ path: "library/a.txt", size: 8, base: fileVersion(info.size, info.mtimeMs) })
    expect(done.status).toBe(200)
    expect(await (await fetch(`${url}/files/raw?path=${q("library/a.txt")}`)).text()).toBe("replaced")
  })

  it("creates empty files without chunks, rejects incomplete uploads, browsers and the root", async () => {
    await start(null)
    expect((await commit({ path: "library/empty.txt", size: 0, base: null })).status).toBe(200)
    await put(0, "abc", "1".repeat(32))
    expect((await commit({ path: "library/short.txt", size: 9, base: null }, "1".repeat(32))).status).toBe(409)
    expect((await commit({ path: "top.txt", size: 3, base: null }, "1".repeat(32))).status).toBe(403)
    expect((await fetch(`${url}/files/incoming/${id}?offset=0`, { method: "PUT", body: "x", headers: { origin: "https://evil" } })).status).toBe(403)
    expect((await fetch(`${url}/files/incoming/${"1".repeat(32)}`, { method: "DELETE" })).status).toBe(204)
    expect((await fetch(`${url}/files/incoming/not-an-id?offset=0`, { method: "PUT", body: "x" })).status).toBe(404)
  })
})
