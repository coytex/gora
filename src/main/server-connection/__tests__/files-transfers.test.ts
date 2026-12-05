/**
 * The «Файлы» transfer queue on the Mac (split/files-transfers.ts): folder
 * walking, the persistent upload queue (folders as one row, cancel, retry,
 * restore after a restart, one server's items never sent to another),
 * downloads into `.part` files, the server transport's HTTP calls and the
 * small helpers (Finder clipboard, zip names, path checks). Plain vitest.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Readable } from "node:stream"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  cachedPathFor, checkUploadSource, createTransferQueue, ensureCachedCopy, freeLocalName, isInside, isProtectedLocalPath, isRunnableName, macFileName,
  markQuarantined, mountedDrivePath, parseFilenamesPlist, quarantineValue, serverFilesTransport, walkLocalFolder, zipNameFor, type FilesTransport,
} from "../split/files-transfers"
import type { SplitDeps } from "../split/types"

let tmp: string
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), "gora-files-transfers-")) })
afterEach(() => { rmSync(tmp, { recursive: true, force: true }) })

function file(rel: string, text = "x") {
  const abs = join(tmp, rel)
  mkdirSync(join(abs, ".."), { recursive: true })
  writeFileSync(abs, text)
  return abs
}

interface Uploaded { localPath: string; dir: string; name: string; relativeDir?: string; onConflict?: string }

function fakeTransport(key = "server:a", options: { failNames?: Set<string>; hold?: Promise<void>; files?: Record<string, Buffer> } = {}) {
  const uploaded: Uploaded[] = []
  const empties: Uploaded[] = []
  const folders: Array<{ parent: string; path: string }> = []
  const zips: Array<{ paths: string[]; name: string }> = []
  const transport: FilesTransport = {
    key,
    stat: async (path) => ({ name: path.split("/").pop()!, kind: "file", size: options.files?.[path]?.length ?? 0, mtimeMs: 0 }),
    read: async (path) => {
      const bytes = options.files?.[path]
      if (!bytes) throw new Error(`«${path}» не найден на сервере`)
      return { stream: Readable.from([bytes]), size: bytes.length }
    },
    zip: async (paths, name) => { zips.push({ paths, name }); return { stream: Readable.from([Buffer.from("PK-zip-bytes")]) } },
    upload: async (input, opts) => {
      if (options.hold) await options.hold
      if (opts.signal.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" })
      if (options.failNames?.has(input.name)) throw new Error("Сервер не принял файл")
      opts.onPrepare(1, 1)
      opts.onProgress(1, 1)
      uploaded.push(input)
      return { name: input.name, skipped: input.onConflict === "skip" && input.name === "exists.txt" }
    },
    uploadOver: async () => { throw new Error("not used") },
    createEmpty: async (input) => { empties.push({ localPath: "", ...input }); return { name: input.name, skipped: false } },
    mkdirp: async (parent, path) => { folders.push({ parent, path }) },
  }
  return { transport, uploaded, empties, folders, zips }
}

describe("walkLocalFolder", () => {
  it("lists files with their folder inside the dropped folder, skipping Finder files and links", async () => {
    file("Фото/a.jpg"); file("Фото/sub/b.jpg"); file("Фото/.DS_Store"); file("Фото/._a.jpg")
    mkdirSync(join(tmp, "Фото", "empty", "deeper"), { recursive: true })
    symlinkSync(join(tmp, "Фото", "a.jpg"), join(tmp, "Фото", "link.jpg"))
    const tree = await walkLocalFolder(join(tmp, "Фото"))
    expect(tree.files.map((f) => `${f.relativeDir}/${f.name}`).sort()).toEqual(["Фото/a.jpg", "Фото/sub/b.jpg"])
    expect(tree.emptyDirs).toEqual(["Фото/empty/deeper"])
  })

  it("keeps an empty folder and refuses a folder over the limit", async () => {
    mkdirSync(join(tmp, "Пусто"))
    expect((await walkLocalFolder(join(tmp, "Пусто"))).emptyDirs).toEqual(["Пусто"])
    file("Много/1"); file("Много/2"); file("Много/3")
    await expect(walkLocalFolder(join(tmp, "Много"), 2)).rejects.toThrow(/больше 2 файлов/)
  })
})

describe("transfer queue", () => {
  it("uploads files and a folder (one row per folder) with the folder structure and empty folders", async () => {
    const server = fakeTransport()
    const queue = createTransferQueue({ transport: () => server.transport, storePath: null })
    const single = file("doc.txt", "hello")
    file("Проект/a.txt"); file("Проект/src/b.ts"); file("Проект/zero.txt", "")
    mkdirSync(join(tmp, "Проект", "пустая"))
    const result = await queue.enqueueUploads([{ localPath: single, dir: "library" }, { localPath: join(tmp, "Проект"), dir: "library/Работа", onConflict: "replace" }])
    expect(result.rows).toHaveLength(2)
    expect(result.files).toBe(4)
    await queue.whenIdle()
    expect(server.uploaded.map((u) => [u.dir, u.relativeDir ?? "", u.name, u.onConflict ?? ""]).sort()).toEqual([
      ["library", "", "doc.txt", ""],
      ["library/Работа", "Проект", "a.txt", "replace"],
      ["library/Работа", "Проект/src", "b.ts", "replace"],
    ])
    expect(server.empties).toMatchObject([{ dir: "library/Работа", relativeDir: "Проект", name: "zero.txt" }])
    expect(server.folders).toEqual([{ parent: "library/Работа", path: "Проект/пустая" }])
    const snap = queue.snapshot()
    expect(snap.rows).toHaveLength(2)
    expect(snap.rows[1]).toMatchObject({ name: "Проект", folder: true, files: 3, filesDone: 3, state: "done" })
    expect(snap.completed).toBe(4)
    queue.dispose()
  })

  it("uploads a folder under another name («Оставить оба») and reports failures per folder", async () => {
    const server = fakeTransport("server:a", { failNames: new Set(["bad.txt"]) })
    const queue = createTransferQueue({ transport: () => server.transport, storePath: null })
    file("Фото/ok.txt"); file("Фото/bad.txt")
    await queue.enqueueUploads([{ localPath: join(tmp, "Фото"), dir: "library", as: "Фото (2)" }])
    await queue.whenIdle()
    expect(server.uploaded.map((u) => u.relativeDir)).toEqual(["Фото (2)"])
    const row = queue.snapshot().rows[0]!
    expect(row).toMatchObject({ name: "Фото (2)", state: "failed", filesFailed: 1, error: "Сервер не принял файл" })
    // Retry the folder row: only the failed file goes again.
    server.transport.upload = async (input, opts) => { opts.onProgress(1, 1); server.uploaded.push(input); return { name: input.name, skipped: false } }
    expect(queue.retry([row.id])).toBe(1)
    await queue.whenIdle()
    expect(queue.snapshot().rows[0]).toMatchObject({ state: "done", filesDone: 2 })
    queue.dispose()
  })

  it("cancels waiting and running items", async () => {
    let release!: () => void
    const hold = new Promise<void>((resolve) => { release = resolve })
    const server = fakeTransport("server:a", { hold })
    const queue = createTransferQueue({ transport: () => server.transport, storePath: null, concurrency: 1 })
    const a = file("a.txt"), b = file("b.txt")
    await queue.enqueueUploads([{ localPath: a, dir: "library" }, { localPath: b, dir: "library" }])
    expect(queue.cancel("all")).toBe(2)
    release()
    await queue.whenIdle()
    expect(queue.snapshot().rows.map((row) => row.state)).toEqual(["cancelled", "cancelled"])
    expect(server.uploaded).toEqual([])
    queue.clear()
    expect(queue.snapshot().rows).toEqual([])
    queue.dispose()
  })

  it("keeps unfinished uploads across a restart and sends them only to the same server", async () => {
    const store = join(tmp, "data", "queue.json")
    let release!: () => void
    const hold = new Promise<void>((resolve) => { release = resolve })
    const first = fakeTransport("server:a", { hold })
    const before = createTransferQueue({ transport: () => first.transport, storePath: store, concurrency: 1 })
    await before.enqueueUploads([{ localPath: file("a.txt"), dir: "library" }, { localPath: file("b.txt"), dir: "library" }])
    await before.flush()
    before.dispose()
    release()
    const kept = JSON.parse(readFileSync(store, "utf8")) as { items: Array<{ state: string; name: string }> }
    expect(kept.items.map((item) => [item.name, item.state])).toEqual([["a.txt", "queued"], ["b.txt", "queued"]])

    // Another server: nothing is sent.
    const other = fakeTransport("server:b")
    const elsewhere = createTransferQueue({ transport: () => other.transport, storePath: store })
    expect(await elsewhere.load()).toBe(2)
    elsewhere.start()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(other.uploaded).toEqual([])
    elsewhere.dispose()

    const same = fakeTransport("server:a")
    const after = createTransferQueue({ transport: () => same.transport, storePath: store })
    expect(await after.load()).toBe(2)
    expect(same.uploaded).toEqual([]) // waits until the window asks for the queue
    after.start()
    await after.whenIdle()
    expect(same.uploaded.map((u) => u.name).sort()).toEqual(["a.txt", "b.txt"])
    await after.flush()
    expect((JSON.parse(readFileSync(store, "utf8")) as { items: unknown[] }).items).toEqual([])
    after.dispose()
  })

  it("refuses Mac folders that hold keys, and needs a connection to enqueue", async () => {
    const queue = createTransferQueue({ transport: () => null, storePath: null })
    await expect(queue.enqueueUploads([{ localPath: file("a.txt"), dir: "library" }])).rejects.toThrow(/Нет связи с сервером/)
    expect(isProtectedLocalPath("/Users/owner/.ssh/id_ed25519", "/Users/owner")).toBe(true)
    expect(isProtectedLocalPath("/Users/owner/Library/Keychains", "/Users/owner")).toBe(true)
    expect(isProtectedLocalPath("/Users/owner/Documents/.sshnotes", "/Users/owner")).toBe(false)
    // `..` and another case (the Mac's disk ignores case) do not get past it.
    expect(isProtectedLocalPath("/Users/owner/Desktop/../.ssh", "/Users/owner")).toBe(true)
    expect(isProtectedLocalPath("/Users/owner/.SSH/id_ed25519", "/Users/owner")).toBe(true)
    queue.dispose()
  })

  it("checks the real place of a dropped path: no links, no key folders behind `..` or a linked parent", async () => {
    const home = join(tmp, "home")
    file("home/.ssh/id_ed25519", "private")
    file("home/Desktop/ok.txt", "ok")
    symlinkSync(join(home, ".ssh"), join(home, "Desktop", "keys"))
    symlinkSync(home, join(tmp, "via"))
    await expect(checkUploadSource(join(home, "Desktop", "..", ".ssh"), home)).rejects.toThrow(/хранит ключи/)
    await expect(checkUploadSource(join(home, "Desktop", "keys"), home)).rejects.toThrow(/ссылка/)
    await expect(checkUploadSource(join(tmp, "via", ".ssh"), home)).rejects.toThrow(/хранит ключи/)
    await expect(checkUploadSource(join(home, "Desktop", "none.txt"), home)).rejects.toThrow(/больше нет на Mac/)
    const ok = await checkUploadSource(join(tmp, "via", "Desktop", "ok.txt"), home)
    expect(ok.path).toBe(join(home, "Desktop", "ok.txt"))
    expect(ok.info.isFile()).toBe(true)
    // Dropping the home folder itself leaves the key folders out.
    const tree = await walkLocalFolder(home, 100, "home", home)
    expect(tree.files.map((f) => `${f.relativeDir}/${f.name}`)).toEqual(["home/Desktop/ok.txt"])
  })

  it("quarantines every download before it gets its final name", async () => {
    const server = fakeTransport("server:a", { files: { "library/run.command": Buffer.from("echo hi") } })
    const marked: string[] = []
    const queue = createTransferQueue({ transport: () => server.transport, storePath: null, quarantine: async (path) => { marked.push(path); expect(existsSync(path)).toBe(true) } })
    const destination = join(tmp, "out", "run.command")
    await queue.download({ paths: ["library/run.command"], zip: false, destination, name: "run.command", size: 7 }).done
    const zip = join(tmp, "out", "Отчёт.zip")
    await queue.download({ paths: ["library/x"], zip: true, zipName: "Отчёт.zip", destination: zip, name: "Отчёт.zip" }).done
    expect(marked).toEqual([`${destination}.part`, `${zip}.part`])
    // The cached copies for «Открыть в приложении» and drag-out go through the same queue.
    await ensureCachedCopy(queue, join(tmp, "cache"), { path: "library/run.command", name: "run.command", size: 7, mtimeMs: 1_700_000_000_000 }, { quiet: true })
    expect(marked).toHaveLength(3)
    queue.dispose()
    expect(quarantineValue(0x6000_0000 * 1000, "ab-cd")).toBe("0081;60000000;Gora;AB-CD")
    await expect(markQuarantined(join(tmp, "nothing"), "linux")).resolves.toBeUndefined()
  })

  it("downloads a file and a zip through .part files and reports the result", async () => {
    const server = fakeTransport("server:a", { files: { "library/a.txt": Buffer.from("hello") } })
    const queue = createTransferQueue({ transport: () => server.transport, storePath: null })
    const one = queue.download({ paths: ["library/a.txt"], zip: false, destination: join(tmp, "out", "a.txt"), name: "a.txt", size: 5 })
    expect(readFileSync(await one.done, "utf8")).toBe("hello")
    const zip = queue.download({ paths: ["library/x", "library/y"], zip: true, zipName: "Библиотека.zip", destination: join(tmp, "out", "Библиотека.zip"), name: "Библиотека.zip" })
    expect(readFileSync(await zip.done, "utf8")).toBe("PK-zip-bytes")
    expect(server.zips).toEqual([{ paths: ["library/x", "library/y"], name: "Библиотека.zip" }])
    expect(queue.downloadedPath(zip.id)).toBe(join(tmp, "out", "Библиотека.zip"))
    const missing = queue.download({ paths: ["library/none"], zip: false, destination: join(tmp, "out", "none"), name: "none" })
    await expect(missing.done).rejects.toThrow(/не найден/)
    expect(existsSync(join(tmp, "out", "none.part"))).toBe(false)
    expect(queue.snapshot().rows.map((row) => [row.kind, row.state])).toEqual([["download", "done"], ["download", "done"], ["download", "failed"]])
    queue.dispose()
  })

  it("keeps one cached copy per server file and reuses it while it is unchanged", async () => {
    const server = fakeTransport("server:a", { files: { "library/a.txt": Buffer.from("hello") } })
    const queue = createTransferQueue({ transport: () => server.transport, storePath: null })
    const entry = { path: "library/a.txt", name: "a.txt", size: 5, mtimeMs: 1_700_000_000_000 }
    const local = await ensureCachedCopy(queue, join(tmp, "cache"), entry, { quiet: true })
    expect(local).toBe(cachedPathFor(join(tmp, "cache"), entry))
    server.transport.read = async () => { throw new Error("must not download again") }
    expect(await ensureCachedCopy(queue, join(tmp, "cache"), entry, { quiet: true })).toBe(local)
    expect(queue.snapshot().rows).toEqual([]) // quiet copies stay out of the tray
    queue.dispose()
  })
})

describe("server transport", () => {
  function deps(fetch: SplitDeps["fetchResource"], calls: Array<{ path: string; input: unknown }> = []): SplitDeps {
    return {
      client: {
        getState: () => "connected", getLastError: () => null,
        query: async (path: string, input: unknown) => { calls.push({ path, input }); if (path === "fileManager.stat") throw Object.assign(new Error("Не найдено"), { code: "NOT_FOUND" }); return null },
        mutation: async (path: string, input: unknown) => { calls.push({ path, input }); return path === "fileManager.mkdirp" ? { path: "library/a/b" } : { name: (input as { name: string }).name } },
        subscription: () => { throw new Error("unused") },
      } as unknown as SplitDeps["client"],
      fetchResource: fetch, native: {} as SplitDeps["native"], cacheDir: tmp, log: () => {},
    }
  }

  it("reads files with download=1 and posts zips without an Origin header", async () => {
    const requests: Array<{ path: string; init?: { method?: string; headers?: Record<string, string>; body?: unknown } }> = []
    const transport = serverFilesTransport(deps(async (path, init) => {
      requests.push({ path, init })
      if (path.startsWith("/files/raw")) return new Response("abc", { status: 200, headers: { "content-length": "3" } })
      if (path === "/files/zip") return new Response("PK", { status: 200 })
      return new Response("", { status: 404 })
    }), "server:a")
    const read = await transport.read("library/Фото 1.jpg")
    expect(read.size).toBe(3)
    expect(requests[0]!.path).toBe(`/files/raw?path=${encodeURIComponent("library/Фото 1.jpg")}&download=1`)
    await transport.zip(["library/a", "library/b"], "Архив.zip")
    expect(requests[1]!.init).toMatchObject({ method: "POST", headers: { "content-type": "application/json" } })
    expect(JSON.parse(String(requests[1]!.init!.body))).toEqual({ paths: ["library/a", "library/b"], name: "Архив.zip" })
    expect(Object.keys(requests[1]!.init!.headers ?? {}).map((h) => h.toLowerCase())).not.toContain("origin")
    await expect(serverFilesTransport(deps(async () => new Response("", { status: 403 })), "s").read("library/x")).rejects.toThrow(/Нет доступа/)
  })

  it("creates empty files in the folder inside the dropped folder", async () => {
    const calls: Array<{ path: string; input: unknown }> = []
    const transport = serverFilesTransport(deps(async () => new Response("", { status: 404 }), calls), "server:a")
    await transport.createEmpty({ dir: "library", name: "zero.txt", relativeDir: "a/b", onConflict: "skip" })
    expect(calls.map((call) => call.path)).toEqual(["fileManager.mkdirp", "fileManager.stat", "fileManager.createFile"])
    expect(calls[2]!.input).toEqual({ dir: "library/a/b", name: "zero.txt", text: "" })
  })
})

describe("helpers", () => {
  it("reads Finder's copied file list", () => {
    const xml = `<?xml version="1.0"?><plist version="1.0"><array><string>/Users/owner/Фото &amp; видео/a.jpg</string><string>/Users/owner/b.txt</string><string>relative</string></array></plist>`
    expect(parseFilenamesPlist(xml)).toEqual(["/Users/owner/Фото & видео/a.jpg", "/Users/owner/b.txt"])
  })

  it("names zips after the folder or the shared parent", () => {
    expect(zipNameFor([{ path: "library/Фото", name: "Фото", kind: "dir" }])).toBe("Фото.zip")
    expect(zipNameFor([{ path: "library/a/x.txt", name: "x.txt", kind: "file" }, { path: "library/a/y", name: "y", kind: "dir" }])).toBe("a.zip")
    expect(zipNameFor([{ path: "library/x", name: "x", kind: "file" }, { path: "library/y", name: "y", kind: "file" }], { library: "Библиотека" })).toBe("Библиотека.zip")
    expect(zipNameFor([{ path: "library/x", name: "x", kind: "file" }, { path: "workspaces/y", name: "y", kind: "file" }])).toBe("Архив.zip")
  })

  it("checks paths and names", async () => {
    expect(isInside("/a/cache", "/a/cache/x/y")).toBe(true)
    expect(isInside("/a/cache", "/a/cache")).toBe(false)
    expect(isInside("/a/cache", "/a/cache/../secret")).toBe(false)
    expect(isRunnableName("install.command")).toBe(true)
    expect(isRunnableName("profile.mobileconfig")).toBe(true)
    for (const name of ["Установка.dmg", "Отчёт.zip", "a.tar.gz", "b.tgz", "c.xip", "d.iso"]) expect(isRunnableName(name)).toBe(true)
    expect(isRunnableName("Отчёт.pdf")).toBe(false)
    expect(macFileName("a/b:c")).toBe("a_b_c")
    expect(macFileName("..")).toBe("_")
    file("dl/a.txt")
    expect(await freeLocalName(join(tmp, "dl"), "a.txt")).toBe("a (2).txt")
    expect(await mountedDrivePath("library/../etc", tmp)).toBeNull()
    mkdirSync(join(tmp, "Gora", "library"), { recursive: true })
    expect(await mountedDrivePath("library", tmp)).toBeNull() // an ordinary folder, not the mounted disk
  })
})
