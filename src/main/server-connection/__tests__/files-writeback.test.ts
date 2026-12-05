/**
 * Write-back of «Открыть в приложении» copies (split/files-writeback.ts):
 * saves go back with the server version they were based on, rename-replace
 * saves and polling are seen, app temp files are ignored, a conflict or a
 * vanished server file keeps both, failures are retried and reported once,
 * the list survives restarts and quit. Fake timers, an in-memory Mac folder
 * and a fake server; the cache helpers and the server transport's
 * outdated-server check use real files and a fake client.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  copyLooksEdited, ensureCachedCopy, localFilesTransport, openCopyPathFor, pruneCache, readCopyStamp, remoteVersion, serverFilesTransport, writeCopyStamp,
  type FilesTransport, type LocalDrive, type TransferQueue,
} from "../split/files-transfers"
import { conflictCopyName, createWriteback, isWritebackJunk, type WritebackEvent, type WritebackOptions } from "../split/files-writeback"
import type { SplitDeps } from "../split/types"

vi.mock("../split/upload-client", () => ({ uploadFileAsset: async () => ({ id: "a".repeat(32) }) }))

const LOCAL = "/cache/files-open/abc/Отчёт.docx"
const SERVER = "library/Работа/Отчёт.docx"
const coded = (code: string, message = code) => Object.assign(new Error(message), { code })

function setup(extra: Partial<WritebackOptions> & { noWatch?: boolean } = {}) {
  const local = new Map<string, { size: number; mtimeMs: number; ino: number }>()
  const server = new Map<string, { size: number; mtimeMs: number }>([[SERVER, { size: 10, mtimeMs: 1_700_000_000_000 }]])
  const dirs = new Set(["library", "library/Работа"])
  local.set(LOCAL, { ...server.get(SERVER)!, ino: 1 })
  let listener: ((name: string | null) => void) | null = null
  let localClock = 1_800_000_000_000, serverClock = 1_900_000_000_000, inode = 1
  const state = { offline: false, stats: 0, down: false, key: "server:a", hang: false, aborted: false, uploadError: null as Error | null, closes: 0, onSetMtime: null as null | (() => void), stamps: 0, overError: null as Error | null }
  const kept: { text: string | null; writes: number; readError: Error | null; backups: number } = { text: null, writes: 0, readError: null, backups: 0 }
  const overs: Array<{ path: string; base: string }> = []
  const uploads: Array<{ dir: string; name: string; onConflict?: string }> = []
  const transport: FilesTransport = {
    get key() { return state.key },
    stat: async (path) => { const file = server.get(path); if (!file) throw coded("NOT_FOUND"); return { name: path.split("/").pop()!, kind: "file", ...file } },
    read: async () => { throw new Error("not used") },
    zip: async () => { throw new Error("not used") },
    upload: async (input) => {
      if (state.offline) throw new Error("fetch failed")
      if (state.uploadError) throw state.uploadError
      uploads.push({ dir: input.dir, name: input.name, onConflict: input.onConflict })
      if (!dirs.has(input.dir)) throw coded("NOT_FOUND")
      server.set(`${input.dir}/${input.name}`, { size: local.get(input.localPath)!.size, mtimeMs: ++serverClock })
      return { name: input.name, skipped: false }
    },
    uploadOver: async (input, options) => {
      if (state.hang) return new Promise((_resolve, reject) => options?.signal?.addEventListener("abort", () => { state.aborted = true; reject(Object.assign(new Error("aborted"), { name: "AbortError" })) }))
      if (state.offline) throw new Error("fetch failed")
      overs.push({ path: input.path, base: input.base })
      if (state.overError) throw state.overError
      const file = server.get(input.path)
      if (!file) throw coded("NOT_FOUND")
      if (remoteVersion(file) !== input.base) throw coded("CONFLICT", "Файл изменён в другом месте")
      const next = { size: local.get(input.localPath)!.size, mtimeMs: (serverClock += 1000) }
      server.set(input.path, next)
      return { name: input.path.split("/").pop()!, kind: "file", ...next }
    },
    createEmpty: async () => { throw new Error("not used") },
    mkdirp: async () => { throw new Error("not used") },
  }
  const events: WritebackEvent[] = []
  const make = () => createWriteback({
    transport: () => (state.down ? null : transport),
    onEvent: (event) => events.push(event),
    store: {
      read: async () => { if (kept.readError) throw kept.readError; return kept.text },
      write: async (text) => { kept.text = text; kept.writes++ },
      backup: async () => { kept.backups++ },
    },
    stat: async (path) => { state.stats++; return local.get(path) ?? null },
    stamp: async () => { state.stamps++ },
    setMtime: async (path, mtimeMs) => { state.onSetMtime?.(); const file = local.get(path); if (file) local.set(path, { ...file, mtimeMs }) },
    watchDir: extra.noWatch ? () => null : (_dir, onChange) => { listener = onChange; return () => { state.closes++; listener = null } },
    retryMs: [5000, 15000],
    ...extra,
  })
  const t = {
    local, server, dirs, events, overs, uploads, state, kept, transport,
    writeback: make(),
    /** Gora quits (nothing flushed) and starts again with the kept list. */
    async restart() { t.writeback.dispose(); t.writeback = make(); return t.writeback.load() },
    /** The copy changes while Gora is not watching. */
    editOffline(size: number) { local.set(LOCAL, { size, mtimeMs: (localClock += 1000), ino: inode }) },
    track: () => t.writeback.track({ path: SERVER, name: "Отчёт.docx", localPath: LOCAL, base: remoteVersion(server.get(SERVER)!), key: "server:a" }),
    /** The app writes the copy in place (`replace`: a new file renamed over it). */
    save(size: number, name: string | null = "Отчёт.docx", replace = false) {
      if (replace) inode++
      local.set(LOCAL, { size, mtimeMs: (localClock += 1000), ino: inode }); listener?.(name)
    },
    event(name: string | null) { listener?.(name) },
    remove() { local.delete(LOCAL); listener?.("Отчёт.docx") },
    get watching() { return listener !== null },
  }
  return t
}
const stored = (t: ReturnType<typeof setup>) => (JSON.parse(t.kept.text!) as { files: Array<Record<string, unknown>> }).files

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe("write-back", () => {
  it("uploads a save with the base version and the next save with the new one", async () => {
    const t = setup()
    await t.track()
    const first = remoteVersion(t.server.get(SERVER)!)
    t.save(12)
    await vi.advanceTimersByTimeAsync(1000)
    t.save(14) // still saving: the quiet period starts again
    await vi.advanceTimersByTimeAsync(2000)
    expect(t.overs).toEqual([])
    await vi.advanceTimersByTimeAsync(1000)
    expect(t.overs).toEqual([{ path: SERVER, base: first }])
    expect(t.server.get(SERVER)!.size).toBe(14)
    // The copy now has the server's date: the next «Открыть» reuses it.
    expect(t.local.get(LOCAL)!.mtimeMs).toBe(t.server.get(SERVER)!.mtimeMs)
    expect(await t.writeback.hasLocalChanges(LOCAL)).toBe(false)
    expect(t.events.map((e) => e.state)).toEqual(["saving", "saved"])
    const second = remoteVersion(t.server.get(SERVER)!)
    t.save(20)
    expect(await t.writeback.hasLocalChanges(LOCAL)).toBe(true)
    await vi.advanceTimersByTimeAsync(3000)
    expect(t.overs).toEqual([{ path: SERVER, base: first }, { path: SERVER, base: second }])
    // Our own date change is not a save.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(t.overs).toHaveLength(2)
    t.writeback.dispose()
  })

  it("sees a rename-replace save and a save the folder watch missed", async () => {
    const t = setup()
    await t.track()
    t.remove()
    await vi.advanceTimersByTimeAsync(800)
    t.save(30, ".Отчёт.docx.sb-1a2b3c-XyZ", true) // the temp file's name only: ignored
    t.event("Отчёт.docx") // renamed over the copy
    await vi.advanceTimersByTimeAsync(3000)
    expect(t.overs).toHaveLength(1)
    expect(t.server.get(SERVER)!.size).toBe(30)
    t.writeback.dispose()

    const polled = setup({ noWatch: true })
    await polled.track()
    polled.save(40)
    await vi.advanceTimersByTimeAsync(2000 + 2500 + 100)
    expect(polled.overs).toHaveLength(1)
    polled.writeback.dispose()
  })

  it("ignores lock and temp files of the apps and shortens long copy names", async () => {
    for (const name of ["~$Отчёт.docx", ".~lock.Отчёт.docx#", "~WRL0001.tmp", ".DS_Store", "._Отчёт.docx", "Отчёт.docx.sb-abc123-def456", "x.swp", "x~"]) expect(isWritebackJunk(name), name).toBe(true)
    for (const name of ["Отчёт.docx", "План.xlsx", "Слайды.key"]) expect(isWritebackJunk(name), name).toBe(false)
    expect(conflictCopyName("Отчёт.docx")).toBe("Отчёт (изменено на Mac).docx")
    expect(conflictCopyName("README")).toBe("README (изменено на Mac)")
    const long = conflictCopyName(`${"ж".repeat(120)}.docx`)
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(245)
    expect(long.endsWith(" (изменено на Mac).docx")).toBe(true)
    expect(long).not.toContain("�")
    const t = setup({ pollMs: 60_000 })
    await t.track()
    const stats = t.state.stats
    t.event("~$Отчёт.docx")
    t.event(".~lock.Отчёт.docx#")
    await vi.advanceTimersByTimeAsync(5000)
    expect(t.state.stats).toBe(stats)
    t.writeback.dispose()
  })

  it("keeps both on a conflict and sends later saves to the Mac's copy", async () => {
    const t = setup()
    await t.track()
    t.server.set(SERVER, { size: 99, mtimeMs: 1_750_000_000_000 }) // edited elsewhere
    t.save(12)
    await vi.advanceTimersByTimeAsync(3000)
    const copyPath = "library/Работа/Отчёт (изменено на Mac).docx"
    expect(t.uploads).toEqual([{ dir: "library/Работа", name: "Отчёт (изменено на Mac).docx", onConflict: "keepBoth" }])
    expect(t.events.at(-1)).toEqual({ path: SERVER, name: "Отчёт.docx", state: "conflict", copyName: "Отчёт (изменено на Mac).docx" })
    expect(t.writeback.targetOf(LOCAL)).toBe(copyPath)
    const copyBase = remoteVersion(t.server.get(copyPath)!)
    t.save(13)
    await vi.advanceTimersByTimeAsync(3000)
    expect(t.overs.at(-1)).toEqual({ path: copyPath, base: copyBase })
    expect(t.server.get(SERVER)!.size).toBe(99)
    t.writeback.dispose()
  })

  it("saves aside when the server file was moved or trashed, into the drive root when its folder is gone too", async () => {
    const t = setup()
    await t.track()
    t.server.delete(SERVER)
    t.save(12)
    await vi.advanceTimersByTimeAsync(3000)
    expect(t.uploads.at(-1)).toEqual({ dir: "library/Работа", name: "Отчёт (изменено на Mac).docx", onConflict: "keepBoth" })
    expect(t.events.at(-1)).toMatchObject({ state: "conflict", copyName: "Отчёт (изменено на Mac).docx" })
    t.writeback.dispose()

    const u = setup()
    await u.track()
    u.server.delete(SERVER)
    u.dirs.delete("library/Работа")
    u.save(12)
    await vi.advanceTimersByTimeAsync(3000)
    expect(u.uploads.map((upload) => upload.dir)).toEqual(["library/Работа", "library"])
    expect(u.writeback.targetOf(LOCAL)).toBe("library/Отчёт (изменено на Mac).docx")
    u.writeback.dispose()
  })

  it("waits for a connection without counting attempts, retries failures, reports once and tries again when the server is back", async () => {
    const t = setup()
    await t.track()
    t.state.down = true
    t.save(12)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(t.events.map((e) => e.state)).toEqual([]) // nothing to report while not connected
    t.state.down = false
    t.state.offline = true // connected, but the request fails
    await vi.advanceTimersByTimeAsync(5000 + 5000 + 15000 + 100)
    expect(t.events.map((e) => e.state)).toEqual(["saving", "failed"])
    expect(t.events.at(-1)).toMatchObject({ error: "Нет связи с сервером" })
    expect(await t.writeback.hasLocalChanges(LOCAL)).toBe(true)
    await vi.advanceTimersByTimeAsync(120_000) // background retries fail quietly
    expect(t.events.filter((e) => e.state === "failed")).toHaveLength(1)
    t.state.offline = false
    await vi.advanceTimersByTimeAsync(62_000)
    expect(t.events.at(-1)).toMatchObject({ state: "saved" })
    expect(t.server.get(SERVER)!.size).toBe(12)
    t.writeback.dispose()
  })

  it("reports a permanent failure once without retrying", async () => {
    const t = setup()
    await t.track()
    t.server.set(SERVER, { size: 99, mtimeMs: 1 })
    t.state.uploadError = coded("BAD_REQUEST", "Слишком длинное имя")
    t.save(12)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(t.events.filter((e) => e.state === "failed")).toEqual([expect.objectContaining({ error: "Слишком длинное имя" })])
    expect(t.overs).toHaveLength(1)
    t.writeback.dispose()
  })

  it("does not send a copy to another server, and tells why", async () => {
    const t = setup()
    await t.track()
    t.state.key = "server:b"
    t.save(12)
    await vi.advanceTimersByTimeAsync(3000)
    expect(t.events.at(-1)).toMatchObject({ state: "failed", error: expect.stringContaining("другого сервера") })
    expect(t.overs).toEqual([])
    expect(await t.writeback.copiesOf("server:b", SERVER)).toEqual([])
    expect(await t.writeback.copiesOf("server:a", SERVER)).toEqual([expect.objectContaining({ localPath: LOCAL, dirty: true })])
    t.state.key = "server:a"
    await vi.advanceTimersByTimeAsync(62_000)
    expect(t.events.at(-1)).toMatchObject({ state: "saved" })
    t.writeback.dispose()
  })

  it("uploads again when a save lands while the copy gets the server's date", async () => {
    const t = setup()
    await t.track()
    t.state.onSetMtime = () => { t.state.onSetMtime = null; t.save(12, null, true) } // same size, new file
    t.save(12)
    await vi.advanceTimersByTimeAsync(3000)
    expect(t.overs).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(t.overs).toHaveLength(2)
    t.writeback.dispose()
  })

  it("reuses the watch when the copy is opened again, and an edit saved meanwhile keeps its base", async () => {
    const t = setup()
    await t.track()
    const base = remoteVersion(t.server.get(SERVER)!)
    await t.track()
    expect(t.writeback.size()).toBe(1)
    // «Открыть» looked, then the app saved before the copy was taken again (held: no event yet).
    const release = t.writeback.hold(LOCAL)
    t.save(51)
    t.server.set(SERVER, { size: 50, mtimeMs: 1_760_000_000_000 })
    await t.writeback.track({ path: SERVER, name: "Отчёт.docx", localPath: LOCAL, base: remoteVersion(t.server.get(SERVER)!), key: "server:a" })
    expect(await t.writeback.hasLocalChanges(LOCAL)).toBe(true)
    release()
    await vi.advanceTimersByTimeAsync(3000)
    expect(t.overs).toEqual([{ path: SERVER, base }]) // the old base: a conflict, kept aside
    expect(t.events.at(-1)).toMatchObject({ state: "conflict" })
    t.writeback.dispose()
  })

  it("stamps the copy after a save, sends an emptied file after a few quiet periods, keeps the store still while waiting", async () => {
    const t = setup()
    await t.track()
    t.save(12)
    await vi.advanceTimersByTimeAsync(3000)
    expect(t.state.stamps).toBe(1)
    t.save(0)
    await vi.advanceTimersByTimeAsync(2600)
    expect(t.overs).toHaveLength(1) // maybe an app about to write it
    await vi.advanceTimersByTimeAsync(2500 * 2 + 100)
    expect(t.overs).toHaveLength(2)
    expect(t.server.get(SERVER)!.size).toBe(0)
    t.state.down = true
    t.save(5)
    await vi.advanceTimersByTimeAsync(3000)
    const writes = t.kept.writes
    await vi.advanceTimersByTimeAsync(60_000) // looks again every 5 s
    expect(t.kept.writes).toBe(writes)
    t.writeback.dispose()
  })

  it("retries a vanished upload, and gives up on an upload the server refuses", async () => {
    const t = setup()
    await t.track()
    t.state.overError = Object.assign(new Error("Загрузка пропала с сервера"), { code: "PRECONDITION_FAILED" })
    t.save(12)
    await vi.advanceTimersByTimeAsync(3000)
    t.state.overError = null
    await vi.advanceTimersByTimeAsync(5100)
    expect(t.events.at(-1)).toMatchObject({ state: "saved" })
    t.state.overError = Object.assign(new Error("Сервер не принял «Отчёт.docx»: слишком большой"), { name: "UploadClientError", code: "chunk_rejected", status: 413 })
    t.save(13)
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(t.events.filter((e) => e.state === "failed")).toHaveLength(1)
    expect(t.overs).toHaveLength(3)
    t.writeback.dispose()
  })

  it("retries a failed save less and less often", async () => {
    const t = setup({ retryMs: [] })
    await t.track()
    t.state.offline = true
    t.save(12)
    await vi.advanceTimersByTimeAsync(3000) // failed at once
    const at = () => t.overs.length
    t.state.offline = false
    t.state.overError = new Error("fetch failed")
    await vi.advanceTimersByTimeAsync(61_000); const one = at()
    await vi.advanceTimersByTimeAsync(121_000); const two = at()
    await vi.advanceTimersByTimeAsync(121_000); const three = at()
    expect([one, two, three]).toEqual([1, 2, 2]) // 60 s, then 120 s, then 240 s
    t.writeback.dispose()
  })

  it("never forgets an idle copy: the folder watch stops, a slow poll still sends a save", async () => {
    const t = setup({ idleMs: 60_000, idlePollMs: 30_000 })
    await t.track()
    await vi.advanceTimersByTimeAsync(65_000)
    expect(t.watching).toBe(false)
    expect(t.writeback.size()).toBe(1)
    t.editOffline(77) // no folder event
    await vi.advanceTimersByTimeAsync(30_000 + 2500 + 2000)
    expect(t.server.get(SERVER)!.size).toBe(77)
    expect(t.watching).toBe(true) // watched closely again
    t.writeback.dispose()
  })

  it("makes room only with a copy that is still as synced on disk", async () => {
    const t = setup({ maxFiles: 1, noWatch: true, pollMs: 60_000 })
    await t.track()
    t.editOffline(15) // saved, not seen yet
    await expect(t.writeback.track({ path: "library/b.txt", name: "b.txt", localPath: "/cache/b/b.txt", base: "1-1", key: "server:a" })).rejects.toThrow(/ещё не на сервере/)
    expect(t.writeback.targetOf(LOCAL)).toBe(SERVER)
    await vi.advanceTimersByTimeAsync(3000)
    expect(t.server.get(SERVER)!.size).toBe(15)
    t.writeback.dispose()
  })

  it("makes room only with clean copies, and forgets a copy that is gone", async () => {
    const t = setup({ maxFiles: 1, missingMs: 60_000 })
    await t.track()
    t.save(12)
    t.state.down = true
    await vi.advanceTimersByTimeAsync(3000)
    await expect(t.writeback.track({ path: "library/b.txt", name: "b.txt", localPath: "/cache/b/b.txt", base: "1-1", key: "server:a" })).rejects.toThrow(/ещё не на сервере/)
    expect(t.writeback.targetOf(LOCAL)).toBe(SERVER)
    t.state.down = false
    await vi.advanceTimersByTimeAsync(6000)
    await t.writeback.track({ path: "library/b.txt", name: "b.txt", localPath: "/cache/b/b.txt", base: "1-1", key: "server:a" })
    expect(t.writeback.targetOf(LOCAL)).toBeNull() // the clean one made room
    // b.txt's copy does not exist: forgotten after a while.
    await vi.advanceTimersByTimeAsync(65_000)
    expect(t.writeback.size()).toBe(0)
    t.writeback.dispose()
  })

  it("stops an upload in flight on dispose", async () => {
    const t = setup()
    await t.track()
    t.state.hang = true
    t.save(12)
    await vi.advanceTimersByTimeAsync(3000)
    t.writeback.dispose()
    await vi.advanceTimersByTimeAsync(10)
    expect(t.state.aborted).toBe(true)
  })
})

describe("write-back across restarts and quit", () => {
  it("uploads an edit made while Gora was closed with the stored base", async () => {
    const t = setup()
    await t.track()
    const base = remoteVersion(t.server.get(SERVER)!)
    await vi.advanceTimersByTimeAsync(10)
    expect(stored(t)).toEqual([expect.objectContaining({ key: "server:a", openedPath: SERVER, path: SERVER, localPath: LOCAL, base, pending: false })])
    t.writeback.dispose()
    t.editOffline(33)
    t.state.down = true // not connected yet after the restart
    expect(await t.restart()).toBe(1)
    expect(await t.writeback.hasLocalChanges(LOCAL)).toBe(true)
    await vi.advanceTimersByTimeAsync(8000)
    expect(t.overs).toEqual([])
    t.state.down = false
    await vi.advanceTimersByTimeAsync(5000)
    expect(t.overs).toEqual([{ path: SERVER, base }])
    expect(t.server.get(SERVER)!.size).toBe(33)
    expect(stored(t)[0]).toMatchObject({ base: remoteVersion(t.server.get(SERVER)!), pending: false })
    t.writeback.dispose()
  })

  it("keeps an edited copy after a restart and keeps both on a conflict", async () => {
    const t = setup()
    await t.track()
    t.state.down = true
    t.save(44)
    await vi.advanceTimersByTimeAsync(2600)
    t.server.set(SERVER, { size: 7, mtimeMs: 1_750_000_000_000 })
    await t.restart()
    expect(await t.writeback.copiesOf("server:a", SERVER)).toEqual([expect.objectContaining({ localPath: LOCAL, dirty: true })])
    t.state.down = false
    await vi.advanceTimersByTimeAsync(3000)
    expect(t.uploads).toEqual([{ dir: "library/Работа", name: "Отчёт (изменено на Mac).docx", onConflict: "keepBoth" }])
    expect(stored(t)[0]).toMatchObject({ openedPath: SERVER, path: "library/Работа/Отчёт (изменено на Mac).docx", pending: false })
    t.writeback.dispose()
  })

  it("an edited copy without a record goes up with an unknown base", async () => {
    const t = setup()
    t.editOffline(21)
    await t.writeback.track({ path: SERVER, name: "Отчёт.docx", localPath: LOCAL, base: remoteVersion(t.server.get(SERVER)!), key: "server:a", edited: true })
    await vi.advanceTimersByTimeAsync(100)
    expect(t.overs).toEqual([{ path: SERVER, base: "unknown" }])
    expect(t.events.at(-1)).toMatchObject({ state: "conflict" }) // the fake server compares versions only
    t.writeback.dispose()
  })

  it("sends a save still waiting for its quiet period on quit", async () => {
    const t = setup()
    await t.track()
    t.save(55)
    await vi.advanceTimersByTimeAsync(10)
    expect(t.writeback.pending()).toBe(1)
    await t.writeback.flush(8000)
    expect(t.server.get(SERVER)!.size).toBe(55)
    expect(t.writeback.pending()).toBe(0)
    expect(stored(t)[0]).toMatchObject({ pending: false, base: remoteVersion(t.server.get(SERVER)!) })
    t.writeback.dispose()
    const u = setup()
    await u.track()
    u.state.down = true
    u.save(66)
    await vi.advanceTimersByTimeAsync(10)
    await u.writeback.flush(8000)
    expect(stored(u)[0]).toMatchObject({ pending: true })
    u.state.down = false
    await u.restart()
    await vi.advanceTimersByTimeAsync(3000)
    expect(u.server.get(SERVER)!.size).toBe(66)
    u.writeback.dispose()
  })

  it("never writes over a list it could not read, and sets an unreadable one aside", async () => {
    const t = setup()
    t.kept.text = "{\"files\":[]}"
    t.kept.readError = coded("EIO")
    expect(await t.writeback.load()).toBe(0)
    await t.track()
    await vi.advanceTimersByTimeAsync(10)
    expect(t.kept.writes).toBe(0)
    t.writeback.dispose()
    const u = setup()
    u.kept.text = "{broken"
    expect(await u.writeback.load()).toBe(0)
    expect(u.kept.backups).toBe(1)
    await u.track()
    await vi.advanceTimersByTimeAsync(10)
    expect(stored(u)).toHaveLength(1)
    u.writeback.dispose()
  })
})

describe("cache and transports", () => {
  it("keeps copies per server and version, tells edited copies by their stamp, and prunes only unwatched folders", async () => {
    vi.useRealTimers()
    const tmp = mkdtempSync(join(tmpdir(), "gora-writeback-"))
    try {
      const entry = { path: SERVER, name: "Отчёт.docx", size: 3, mtimeMs: 1_700_000_000_000 }
      const a = openCopyPathFor(tmp, "server:a", entry), b = openCopyPathFor(tmp, "server:b", entry), v = openCopyPathFor(tmp, "server:a", entry, "3-1")
      expect(new Set([a, b, v]).size).toBe(3)
      // Two opens at once share one download; the copy gets the server's date and a stamp.
      let downloads = 0
      const queue = {
        download: (spec: { destination: string }) => ({ id: "x", done: (async () => {
          downloads++
          await new Promise((done) => setTimeout(done, 20))
          mkdirSync(dirname(spec.destination), { recursive: true })
          writeFileSync(spec.destination, "abc")
          return spec.destination
        })() }),
      } as unknown as TransferQueue
      await Promise.all([ensureCachedCopy(queue, tmp, entry, { localPath: a }), ensureCachedCopy(queue, tmp, entry, { localPath: a })])
      expect(downloads).toBe(1)
      expect(await readCopyStamp(a)).toMatchObject({ size: 3 })
      // Gora's own date (whatever its sub-millisecond part reads back as) is never an edit.
      expect(await copyLooksEdited(a)).toBe(false)
      utimesSync(a, 1_700_000_000.1234567, 1_700_000_000.1234567)
      await writeCopyStamp(a)
      expect(await copyLooksEdited(a)).toBe(false)
      writeFileSync(a, "abcd") // an app saved it
      expect(await copyLooksEdited(a)).toBe(true)
      expect(await copyLooksEdited(b)).toBe(false) // no copy, no stamp
      mkdirSync(dirname(b), { recursive: true })
      writeFileSync(b, "x")
      expect(await copyLooksEdited(b)).toBe(false) // no stamp: nothing to tell
      const old = Date.now() / 1000 - 10 * 86_400
      utimesSync(dirname(a), old, old); utimesSync(dirname(b), old, old)
      await pruneCache(tmp, 86_400_000, Date.now(), new Set([dirname(a)]))
      expect([existsSync(a), existsSync(b)]).toEqual([true, false])
    } finally { rmSync(tmp, { recursive: true, force: true }) }
  })

  it("replaces through the local drive with the base version", async () => {
    vi.useRealTimers()
    const tmp = mkdtempSync(join(tmpdir(), "gora-writeback-"))
    try {
      const source = join(tmp, "a.txt")
      writeFileSync(source, "новое")
      const calls: Array<{ path: string; base: string; text: string; consume?: boolean }> = []
      const drive = {
        replaceFile: async (input: { sourcePath: string; path: string; base: string; consume?: boolean }) => {
          calls.push({ path: input.path, base: input.base, text: readFileSync(input.sourcePath, "utf8"), consume: input.consume })
          return { name: "a.txt", kind: "file" as const, size: 10, mtimeMs: 123 }
        },
      } as unknown as LocalDrive
      expect(await localFilesTransport(() => drive).uploadOver({ localPath: source, path: "library/a.txt", base: "5-1" })).toEqual({ name: "a.txt", kind: "file", size: 10, mtimeMs: 123 })
      expect(calls).toEqual([{ path: "library/a.txt", base: "5-1", text: "новое", consume: true }])
    } finally { rmSync(tmp, { recursive: true, force: true }) }
  })

  it("calls replaceUpload and refuses an outdated server instead of reporting a save", async () => {
    vi.useRealTimers()
    const calls: Array<{ path: string; input: unknown }> = []
    let answer: (input: Record<string, unknown>) => unknown = (input) => ({ name: String(input.path).split("/").pop(), kind: "file", size: 3, mtimeMs: 5 })
    const deps = {
      client: {
        getState: () => "connected", getLastError: () => null,
        query: async () => null,
        mutation: async (path: string, input: Record<string, unknown>) => { calls.push({ path, input }); return answer(input) },
        subscription: () => { throw new Error("unused") },
      } as unknown as SplitDeps["client"],
      fetchResource: async () => new Response(""), native: {} as SplitDeps["native"], cacheDir: tmpdir(), log: () => {},
    } as SplitDeps
    const transport = serverFilesTransport(deps, "server:a")
    const dir = mkdtempSync(join(tmpdir(), "gora-writeback-")), doc = join(dir, "a.docx")
    writeFileSync(doc, "abc")
    expect(await transport.uploadOver({ localPath: doc, path: "library/a.docx", base: "3-1" })).toEqual({ name: "a.docx", kind: "file", size: 3, mtimeMs: 5 })
    expect(calls).toEqual([{ path: "fileManager.replaceUpload", input: { uploadId: "a".repeat(32), path: "library/a.docx", base: "3-1" } }])
    answer = () => { throw coded("NOT_FOUND", "No procedure found on path \"fileManager.replaceUpload\"") }
    await expect(transport.uploadOver({ localPath: doc, path: "library/a.docx", base: "3-1" })).rejects.toMatchObject({ code: "OUTDATED", message: expect.stringContaining("устарел") })
    answer = () => ({ name: "a (2).docx", kind: "file", size: 3, mtimeMs: 5 })
    await expect(transport.uploadOver({ localPath: doc, path: "library/a.docx", base: "3-1" })).rejects.toMatchObject({ code: "OUTDATED" })
    // An emptied file: no upload, the server writes it empty.
    const tmp = mkdtempSync(join(tmpdir(), "gora-writeback-"))
    try {
      writeFileSync(join(tmp, "a.docx"), "")
      answer = (input) => ({ name: String(input.path).split("/").pop(), kind: "file", size: 0, mtimeMs: 6 })
      calls.length = 0
      await transport.uploadOver({ localPath: join(tmp, "a.docx"), path: "library/a.docx", base: "3-5" })
      expect(calls).toEqual([{ path: "fileManager.replaceUpload", input: { path: "library/a.docx", base: "3-5" } }])
    } finally { rmSync(tmp, { recursive: true, force: true }); rmSync(dir, { recursive: true, force: true }) }
  })
})
