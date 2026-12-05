import { beforeEach, describe, expect, it } from "vitest"
import type { CodeItem, CodeSnapshot } from "../../../../shared/structure"
import * as store from "../kv-store"
import { buildMapFor, buildProcessesFor, buildStructureView } from "../view"
import { clearViewCache, MAX_ENTRIES, viewCacheSize, viewCacheStats } from "../view-cache"
import { memoryKv, type MemoryKv } from "./memory-kv"

const P = "big"
const deps = (kv: MemoryKv) => ({ sqlite: kv, isChatActive: () => false })
let kv: MemoryKv

const endpoint = (i: number): CodeItem => ({
  key: `endpoint:GET /api/r${i % 40}/item${i}/{id}`, kind: "endpoint", name: `GET /api/r${i % 40}/item${i}/{id}`, method: "GET", path: `/api/r${i % 40}/item${i}/{id}`,
  summary: "x".repeat(200), evidence: [{ file: `src/routes/r${i % 40}.ts`, line: i + 1 }], confidence: "exact", origin: "extractor",
  details: { outputs: [{ status: 200, fields: Array.from({ length: 12 }, (_, f) => ({ name: `field_${f}`, type: "text" })) }] },
})
const table = (i: number): CodeItem => ({
  key: `table:t${i}`, kind: "table", name: `t${i}`, evidence: [{ file: "src/db/schema.ts", line: i + 1 }], confidence: "exact", origin: "extractor",
  details: { columns: Array.from({ length: 15 }, (_, c) => ({ name: `col_${c}`, type: "varchar" })) },
})
const snapshot = (): CodeSnapshot => ({
  v: 1, source: "main", root: "/p", extractedAt: Date.now(), durationMs: 1, filesScanned: 500, stacks: ["hono", "drizzle"], truncated: false, warnings: [],
  items: [...Array.from({ length: 448 }, (_, i) => endpoint(i)), ...Array.from({ length: 79 }, (_, i) => table(i))],
})

beforeEach(() => {
  kv = memoryKv()
  clearViewCache()
  store.setStructureEnabled(P, true, kv)
  store.saveSnapshot(P, snapshot(), kv)
})

const gc = (globalThis as { gc?: () => void }).gc
const heap = () => { gc?.(); return process.memoryUsage().heapUsed / 1048576 }

describe("structure view memo (450 endpoints / 80 tables)", () => {
  it("serves repeated polls from the cache and does not grow the heap", () => {
    const d = deps(kv)
    const t0 = performance.now()
    const first = buildStructureView(P, undefined, d)
    buildProcessesFor(P, true, undefined, d)
    buildMapFor(P, d)
    const cold = performance.now() - t0
    expect(first.items.length).toBeGreaterThan(500)
    // uncached reference: the old behaviour, a pinned clock bypasses the memo
    const u0 = performance.now()
    for (let i = 0; i < 10; i++) { buildStructureView(P, Date.now(), d); buildProcessesFor(P, true, Date.now(), d); buildMapFor(P, d, Date.now()) }
    const uncachedPer = (performance.now() - u0) / 10
    const base = heap()
    const w0 = performance.now()
    for (let i = 0; i < 200; i++) {
      expect(buildStructureView(P, undefined, d)).toBe(first)
      buildProcessesFor(P, true, undefined, d)
      buildMapFor(P, d)
    }
    const warmPer = (performance.now() - w0) / 200
    const grown = heap() - base
    console.log(`[bench] cold ${cold.toFixed(0)}ms, uncached get+processes+map ${uncachedPer.toFixed(0)}ms/round, cached ${warmPer.toFixed(2)}ms/round, heap delta ${gc ? grown.toFixed(1) + "MB" : "n/a (no --expose-gc)"}, hits ${viewCacheStats.hits}`)
    expect(viewCacheStats.misses).toBe(3)
    expect(viewCacheStats.hits).toBeGreaterThanOrEqual(600)
    expect(warmPer).toBeLessThan(uncachedPer / 5)
    if (gc) expect(grown).toBeLessThan(25)
  })

  it("recomputes when a stored layer changes", () => {
    const d = deps(kv)
    const a = buildStructureView(P, undefined, d)
    expect(buildStructureView(P, undefined, d)).toBe(a)
    store.saveSnapshot(P, { ...snapshot(), extractedAt: Date.now() + 1, items: snapshot().items.slice(0, 100) }, kv)
    const b = buildStructureView(P, undefined, d)
    expect(b).not.toBe(a)
    expect(b.items.length).toBeLessThan(a.items.length)
    store.setStructureEnabled(P, false, kv)
    expect(buildStructureView(P, undefined, d).enabled).toBe(false)
  })

  it("stays bounded", () => {
    for (let i = 0; i < MAX_ENTRIES * 3; i++) {
      store.setStructureEnabled(`p${i}`, true, kv)
      buildStructureView(`p${i}`, undefined, deps(kv))
    }
    expect(viewCacheSize()).toBeLessThanOrEqual(MAX_ENTRIES)
  })
})
