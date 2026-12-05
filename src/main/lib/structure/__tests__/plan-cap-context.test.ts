import { describe, expect, it } from "vitest"
import { STRUCTURE_LIMITS, type CodeSnapshot } from "../../../../shared/structure"
import { applyPlanOps, approvePlan, loadPlan, saveSnapshot, setStructureEnabled, StructureLimitError } from "../kv-store"
import { planContextCounts, renderPlanContext } from "../orchestrator-context"
import { buildStructureView } from "../view"
import { memoryKv } from "./memory-kv"

const NOW = 1_800_000_000_000
const tables = (from: number, count: number) => Array.from({ length: count }, (_, i) => ({ kind: "table" as const, name: `t${from + i}`, summary: "s".repeat(120) }))

describe("the plan card cap", () => {
  it("holds a plan of 2000 cards, written in the tool's batches of 200, and refuses the 2001st", () => {
    const kv = memoryKv()
    expect(STRUCTURE_LIMITS.nodes).toBe(2000)
    for (let from = 0; from < 2000; from += 200) applyPlanOps("big", { mode: "propose", nodes: tables(from, 200) }, kv, NOW)
    expect(loadPlan("big", kv)!.nodes).toHaveLength(2000)
    expect(() => applyPlanOps("big", { mode: "update", nodes: tables(2000, 1) }, kv, NOW)).toThrow(StructureLimitError)
    expect(loadPlan("big", kv)!.nodes).toHaveLength(2000)
  })

  it("a full plan of cards at their longest still fits the stored plan's byte cap", () => {
    const kv = memoryKv()
    const longest = (from: number, count: number) => Array.from({ length: count }, (_, i) => ({
      kind: "endpoint" as const, method: "GET" as const, path: `/${from + i}-${"p".repeat(280)}`, name: `GET ${from + i} ${"n".repeat(120)}`, summary: "s".repeat(STRUCTURE_LIMITS.summary),
    }))
    for (let from = 0; from < 2000; from += 200) applyPlanOps("fat", { mode: "propose", nodes: longest(from, 200) }, kv, NOW)
    const bytes = Buffer.byteLength(JSON.stringify(loadPlan("fat", kv)), "utf8")
    expect(loadPlan("fat", kv)!.nodes).toHaveLength(2000)
    expect(bytes).toBeLessThanOrEqual(STRUCTURE_LIMITS.planBytes)
  })
})

describe("the plan in the main agent's context", () => {
  const P = "ctx"
  const view = (kv: ReturnType<typeof memoryKv>) => buildStructureView(P, NOW, { sqlite: kv, isChatActive: () => false })
  const snap = (): CodeSnapshot => ({
    v: 1, source: "main", root: "/p", extractedAt: NOW, durationMs: 1, filesScanned: 1, stacks: ["hono"], truncated: false, warnings: [],
    items: [{ key: "endpoint:GET /built", kind: "endpoint", name: "GET /built", method: "GET", path: "/built", evidence: [{ file: "a.ts", line: 1 }], confidence: "exact", origin: "extractor" }],
  })

  it("nothing for a project without a plan", () => {
    const kv = memoryKv()
    setStructureEnabled(P, true, kv)
    expect(planContextCounts(view(kv))).toBeNull()
  })

  it("an unapproved plan is said to be drafts, not targets", () => {
    const kv = memoryKv()
    setStructureEnabled(P, true, kv)
    applyPlanOps(P, { mode: "propose", nodes: [{ kind: "table", name: "orders" }] }, kv, NOW)
    const text = renderPlanContext(planContextCounts(view(kv))!)
    expect(text).toContain("NOT approved")
    expect(text).toContain("1 cards are drafts")
  })

  it("an approved plan names its revision and counts targets, what is still missing and later drafts", () => {
    const kv = memoryKv()
    setStructureEnabled(P, true, kv)
    saveSnapshot(P, snap(), kv)
    applyPlanOps(P, { mode: "propose", nodes: [{ kind: "endpoint", name: "GET /built", method: "GET", path: "/built" }, { kind: "endpoint", name: "GET /todo", method: "GET", path: "/todo" }, { kind: "table", name: "orders" }] }, kv, NOW)
    approvePlan(P, kv, NOW)
    applyPlanOps(P, { mode: "update", nodes: [{ kind: "table", name: "late" }] }, kv, NOW)
    const counts = planContextCounts(view(kv))!
    expect(counts).toMatchObject({ approvedRev: 1, approved: { total: 3, endpoints: 2, tables: 1, other: 0 }, proposed: 1, missing: 2 })
    const text = renderPlanContext(counts)
    expect(text).toContain("Approved plan revision: r1")
    expect(text).toContain("Targets (approved cards): 3 (2 endpoints, 1 tables, 0 other); 2 of them have no code yet")
    expect(text).toContain("1 more cards were added or changed after the approval")
  })
})
