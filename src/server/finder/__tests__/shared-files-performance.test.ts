import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createHash } from "node:crypto"

const fixture = vi.hoisted(() => ({
  files: new Map<string, number>(),
  opens: 0,
  denied: new Set<string>(),
  delayMs: 0,
  watch: vi.fn(() => ({ on: vi.fn(), close: vi.fn() })),
}))
vi.mock("node:fs", async importOriginal => ({
  ...await importOriginal<typeof import("node:fs")>(),
  lstatSync: () => ({ isSymbolicLink: () => false }),
  realpathSync: (path: string) => path,
  watch: fixture.watch,
}))
vi.mock("node:fs/promises", async importOriginal => ({
  ...await importOriginal<typeof import("node:fs/promises")>(),
  realpath: async (path: string) => path,
  lstat: async (path: string) => {
    const inode = fixture.files.get(path.split("/").at(-1)!)
    return { isSymbolicLink: () => false, isDirectory: () => inode === undefined, dev: 1n, ino: BigInt(inode ?? 0), ctimeNs: 1n, mtimeNs: 1n, size: 4n, nlink: 1n }
  },
  readdir: async () => [...fixture.files.keys()].map(name => ({ name, isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false })),
  open: async (path: string) => {
    fixture.opens++
    if (fixture.delayMs) await new Promise(resolve => setTimeout(resolve, fixture.delayMs))
    if (fixture.denied.has(path.split("/").at(-1)!)) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" })
    return {
    stat: async () => ({ dev: 1n, ino: BigInt(fixture.files.get(path.split("/").at(-1)!)!),
      birthtimeNs: 0n, ctimeNs: 1n, mtimeNs: 1n, size: 4n, nlink: 1n, isFile: () => true }),
    createReadStream: () => ({ async *[Symbol.asyncIterator]() { yield Buffer.from("test") } }),
    close: async () => {},
  } },
}))
import { createSharedFileIndex, type SharedFileRecord } from "../shared-files"

const root = { id: "workspaces", path: "/fixture/workspaces", writable: true }
const digest = createHash("sha256").update("test").digest("hex")
function record(id: string, relativePath: string, inode: number, state: "present" | "missing" = "present"): SharedFileRecord {
  const statToken = `1:${inode}:1:1:4`
  return { id, rootId: root.id, relativePath, state, identity: `1:${inode}:0`, size: 4,
    sha256: digest, statToken, version: createHash("sha256").update(`${statToken}:${digest}`).digest("hex") }
}
beforeEach(() => { fixture.files.clear(); fixture.watch.mockClear(); fixture.opens = 0; fixture.denied.clear(); fixture.delayMs = 0 })
afterEach(() => { vi.useRealTimers() })

describe("bounded shared-file reconciliation", () => {
  it("reconciles a large unchanged index while yielding to the event loop and preserving every ID", async () => {
    const records = Array.from({ length: 20_000 }, (_, index) => {
      const name = `file-${index}.txt`; fixture.files.set(name, index + 1)
      return record(`id-${index}`, name, index + 1)
    })
    const onChange = vi.fn()
    const index = createSharedFileIndex({ roots: [root], initialRecords: records, onChange })
    let yielded = false
    const heartbeat = new Promise<void>(resolve => setImmediate(() => { yielded = true; resolve() }))
    try {
      const result = await index.reconcile()
      expect(yielded).toBe(true)
      expect(result).toEqual(records)
      expect(onChange).not.toHaveBeenCalled()
      // Unchanged files cost one lstat each: nothing is opened or hashed.
      expect(fixture.opens).toBe(0)
    } finally { await heartbeat }
  }, 15_000)

  it("keeps the previous record of a file it is not allowed to read and reports it", async () => {
    fixture.files.set("readable.txt", 1); fixture.files.set("final-checks.py", 2)
    const unreadable = { ...record("unreadable-id", "final-checks.py", 2), statToken: "stale" }
    const onUnreadable = vi.fn(), onChange = vi.fn()
    fixture.denied.add("final-checks.py")
    const index = createSharedFileIndex({ roots: [root], initialRecords: [unreadable], onChange, onUnreadable })
    const result = await index.reconcile()
    expect(result).toEqual([expect.objectContaining({ relativePath: "readable.txt", state: "present" }), unreadable])
    expect(onUnreadable).toHaveBeenCalledWith(`${root.path}/final-checks.py`, expect.objectContaining({ code: "EACCES" }))
    expect(onChange.mock.calls[0][0]).toEqual([expect.objectContaining({ kind: "added" })])
  })

  it("waits a multiple of the last pass duration before the next periodic pass and debounces watcher bursts", async () => {
    vi.useFakeTimers()
    fixture.files.set("slow.txt", 1)
    fixture.delayMs = 500
    let onEvent: (() => void) | undefined
    fixture.watch.mockImplementationOnce(((_path: string, _options: unknown, listener: () => void) => { onEvent = listener; return { on: vi.fn(), close: vi.fn() } }) as never)
    const index = createSharedFileIndex({ roots: [root] })
    const stop = index.startWatching({ intervalMs: 1000, idleFactor: 10, debounceMs: 100, onError: vi.fn() })
    try {
      await vi.advanceTimersByTimeAsync(600)
      expect(fixture.opens).toBe(1)
      // The pass took ~500 ms: the next periodic pass waits 10 × 500 ms, not 1000 ms.
      fixture.files.set("slow.txt", 2)
      await vi.advanceTimersByTimeAsync(1500)
      expect(fixture.opens).toBe(1)
      await vi.advanceTimersByTimeAsync(4000)
      expect(fixture.opens).toBe(2)
      // A burst of watcher events becomes one pass.
      fixture.files.set("slow.txt", 3)
      await vi.advanceTimersByTimeAsync(2000)
      for (let i = 0; i < 50; i++) onEvent?.()
      await vi.advanceTimersByTimeAsync(1200)
      expect(fixture.opens).toBe(3)
    } finally { stop() }
  })

  it("never asks the OS for recursive watches and can skip a redundant initial scan", async () => {
    vi.useFakeTimers()
    const index = createSharedFileIndex({ roots: [root], ignoredDirectoryNames: [".toolchain", "node_modules"] })
    const stop = index.startWatching({ intervalMs: 1000, initialReconcile: false, onError: vi.fn() })
    try {
      expect(fixture.watch).toHaveBeenCalledWith(root.path, { recursive: false }, expect.any(Function))
      fixture.files.set("nested-change.txt", 42)
      await vi.advanceTimersByTimeAsync(1000)
      expect(index.snapshot()).toEqual([expect.objectContaining({ relativePath: "nested-change.txt", identity: "1:42:0" })])
    } finally { stop() }
  })

  it("preserves present-path fallback for ambiguous identities without adopting a missing candidate", async () => {
    fixture.files.set("same.txt", 7)
    const present = record("present-id", "same.txt", 7)
    const missing = record("missing-id", "old.txt", 7, "missing")
    const index = createSharedFileIndex({ roots: [root], initialRecords: [missing, present] })
    expect(await index.reconcile()).toEqual([present, missing])
  })

  it("restores a unique missing identity after rename and keeps fully ambiguous missing identities distinct", async () => {
    fixture.files.set("restored.txt", 7)
    const missing = record("restored-id", "old.txt", 7, "missing")
    const onChange = vi.fn()
    const index = createSharedFileIndex({ roots: [root], initialRecords: [missing], onChange })
    expect(await index.reconcile()).toEqual([expect.objectContaining({ id: missing.id, relativePath: "restored.txt", state: "present" })])
    expect(onChange.mock.calls[0][0][0]).toMatchObject({ before: missing, kind: "renamed" })
    const other = record("other-id", "other.txt", 7, "missing")
    const ambiguous = await createSharedFileIndex({ roots: [root], initialRecords: [missing, other] }).reconcile()
    expect([missing.id, other.id]).not.toContain(ambiguous[0].id)
    expect(ambiguous.slice(1)).toEqual([missing, other])
  })

  it("never adopts an inode identity from a different root", async () => {
    fixture.files.set("same.txt", 7)
    const original = record("original-id", "same.txt", 7)
    const result = await createSharedFileIndex({ roots: [{ ...root, id: "library" }], initialRecords: [original] }).reconcile()
    expect(result[0]).toMatchObject({ rootId: "library", relativePath: "same.txt", state: "present" })
    expect(result[0].id).not.toBe(original.id)
    expect(result[1]).toEqual({ ...original, state: "missing" })
  })
})
