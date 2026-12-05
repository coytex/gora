import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createHash, randomBytes } from "node:crypto"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createFileManager, FileManagerError, type FileManager } from "../../../../server/file-manager/core"
import { createFilesHandler } from "../../../../server/file-manager/http"
import { createDavServer, type PrivateDavServer } from "../private-dav"
import { createServerFilesBackend, WRITE_CHUNK_BYTES } from "../server-files-backend"

const md5 = (value: string) => createHash("md5").update(value).digest("hex")

let base: string, files: string, fm: FileManager, http: Server, serverUrl: string, dav: PrivateDavServer
let filesBackend: ReturnType<typeof createServerFilesBackend>
let offline = false, clock = 1_000_000, chunkPuts = 0
const codes: Record<string, string> = { NOT_FOUND: "NOT_FOUND", EXISTS: "CONFLICT", CONFLICT: "CONFLICT", OUTSIDE_ROOT: "FORBIDDEN" }

async function call(name: string, input: any) {
  if (offline) throw new Error("fetch failed")
  try {
    switch (name) {
      case "fileManager.roots": return fm.roots()
      case "fileManager.list": return await fm.list(input)
      case "fileManager.mkdir": return await fm.mkdir(input)
      case "fileManager.rename": return await fm.rename(input)
      case "fileManager.move": return await fm.move(input)
      case "fileManager.trash": return await fm.trash(input)
    }
  } catch (error) {
    if (error instanceof FileManagerError) throw Object.assign(new Error(error.message), { data: { code: codes[error.code] ?? "BAD_REQUEST" } })
    throw error
  }
  throw new Error(`unexpected ${name}`)
}

beforeEach(async () => {
  offline = false; chunkPuts = 0
  base = await mkdtemp(join(tmpdir(), "gora-drive-"))
  files = join(base, "files")
  await mkdir(join(files, "library", "Папка"), { recursive: true })
  await mkdir(join(files, "workspaces"), { recursive: true })
  await writeFile(join(files, "library", "a.txt"), "0123456789")
  fm = createFileManager({ filesRoot: files, roots: [{ id: "library", label: "Библиотека" }, { id: "workspaces", label: "Проекты" }] })
  const handler = createFilesHandler({ getFileManager: () => fm, cacheDir: join(base, "thumbs"), ffmpegPath: null, log: () => {} })
  http = createServer((req, res) => {
    if (req.method === "PUT") chunkPuts++
    void handler(req, res, new URL(req.url!, "http://x").pathname).catch(() => { res.writeHead(500).end() })
  })
  await new Promise<void>((done) => http.listen(0, "127.0.0.1", done))
  serverUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`
  const backend = createServerFilesBackend({
    now: () => clock,
    transport: {
      query: (name, input) => call(name, input) as never,
      mutation: (name, input) => call(name, input) as never,
      fetch: async (path, init) => { if (offline) throw new Error("fetch failed"); return fetch(`${serverUrl}${path}`, init as RequestInit) },
    },
  })
  filesBackend = backend
  dav = await createDavServer({ backend, realm: "Gora", rootName: "Gora" })
})
afterEach(async () => {
  await dav.close()
  await new Promise((done) => http.close(done))
  await rm(base, { recursive: true, force: true })
})

let nc = 0, challenge = ""
async function request(method: string, path: string, init: { headers?: Record<string, string>; body?: BodyInit } = {}) {
  const session = dav.sessionForNativeMount(), prefix = new URL(session.url).pathname
  const uri = prefix + path.split("/").map(encodeURIComponent).join("/")
  if (!challenge) challenge = (await fetch(session.url)).headers.get("www-authenticate")!
  const realm = /realm="([^"]+)"/.exec(challenge)![1], nonce = /nonce="([^"]+)"/.exec(challenge)![1]
  const count = (++nc).toString(16).padStart(8, "0"), cnonce = "client"
  const response = md5(`${md5(`${session.username}:${realm}:${session.password}`)}:${nonce}:${count}:${cnonce}:auth:${md5(`${method}:${uri}`)}`)
  const authorization = `Digest username="${session.username}", realm="${realm}", nonce="${nonce}", uri="${uri}", qop=auth, nc=${count}, cnonce="${cnonce}", response="${response}"`
  return fetch(new URL(uri, session.url), { method, headers: { authorization, ...init.headers }, body: init.body, duplex: "half" } as RequestInit)
}
const names = (xml: string) => [...xml.matchAll(/<D:displayname>([^<]*)<\/D:displayname>/g)].map((match) => match[1])

describe("«Gora» disk over the server file manager", () => {
  beforeEach(() => { nc = 0; challenge = "" })

  it("lists the roots and folders and serves byte ranges", async () => {
    const root = await request("PROPFIND", "", { headers: { depth: "1" } })
    expect(root.status).toBe(207)
    expect(names(await root.text())).toEqual(["Gora", "library", "workspaces"])
    expect(names(await (await request("PROPFIND", "library", { headers: { depth: "1" } })).text())).toEqual(["library", "Папка", "a.txt"])
    const part = await request("GET", "library/a.txt", { headers: { range: "bytes=2-5" } })
    expect(part.status).toBe(206)
    expect(await part.text()).toBe("2345")
    expect(await (await request("GET", "library/a.txt")).text()).toBe("0123456789")
    expect((await request("PROPFIND", "library/missing.txt", { headers: { depth: "0" } })).status).toBe(404)
  })

  it("streams a large Finder copy to the server in chunks", async () => {
    const data = randomBytes(WRITE_CHUNK_BYTES * 3 + 12345)
    const put = await request("PUT", "library/Папка/big.bin", { body: data, headers: { "content-length": String(data.length) } })
    expect(put.status).toBe(201)
    expect(chunkPuts).toBe(4)
    expect((await readFile(join(files, "library", "Папка", "big.bin"))).equals(data)).toBe(true)
    expect(await readdir(join(files, ".gora-incoming"))).toEqual([])
    const back = Buffer.from(await (await request("GET", "library/Папка/big.bin")).arrayBuffer())
    expect(back.equals(data)).toBe(true)
  })

  it("keeps .DS_Store and ._ files in memory, never on the server", async () => {
    expect((await request("PUT", "library/.DS_Store", { body: "finder" })).status).toBe(201)
    expect((await request("PUT", "library/._a.txt", { body: "apple double" })).status).toBe(201)
    expect(await (await request("GET", "library/.DS_Store")).text()).toBe("finder")
    expect(await readdir(join(files, "library"))).not.toContain(".DS_Store")
    expect(await readdir(join(files, "library"))).not.toContain("._a.txt")
    expect((await request("DELETE", "library/._a.txt")).status).toBe(204)
    expect((await request("GET", "library/._a.txt")).status).toBe(404)
  })

  it("saves a conflict copy when the file changed on the server during a locked save", async () => {
    const lock = await request("LOCK", "library/a.txt", { body: "<?xml version=\"1.0\"?><D:lockinfo xmlns:D=\"DAV:\"/>" })
    const token = /<D:href>(opaquelocktoken:[^<]+)<\/D:href>/.exec(await lock.text())![1]
    clock += 10_000
    await new Promise((done) => setTimeout(done, 20))
    await writeFile(join(files, "library", "a.txt"), "agent edit") // an agent on the server
    const put = await request("PUT", "library/a.txt", { body: "finder edit", headers: { if: `(<${token}>)` } })
    expect(put.status).toBe(204)
    expect(await readFile(join(files, "library", "a.txt"), "utf8")).toBe("agent edit")
    const copy = (await readdir(join(files, "library"))).find((name) => name.startsWith("a (конфликт "))
    expect(copy).toMatch(/^a \(конфликт \d{4}-\d\d-\d\d \d\d-\d\d\)\.txt$/)
    expect(await readFile(join(files, "library", copy!), "utf8")).toBe("finder edit")
  })

  it("replaces a file whose version still matches", async () => {
    const put = await request("PUT", "library/a.txt", { body: "new text" })
    expect(put.status).toBe(204)
    expect(await readFile(join(files, "library", "a.txt"), "utf8")).toBe("new text")
  })

  it("makes folders, renames, moves and deletes into the server trash", async () => {
    expect((await request("MKCOL", "library/Новая")).status).toBe(201)
    const session = dav.sessionForNativeMount()
    const destination = (path: string) => new URL(new URL(session.url).pathname + path.split("/").map(encodeURIComponent).join("/"), session.url).href
    expect((await request("MOVE", "library/a.txt", { headers: { destination: destination("library/Новая/b.txt") } })).status).toBe(201)
    expect(await readFile(join(files, "library", "Новая", "b.txt"), "utf8")).toBe("0123456789")
    expect((await request("DELETE", "library/Новая/b.txt")).status).toBe(204)
    expect(await readdir(join(files, "library", "Новая"))).toEqual([])
    expect((await fm.trashList()).map((entry) => entry.name)).toEqual(["b.txt"])
    expect((await request("MKCOL", "top")).status).toBe(403)
    expect((await request("DELETE", "library")).status).toBe(403)
  })

  it("keeps browsing from the last listing while the server is unreachable", async () => {
    expect((await request("PROPFIND", "library", { headers: { depth: "1" } })).status).toBe(207)
    offline = true
    clock += 60_000
    const stale = await request("PROPFIND", "library", { headers: { depth: "1" } })
    expect(stale.status).toBe(207)
    expect(names(await stale.text())).toContain("a.txt")
    expect((await request("GET", "library/a.txt")).status).toBe(503)
    expect((await request("PROPFIND", "", { headers: { depth: "1" } })).status).toBe(207)
  })

  it("stops reporting the server as unreachable once it is asked to refresh, without waiting for Finder", async () => {
    // Launch: the disk is mounted before the server connection is up, so Finder's first listing fails.
    offline = true
    expect((await request("PROPFIND", "", { headers: { depth: "1" } })).status).toBe(207)
    expect(filesBackend.status().offline).toBe(true)
    // Still unreachable: a refresh changes nothing and does not throw.
    await filesBackend.refresh()
    expect(filesBackend.status().offline).toBe(true)
    // The connection came up; Finder asks for nothing.
    offline = false
    await filesBackend.refresh()
    expect(filesBackend.status().offline).toBe(false)
    expect(names(await (await request("PROPFIND", "", { headers: { depth: "1" } })).text())).toEqual(["Gora", "library", "workspaces"])
  })
})
