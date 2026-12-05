/**
 * The heap a full reconciliation pass needs on top of the records it already holds. The server holds the whole index
 * in memory (3.75M records on the production profile); before the lean pass every reconcile allocated several
 * Map/Set/array structures of one entry per record and crossed the 8 GB heap limit (2026-12 crash loop). The
 * extra heap is measured here on 400 000 synthetic records (file system mocked: one lstat per unchanged file).
 */
import { describe, expect, it, vi } from "vitest"
import { createHash } from "node:crypto"
import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"

const fixture = vi.hoisted(() => ({ names: [] as string[], inodes: new Map<string, number>() }))
vi.mock("node:fs", async importOriginal => ({
  ...await importOriginal<typeof import("node:fs")>(),
  lstatSync: () => ({ isSymbolicLink: () => false }),
  realpathSync: (path: string) => path,
  watch: () => ({ on: () => {}, close: () => {} }),
}))
vi.mock("node:fs/promises", async importOriginal => ({
  ...await importOriginal<typeof import("node:fs/promises")>(),
  realpath: async (path: string) => path,
  lstat: async (path: string) => {
    const inode = fixture.inodes.get(path.slice(path.lastIndexOf("/") + 1))
    return { isSymbolicLink: () => false, isDirectory: () => inode === undefined, isFile: () => inode !== undefined, dev: 1n, ino: BigInt(inode ?? 0), ctimeNs: 1n, mtimeNs: 1n, size: 4n, nlink: 1n }
  },
  readdir: async () => fixture.names.map(name => ({ name, isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false })),
}))
import { createSharedFileIndex, type SharedFileRecord } from "../shared-files"

setFlagsFromString("--expose-gc")
const gc = (): void => { (runInNewContext("gc") as () => void)() }
const digest = createHash("sha256").update("test").digest("hex")
const root = { id: "workspaces", path: "/fixture/workspaces", writable: true }

describe("lean reconciliation pass", () => {
  const count = 400_000
  // Strings made by concatenation are ropes until first hashed; the server's come flat from SQLite. Make them flat here.
  const flat = (text: string): string => Buffer.from(text, "latin1").toString("latin1")
  const build = (): SharedFileRecord[] => {
    if (fixture.names.length === 0) {
      for (let i = 0; i < count; i++) { const name = flat(`file-${i}.txt`); fixture.names.push(name); fixture.inodes.set(name, i + 1) }
    }
    return Array.from({ length: count }, (_, i) => {
      const inode = i + 1, statToken = flat(`1:${inode}:1:1:4`)
      return { id: flat(`00000000-0000-4000-8000-${String(i).padStart(12, "0")}`), rootId: root.id, relativePath: fixture.names[i]!, state: "present" as const, identity: flat(`1:${inode}:0`), size: 4,
        sha256: digest, statToken, version: flat(`${digest.slice(0, 32)}${String(i).padStart(32, "0")}`) }
    })
  }

  it("needs a small fraction of a record's own size per record on top of the held index", async () => {
    const records = build()
    const index = createSharedFileIndex({ roots: [root], initialRecords: records, ownInitialRecords: true, scanConcurrency: 256 })
    gc()
    const baseline = process.memoryUsage().heapUsed
    let peak = baseline, sampling = true
    const sampler = (async () => { while (sampling) { peak = Math.max(peak, process.memoryUsage().heapUsed); await new Promise(resolve => setTimeout(resolve, 3)) } })()
    const started = Date.now()
    const result = await index.reconcile() // the caller's copy of the result is part of the measurement only for tests
    const took = Date.now() - started
    sampling = false
    await sampler
    const extraPerRecord = (peak - baseline) / count
    console.info(`[memory] ${count} records: pass +${Math.round((peak - baseline) / 1048576)} MB (${Math.round(extraPerRecord)} B/record), ${took} ms`)
    expect(result).toHaveLength(count)
    // The returned copy of the result is about 140 B/record by itself; the pass adds the rest (the former pass measured 985 B/record here).
    expect(extraPerRecord).toBeLessThan(Number(process.env.GORA_TEST_PASS_BYTES_PER_RECORD ?? 520))
  }, 120_000)

  it("a scoped refresh of one file builds no per-record tables (transient overhead, a fraction of a full pass)", async () => {
    const records = build()
    const index = createSharedFileIndex({ roots: [root], initialRecords: records, ownInitialRecords: true })
    gc()
    const baseline = process.memoryUsage().heapUsed
    let peak = baseline, sampling = true
    const sampler = (async () => { while (sampling) { peak = Math.max(peak, process.memoryUsage().heapUsed); await new Promise(resolve => setTimeout(resolve, 3)) } })()
    await index.refresh([{ rootId: root.id, relativePath: "file-5.txt" }])
    sampling = false
    await sampler
    const extraPerRecord = (peak - baseline) / count
    console.info(`[memory] scoped refresh over ${count} records: +${Math.round((peak - baseline) / 1048576)} MB (${extraPerRecord.toFixed(1)} B/record)`)
    expect(index.size()).toBe(count)
    // Measured peak includes short-lived garbage of the walk over the records; the former scoped pass tabled every record (~985 B/record).
    expect(extraPerRecord).toBeLessThan(150)
  }, 120_000)
})
