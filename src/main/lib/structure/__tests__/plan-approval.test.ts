import { beforeEach, describe, expect, it } from "vitest"
import type { CodeSnapshot } from "../../../../shared/structure"
import { approvePlan, applyPlanOps, loadPlan, saveSnapshot, setStructureEnabled, unapprovePlan } from "../kv-store"
import { runStructureTool, type StructureToolDeps } from "../tool-run"
import { buildStructureView } from "../view"
import { memoryKv, type MemoryKv } from "./memory-kv"

const P = "pa"
const NOW = 1_800_000_000_000
let kv: MemoryKv
const deps = (over: Partial<StructureToolDeps> = {}): StructureToolDeps => ({ sqlite: kv, enabled: true, now: () => NOW, isChatActive: () => true, resolveRoot: () => ({ projectId: P, root: "/nowhere", projectPath: "/nowhere" }), ...over })
const view = () => buildStructureView(P, NOW, { sqlite: kv, isChatActive: () => false })
const snap = (): CodeSnapshot => ({
  v: 1, source: "main", root: "/p", extractedAt: NOW, durationMs: 1, filesScanned: 1, stacks: ["hono"], truncated: false, warnings: [],
  items: [{ key: "endpoint:GET /built", kind: "endpoint", name: "GET /built", method: "GET", path: "/built", evidence: [{ file: "a.ts", line: 1 }], confidence: "exact", origin: "extractor" }],
})

beforeEach(() => {
  kv = memoryKv()
  setStructureEnabled(P, true, kv)
  saveSnapshot(P, snap(), kv)
  applyPlanOps(P, { mode: "propose", nodes: [{ kind: "endpoint", name: "GET /built", method: "GET", path: "/built" }, { kind: "endpoint", name: "GET /todo", method: "GET", path: "/todo" }, { kind: "table", name: "orders" }] }, kv, NOW)
})

describe("approving and unapproving the plan", () => {
  it("approval marks every card «утверждено» and counts nothing as waiting; unapprove puts it all back", () => {
    expect(view().plan).toMatchObject({ exists: true, approvedRev: null, pendingCount: 3 })
    expect(view().items.filter((i) => i.kind !== "link").every((i) => i.planState === "proposed")).toBe(true)
    approvePlan(P, kv, NOW)
    expect(view().plan).toMatchObject({ approvedRev: 1, pendingCount: 0 })
    expect(view().items.filter((i) => i.kind !== "link").every((i) => i.planState === "approved")).toBe(true)
    expect(unapprovePlan(P, kv)).toEqual({ wasApproved: true })
    expect(view().plan).toMatchObject({ approvedRev: null, approvedAt: null, pendingCount: 3 })
    expect(view().items.filter((i) => i.kind !== "link").every((i) => i.planState === "proposed")).toBe(true)
  })

  it("unapproving touches nothing but the approval, and is harmless when nothing was approved or there is no plan", () => {
    const before = loadPlan(P, kv)!
    expect(unapprovePlan(P, kv)).toEqual({ wasApproved: false })
    expect(loadPlan(P, kv)).toEqual(before)
    approvePlan(P, kv, NOW)
    unapprovePlan(P, kv)
    expect(loadPlan(P, kv)).toEqual({ ...before, approvedRev: null, approvedAt: null })
    expect(unapprovePlan("no-plan", kv)).toBeNull()
  })

  it("a card added after the approval waits for the next one; the approved ones stay approved", () => {
    approvePlan(P, kv, NOW)
    applyPlanOps(P, { mode: "update", nodes: [{ kind: "table", name: "late" }] }, kv, NOW)
    const states = Object.fromEntries(view().items.filter((i) => i.kind !== "link").map((i) => [i.key, i.planState]))
    expect(states["table:late"]).toBe("proposed")
    expect(states["table:orders"]).toBe("approved")
    expect(view().plan.pendingCount).toBe(1)
  })
})

describe("agents see the approval", () => {
  type Row = { key: string; planState?: string }
  it("get carries plan.approved with its revision and a planState on every planned card", async () => {
    let r = await runStructureTool({ action: "get" }, { chatId: "c" }, "task", deps())
    expect(r.plan).toMatchObject({ exists: true, approvedRev: null, approved: false })
    expect((r.items as Row[]).map((i) => i.planState)).toEqual(["proposed", "proposed", "proposed"])
    approvePlan(P, kv, NOW)
    r = await runStructureTool({ action: "get" }, { chatId: "c" }, "orchestrator", deps())
    expect(r.plan).toMatchObject({ approvedRev: 1, approved: true })
    expect((r.items as Row[]).map((i) => i.planState)).toEqual(["approved", "approved", "approved"])
  })

  it("cards that are not planned carry no planState", async () => {
    saveSnapshot(P, { ...snap(), items: [...snap().items, { ...snap().items[0]!, key: "endpoint:GET /extra", name: "GET /extra", path: "/extra" }] }, kv)
    const r = await runStructureTool({ action: "get", filter: { search: "extra" } }, { chatId: "c" }, "task", deps())
    expect((r.items as Row[])[0]).not.toHaveProperty("planState")
  })

  it("the approval cannot be given or taken back by an agent", async () => {
    for (const action of ["approve", "unapprove"]) expect((await runStructureTool({ action }, { chatId: "c" }, "orchestrator", deps())).ok).toBe(false)
    expect(loadPlan(P, kv)!.approvedRev).toBeNull()
  })
})
