import { beforeEach, describe, expect, it } from "vitest"
import { LOGIC_LIMITS, type Flow, type LogicSnapshot } from "../../../../shared/structure"
import * as store from "../kv-store"
import { memoryKv, type MemoryKv } from "./memory-kv"

const P = "projS"
const NOW = 1_800_000_000_000
let kv: MemoryKv
beforeEach(() => { kv = memoryKv() })

const ev = [{ file: "a.ts", line: 1 }]
const flow = (key: string, steps = 1): Flow => ({
  key, entry: { kind: "endpoint", endpoint: key }, truncated: false, inexact: false, outcomes: [],
  steps: Array.from({ length: steps }, (_, i) => ({ id: `${key}-${i}`, kind: "db" as const, label: `SELECT t${i}`, evidence: ev, confidence: "exact" as const, op: "select" as const, tables: [`table:t${i}`] })),
})
const logic = (flows: Flow[], source = "main"): LogicSnapshot => ({ v: 1, source, extractedAt: NOW, flows, apps: [], clientCalls: [], modules: [], edges: [], truncated: false, warnings: [] })

describe("logic snapshot", () => {
  it("round-trips through the kv and is null when absent or invalid", () => {
    expect(store.loadLogic(P, "main", kv)).toBeNull()
    store.saveLogic(P, logic([flow("endpoint:GET /a")]), kv)
    expect(store.loadLogic(P, "main", kv)?.flows[0]?.key).toBe("endpoint:GET /a")
    store.saveLogic(P, logic([flow("endpoint:GET /b")]), kv)
    expect(store.loadLogic(P, "main", kv)?.flows[0]?.key).toBe("endpoint:GET /b")
    kv.data.set(store.structureKeys.logic(P, "main"), "{not json")
    expect(store.loadLogic(P, "main", kv)).toBeNull()
    kv.data.set(store.structureKeys.logic(P, "main"), JSON.stringify({ v: 2 }))
    expect(store.loadLogic(P, "main", kv)).toBeNull()
  })

  it("a snapshot over the byte cap is shortened (call steps below depth 2 first), then flows are dropped, with truncated set", () => {
    const filler = "x".repeat(120)
    const deepFlow = (i: number): Flow => {
      let steps: Flow["steps"] = [{ id: `leaf${i}`, kind: "db", label: filler, evidence: ev, confidence: "exact", op: "select", tables: ["table:t"] }]
      for (let d = 0; d < 4; d++) steps = [{ id: `c${i}-${d}`, kind: "call", label: filler, evidence: ev, confidence: "exact", fn: `f${d}`, file: "a.ts", line: 1, steps }]
      return { ...flow(`endpoint:GET /deep${i}`, 0), steps }
    }
    const many = Array.from({ length: 600 }, (_, i) => ({ ...deepFlow(i), steps: Array.from({ length: 12 }, () => deepFlow(i).steps[0]!).map((s, k) => ({ ...s, id: `${s.id}-${k}` })) }))
    const big = logic(many)
    expect(Buffer.byteLength(JSON.stringify(big))).toBeGreaterThan(LOGIC_LIMITS.flowsBytes)
    const fitted = store.fitLogic(big)
    expect(fitted.truncated).toBe(true)
    expect(Buffer.byteLength(JSON.stringify(fitted))).toBeLessThanOrEqual(LOGIC_LIMITS.flowsBytes)
    expect(fitted.warnings.some((w) => /too large/.test(w))).toBe(true)
    expect(fitted.flows.length).toBeGreaterThan(0)
    expect(store.fitLogic(logic([flow("endpoint:GET /small")])).truncated).toBe(false)
  })

  it("pruneOverlays also drops the logic key of a pruned overlay, and keeps main", () => {
    store.saveLogic(P, logic([flow("endpoint:GET /a")]), kv)
    store.saveLogic(P, logic([flow("endpoint:GET /w")], "wt:chat9"), kv)
    store.saveSnapshot(P, { v: 1, source: "wt:chat9", root: "/gone", extractedAt: NOW, durationMs: 1, filesScanned: 0, stacks: [], truncated: false, warnings: [], items: [] }, kv)
    expect(store.pruneOverlays(P, NOW, () => false, kv)).toBe(1)
    expect(store.loadLogic(P, "wt:chat9", kv)).toBeNull()
    expect(store.loadLogic(P, "main", kv)).not.toBeNull()
  })
})

describe("notes", () => {
  it("applyNotes adds, replaces and removes notes and extra steps; ids of extras are stable for the same content", () => {
    const k = "endpoint:GET /a"
    const first = store.applyNotes(P, { flowKey: k, notes: [{ stepId: "s1", text: " one " }], extra: [{ after: null, kind: "note", text: "extra", planned: true }] }, NOW, kv)
    expect(first).toEqual({ notes: 1, extra: 1, removed: 0 })
    const again = store.applyNotes(P, { flowKey: k, extra: [{ after: null, kind: "note", text: "extra", planned: true }] }, NOW + 1, kv)
    expect(again.extra).toBe(1)
    const state = store.loadNotes(P, kv)
    expect(state.flows[k]!.extra).toHaveLength(1)
    expect(state.flows[k]!.notes.s1).toEqual({ text: "one", at: NOW })
    const id = state.flows[k]!.extra[0]!.id
    expect(store.applyNotes(P, { flowKey: k, remove: [id, "s1"] }, NOW, kv).removed).toBe(2)
    expect(store.loadNotes(P, kv).flows).toEqual({})
  })

  it("limits throw StructureLimitError: 60 extras per flow, 200 in all", () => {
    const k = "endpoint:GET /a"
    const extra = (n: number, off = 0) => Array.from({ length: n }, (_, i) => ({ after: null, kind: "note" as const, text: `e${off + i}`, planned: true }))
    store.applyNotes(P, { flowKey: k, extra: extra(60) }, NOW, kv)
    expect(() => store.applyNotes(P, { flowKey: k, extra: extra(1, 100) }, NOW, kv)).toThrow(store.StructureLimitError)
    for (let f = 0; f < 2; f++) store.applyNotes(P, { flowKey: `endpoint:GET /f${f}`, extra: extra(60, f * 100 + 200) }, NOW, kv)
    expect(() => store.applyNotes(P, { flowKey: "endpoint:GET /g", extra: extra(30, 900) }, NOW, kv)).toThrow(store.StructureLimitError)
  })

  it("loadNotes is an empty state for a missing or invalid value", () => {
    expect(store.loadNotes(P, kv).flows).toEqual({})
    kv.data.set(store.structureKeys.notes(P), JSON.stringify({ nonsense: true }))
    expect(store.loadNotes(P, kv).flows).toEqual({})
  })
})

describe("processes", () => {
  it("owner edits promote an auto process into a stored owner process; hide and rename keep each other", () => {
    const seed = { name: "Orders", summary: "", endpoints: [{ ref: "endpoint:GET /o" }] }
    expect(store.ownerEditProcess(P, "auto-orders", { ownerName: "Mine" }, null, NOW, kv)).toBe(false)
    expect(store.ownerEditProcess(P, "auto-orders", { ownerName: "Mine" }, seed, NOW, kv)).toBe(true)
    expect(store.ownerEditProcess(P, "auto-orders", { hidden: true }, null, NOW + 1, kv)).toBe(true)
    expect(store.loadProcesses(P, kv).processes[0]).toMatchObject({ id: "auto-orders", source: "owner", ownerName: "Mine", hidden: true })
    expect(store.ownerEditProcess(P, "auto-orders", { hidden: false }, null, NOW + 2, kv)).toBe(true)
    expect(store.loadProcesses(P, kv).processes[0]!.hidden).toBeUndefined()
  })

  it("removeProcess: owner may delete anything stored, an agent not an owner process", () => {
    store.upsertProcess(P, { id: "a", name: "A", endpoints: [{ ref: "endpoint:GET /o" }] }, "ai", NOW, kv)
    store.ownerEditProcess(P, "o", { ownerName: "O" }, { name: "O", summary: "", endpoints: [] }, NOW, kv)
    expect(store.removeProcess(P, "o", "agent", NOW, kv)).toBe("owner")
    expect(store.removeProcess(P, "a", "agent", NOW, kv)).toBe("removed")
    expect(store.removeProcess(P, "o", "owner", NOW, kv)).toBe("removed")
    expect(store.removeProcess(P, "o", "owner", NOW, kv)).toBe("missing")
  })

  it("more than 60 processes throws StructureLimitError", () => {
    for (let i = 0; i < LOGIC_LIMITS.processes; i++) store.upsertProcess(P, { id: `p${i}`, name: `P${i}`, endpoints: [{ ref: "endpoint:GET /o" }] }, "ai", NOW, kv)
    expect(() => store.upsertProcess(P, { id: "extra", name: "E", endpoints: [{ ref: "endpoint:GET /o" }] }, "ai", NOW, kv)).toThrow(store.StructureLimitError)
  })
})
