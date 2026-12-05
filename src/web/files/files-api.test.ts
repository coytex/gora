import { createHash, randomBytes } from "node:crypto"
import { describe, expect, it, vi } from "vitest"

vi.mock("../../renderer/lib/i18n", () => ({ translate: (key: string) => key }))

import type { GoraTransferSnapshot } from "../../preload/files"
import { createWebFilesApi } from "./files-api"
import { FileRegistry, type FileTree } from "./registry"

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

function setup(options: { failName?: string; beginDelay?: number } = {}) {
  const registry = new FileRegistry()
  const calls: Array<{ path: string; input: Record<string, unknown> }> = []
  const stored = new Map<string, Buffer>()
  let active = 0
  let maxActive = 0
  const fetchImpl = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const method = init.method ?? "GET"
    if (path === "/uploads" && method === "POST") {
      const body = JSON.parse(String(init.body)) as { sha256: string; size: number; name: string }
      if (options.failName && body.name === options.failName) return json(413, { error: "too_large" })
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, options.beginDelay ?? 15))
      active -= 1
      if (init.signal?.aborted) throw new DOMException("aborted", "AbortError")
      const id = `up${body.sha256.slice(0, 10)}`
      stored.set(id, Buffer.alloc(0))
      return json(201, { uploadId: id, received: 0, size: body.size, committedAssetId: null })
    }
    const match = /^\/uploads\/([^/]+)(\/commit)?$/.exec(path)!
    const id = decodeURIComponent(match[1]!)
    if (match[2]) return json(200, { asset: { id } })
    const bytes = Buffer.from(await (init.body as Blob).arrayBuffer())
    stored.set(id, Buffer.concat([stored.get(id)!, bytes]))
    return json(200, { received: stored.get(id)!.length })
  }
  const call = async (type: string, path: string, input?: unknown) => {
    calls.push({ path, input: (input ?? {}) as Record<string, unknown> })
    if (path === "fileManager.importUpload") return { name: (input as { name: string }).name, path: `lib/${(input as { name: string }).name}` }
    if (path === "fileManager.mkdirp") return { path: `${(input as { parent: string }).parent}/${(input as { path: string }).path}` }
    if (path === "fileManager.stat") throw Object.assign(new Error("не найден"), { code: "NOT_FOUND" })
    return {}
  }
  const api = createWebFilesApi({ registry, call: call as never, tickets: { readTicket: async () => "TICKET", withTicket: (path, ticket) => `${path}&gt=${ticket}` }, fetch: fetchImpl, chunkBytes: 64 * 1024 })
  const snapshots: GoraTransferSnapshot[] = []
  api.onTransfers((snapshot) => snapshots.push(snapshot))
  const settle = async (predicate: (snapshot: GoraTransferSnapshot) => boolean) => {
    for (let i = 0; i < 400; i += 1) {
      const snapshot = await api.transfers()
      if (predicate(snapshot)) return snapshot
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    throw new Error(`never settled: ${JSON.stringify(await api.transfers())}`)
  }
  return { registry, api, calls, stored, settle, snapshots, maxActive: () => maxActive }
}

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")

describe("web goraFiles", () => {
  it("uploads a file: hash, chunks, importUpload into the folder, counted as completed", async () => {
    const { registry, api, calls, stored, settle } = setup()
    const bytes = randomBytes(150_000)
    const path = registry.addFile(new File([bytes], "report.pdf"))
    const inspected = await api.inspect([path])
    expect(inspected).toEqual([{ localPath: path, name: "report.pdf", kind: "file", size: 150_000, files: 1, error: null }])
    const queued = await api.enqueue([{ localPath: path, dir: "library/docs" }])
    expect(queued.files).toBe(1)
    const done = await settle((s) => s.rows.every((row) => row.state === "done"))
    expect(done.completed).toBe(1)
    expect(done.rows[0]).toMatchObject({ name: "report.pdf", dir: "library/docs", size: 150_000, received: 150_000, filesDone: 1 })
    const imported = calls.find((c) => c.path === "fileManager.importUpload")!
    expect(imported.input).toMatchObject({ dir: "library/docs", name: "report.pdf" })
    expect(sha(stored.get(String(imported.input.uploadId))!)).toBe(sha(bytes))
    // The registry path is spent.
    expect(registry.get(path)).toBeUndefined()
  })

  it("passes the conflict choice and the new name on", async () => {
    const { registry, api, calls, settle } = setup()
    const a = registry.addFile(new File([randomBytes(10)], "a.txt"))
    const b = registry.addFile(new File([randomBytes(10)], "b.txt"))
    await api.enqueue([{ localPath: a, dir: "lib", onConflict: "replace" }, { localPath: b, dir: "lib", as: "b (2).txt", onConflict: "keepBoth" }])
    await settle((s) => s.rows.every((row) => row.state === "done"))
    const imports = calls.filter((c) => c.path === "fileManager.importUpload").map((c) => c.input)
    expect(imports).toContainEqual(expect.objectContaining({ name: "a.txt", onConflict: "replace" }))
    expect(imports).toContainEqual(expect.objectContaining({ name: "b (2).txt", onConflict: "keepBoth" }))
  })

  it("uploads a folder with its structure and creates the empty ones, a file at a time per worker", async () => {
    const { registry, api, calls, settle } = setup()
    const tree: FileTree = {
      files: [
        { file: new File([randomBytes(20)], "a.txt"), name: "a.txt", relativeDir: "Site" },
        { file: new File([randomBytes(20)], "b.png"), name: "b.png", relativeDir: "Site/img" },
        { file: new File([], "empty.txt"), name: "empty.txt", relativeDir: "Site" },
      ],
      emptyDirs: ["Site/cache"],
    }
    const path = registry.addFolder("Site", async () => tree)
    expect(await api.inspect([path])).toEqual([{ localPath: path, name: "Site", kind: "dir", size: 40, files: 3, error: null }])
    await api.enqueue([{ localPath: path, dir: "lib" }])
    const done = await settle((s) => s.rows.every((row) => row.state === "done"))
    expect(done.rows[0]).toMatchObject({ folder: true, files: 3, filesDone: 3, filesFailed: 0 })
    expect(calls.filter((c) => c.path === "fileManager.mkdirp").map((c) => c.input)).toContainEqual({ parent: "lib", path: "Site/cache" })
    const imports = calls.filter((c) => c.path === "fileManager.importUpload").map((c) => c.input)
    expect(imports.map((i) => `${i.relativeDir}/${i.name}`).sort()).toEqual(["Site/a.txt", "Site/img/b.png"])
    // The empty file does not travel through /uploads (the API refuses zero bytes): the server creates it.
    expect(calls.find((c) => c.path === "fileManager.createFile")!.input).toMatchObject({ dir: "lib/Site", name: "empty.txt", text: "" })
  })

  it("a renamed folder (conflict: keep both) moves every file under the new name", async () => {
    const { registry, api, calls, settle } = setup()
    const path = registry.addFolder("Site", async () => ({ files: [{ file: new File([randomBytes(5)], "a.txt"), name: "a.txt", relativeDir: "Site/sub" }], emptyDirs: [] }))
    await api.enqueue([{ localPath: path, dir: "lib", as: "Site (2)" }])
    await settle((s) => s.rows.every((row) => row.state === "done"))
    expect(calls.find((c) => c.path === "fileManager.importUpload")!.input).toMatchObject({ relativeDir: "Site (2)/sub" })
  })

  it("runs three items at once and no more", async () => {
    const { registry, api, settle, maxActive } = setup()
    const paths = Array.from({ length: 8 }, (_, i) => registry.addFile(new File([randomBytes(30)], `f${i}.bin`)))
    await api.enqueue(paths.map((localPath) => ({ localPath, dir: "lib" })))
    const done = await settle((s) => s.rows.every((row) => row.state === "done"))
    expect(done.completed).toBe(8)
    expect(maxActive()).toBeLessThanOrEqual(3)
    expect(maxActive()).toBeGreaterThan(1)
  })

  it("a refused file fails with the reason, the others go on, and retry puts it back", async () => {
    const { registry, api, settle } = setup({ failName: "huge.iso" })
    const bad = registry.addFile(new File([randomBytes(10)], "huge.iso"))
    const good = registry.addFile(new File([randomBytes(10)], "ok.txt"))
    await api.enqueue([{ localPath: bad, dir: "lib" }, { localPath: good, dir: "lib" }])
    const done = await settle((s) => s.rows.every((row) => row.state === "done" || row.state === "failed"))
    const failed = done.rows.find((row) => row.name === "huge.iso")!
    expect(failed.state).toBe("failed")
    expect(failed.error).toContain("srvConnection.upload")
    expect(done.totals.failed).toBe(1)
    expect(done.rows.find((row) => row.name === "ok.txt")!.state).toBe("done")
    expect((await api.retry([failed.id])).retried).toBe(1)
    await settle((s) => s.rows.find((row) => row.name === "huge.iso")!.state === "failed")
    await api.clear()
    expect((await api.transfers()).rows.map((row) => row.name)).toEqual([])
  })

  it("cancel stops a running item and a queued one", async () => {
    const { registry, api, settle } = setup({ beginDelay: 300 })
    const paths = Array.from({ length: 5 }, (_, i) => registry.addFile(new File([randomBytes(400_000)], `big${i}.bin`)))
    await api.enqueue(paths.map((localPath) => ({ localPath, dir: "lib" })))
    expect((await api.cancel("all")).cancelled).toBe(5)
    const done = await settle((s) => s.rows.every((row) => row.state === "cancelled"))
    expect(done.completed).toBe(0)
  })

  it("says what is not here: Mac-only features answer nothing", async () => {
    const { api } = setup()
    expect(await api.status()).toMatchObject({ connected: true, mode: "server" })
    expect(await api.open({ path: "a", name: "a", kind: "file", size: 0, mtimeMs: 0 })).toEqual({ opened: false, copy: false })
    expect(await api.revealInDrive("a")).toEqual({ revealed: false })
    expect(await api.clipboardPaths()).toEqual([])
  })

  it("downloads through an anchor with a read ticket: a file raw, a selection as a zip", async () => {
    const clicked: Array<{ href: string; download: string }> = []
    const doc = {
      createElement: () => ({ href: "", download: "", rel: "", click() { clicked.push({ href: this.href, download: this.download }) }, remove() {} }),
      body: { appendChild() {} },
    }
    const registry = new FileRegistry()
    const api = createWebFilesApi({ registry, call: (async () => ({})) as never, tickets: { readTicket: async () => "TK", withTicket: (path, ticket) => `${path}&gt=${ticket}` }, win: { document: doc } as never })
    const file = { path: "library/a b.txt", name: "a b.txt", kind: "file" as const, size: 1, mtimeMs: 0 }
    const folder = { path: "library/Docs", name: "Docs", kind: "dir" as const, size: 0, mtimeMs: 0 }
    const one = await api.download({ entries: [file], saveAs: false })
    expect(one).toMatchObject({ started: true })
    expect(clicked[0]).toEqual({ href: "/files/raw?path=library%2Fa+b.txt&download=1&gt=TK", download: "a b.txt" })
    await api.download({ entries: [file, folder], saveAs: false, zipName: "Pack.zip" })
    expect(clicked[1]!.href).toBe("/files/zip?path=library%2Fa+b.txt&path=library%2FDocs&name=Pack.zip&gt=TK")
    expect(clicked[1]!.download).toBe("Pack.zip")
  })
})
