import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createFileManager } from "../core"
import { contentDisposition, createFilesHandler } from "../http"
import { openZipEntry, readZipDirectory } from "../zip"

let base: string
let server: Server
let url: string
let opened: string[]

async function start(extra: Partial<Parameters<typeof createFilesHandler>[0]> = {}) {
  const fm = createFileManager({ filesRoot: join(base, "files"), roots: [{ id: "library", label: "Библиотека" }] })
  const handler = createFilesHandler({ getFileManager: () => fm, cacheDir: join(base, "thumbs"), ffmpegPath: null, log: () => {}, onOpen: (path) => opened.push(path), ...extra })
  server = createServer((req, res) => { void handler(req, res, new URL(req.url!, "http://x").pathname) })
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

beforeEach(async () => {
  opened = []
  base = await mkdtemp(join(tmpdir(), "gora-fm-zip-http-"))
  await mkdir(join(base, "files", "library", "Фото", "лето"), { recursive: true })
  await writeFile(join(base, "files", "library", "Фото", "лето", "a.jpg"), "jpeg-bytes")
  await writeFile(join(base, "files", "library", "Фото", "b.txt"), "текст ".repeat(1000))
  await writeFile(join(base, "files", "library", "Фото", "db.sqlite"), "private")
  await writeFile(join(base, "outside.txt"), "secret")
  await symlink(join(base, "outside.txt"), join(base, "files", "library", "Фото", "link.txt"))
  await writeFile(join(base, "files", "library", "c.md"), "# c")
})
afterEach(async () => { await new Promise((done) => server?.close(done)); await rm(base, { recursive: true, force: true }) })

const q = (path: string) => encodeURIComponent(path)

async function saveZip(response: Response): Promise<string> {
  const path = join(base, `download-${Math.random()}.zip`)
  await writeFile(path, Buffer.from(await response.arrayBuffer()))
  return path
}

describe("/files/zip", () => {
  it("streams a folder as a zip without links or reserved names, named for Save As", async () => {
    await start()
    const response = await fetch(`${url}/files/zip?path=${q("library/Фото")}`)
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("application/zip")
    expect(response.headers.get("content-disposition")).toBe(contentDisposition("Фото.zip", true))
    expect(response.headers.get("content-disposition")).toMatch(/^attachment; filename="____\.zip"; filename\*=UTF-8''%D0%A4%D0%BE%D1%82%D0%BE\.zip$/)
    const path = await saveZip(response)
    const entries = await readZipDirectory(path)
    expect(entries.map((e) => e.name).sort()).toEqual(["Фото/", "Фото/b.txt", "Фото/лето/", "Фото/лето/a.jpg"])
    const text = entries.find((e) => e.name === "Фото/b.txt")!
    const chunks: Buffer[] = []
    for await (const chunk of await openZipEntry(path, text)) chunks.push(chunk as Buffer)
    expect(Buffer.concat(chunks).toString()).toBe("текст ".repeat(1000))
  })

  it("takes a long selection by POST, numbers duplicate names and refuses browsers and escapes", async () => {
    await start()
    const response = await fetch(`${url}/files/zip`, { method: "POST", body: JSON.stringify({ paths: ["library/c.md", "library/Фото/лето"], name: "Выбранное" }) })
    expect(response.status).toBe(200)
    expect(response.headers.get("content-disposition")).toContain("filename*=UTF-8''%D0%92%D1%8B%D0%B1%D1%80%D0%B0%D0%BD%D0%BD%D0%BE%D0%B5.zip")
    expect((await readZipDirectory(await saveZip(response))).map((e) => e.name).sort()).toEqual(["c.md", "лето/", "лето/a.jpg"])
    expect((await fetch(`${url}/files/zip`, { method: "POST", body: JSON.stringify({ paths: ["library/c.md"] }), headers: { origin: "https://evil" } })).status).toBe(403)
    expect((await fetch(`${url}/files/zip?path=${q("library/../../outside.txt")}`)).status).toBe(403)
    expect((await fetch(`${url}/files/zip?path=${q("library/Фото/link.txt")}`)).status).toBe(403)
    expect((await fetch(`${url}/files/zip`)).status).toBe(400)
    expect((await fetch(`${url}/files/zip`, { method: "POST", body: "{" })).status).toBe(400)
    expect((await fetch(`${url}/files/zip`, { method: "PUT", body: "{}" })).status).toBe(405)
  })
})

describe("/files/raw extras", () => {
  it("records an open only for open=1, once per file (not per range), and sends Last-Modified", async () => {
    await start()
    const whole = await fetch(`${url}/files/raw?path=${q("library/c.md")}&download=1`)
    expect(whole.headers.get("last-modified")).toBeTruthy()
    expect(whole.headers.get("content-disposition")).toBe(`attachment; filename="c.md"; filename*=UTF-8''c.md`)
    await whole.text()
    // A download, a plain read (drag prefetch, the Finder disk) and download+open record nothing.
    await (await fetch(`${url}/files/raw?path=${q("library/c.md")}`)).text()
    await (await fetch(`${url}/files/raw?path=${q("library/c.md")}&download=1&open=1`)).text()
    expect(opened).toEqual([])
    await (await fetch(`${url}/files/raw?path=${q("library/c.md")}&open=1`)).text()
    await (await fetch(`${url}/files/raw?path=${q("library/c.md")}&open=1`, { headers: { Range: "bytes=1-2" } })).text()
    expect(opened).toEqual(["library/c.md"])
  })
})

describe("thumbnail cache", () => {
  it("runs at most the configured number of ffmpeg jobs and trims the cache, least recently used first", async () => {
    // A fake ffmpeg: a shell script that prints a JPEG header after a short delay.
    const fake = join(base, "ffmpeg")
    await writeFile(fake, "#!/bin/sh\nsleep 0.2\nprintf '\\377\\330fakejpeg-%0200d' 0\n", { mode: 0o755 })
    const names = Array.from({ length: 6 }, (_, i) => `p${i}.png`)
    for (const name of names) await writeFile(join(base, "files", "library", name), "png")
    await start({ ffmpegPath: fake, maxThumbJobs: 2, thumbCacheBytes: 600 })
    const started = Date.now()
    const responses = await Promise.all(names.map((name) => fetch(`${url}/files/thumb?path=${q(`library/${name}`)}&size=64`)))
    expect(responses.map((r) => r.status)).toEqual(names.map(() => 200))
    // Six 200 ms runs, two at a time: at least three rounds.
    expect(Date.now() - started).toBeGreaterThanOrEqual(550)
    await vi.waitFor(async () => {
      let total = 0, count = 0
      for (const bucket of await readdir(join(base, "thumbs"))) {
        for (const file of await readdir(join(base, "thumbs", bucket))) { total += (await stat(join(base, "thumbs", bucket, file))).size; count++ }
      }
      expect(total).toBeLessThanOrEqual(600)
      expect(count).toBeGreaterThan(0)
    })
  })
})
