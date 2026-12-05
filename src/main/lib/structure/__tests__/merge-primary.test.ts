import { describe, expect, it } from "vitest"
import { keyOfNode, type CodeItem, type CodeSnapshot, type StoredPlanNode, type StructurePlan, type Unit } from "../../../../shared/structure"
import { matchPlanToCode, mergeStructure, primaryUnitOf } from "../merge"

const NOW = 1_800_000_000_000
const unit = (key: string, dir: string, source: Unit["source"] = "manifest"): Unit => ({ key, name: key, dir, runtime: "python", stacks: ["flask"], recognised: true, source })
const planNode = (kind: "endpoint" | "table", name: string, extra: Partial<StoredPlanNode> = {}): StoredPlanNode => ({
  key: keyOfNode({ kind, name, method: kind === "endpoint" ? "GET" : undefined, path: kind === "endpoint" ? name : undefined, unit: extra.unit }),
  kind, name, method: kind === "endpoint" ? "GET" : undefined, path: kind === "endpoint" ? name : undefined, summary: "", rev: 1, createdAt: 1, updatedAt: 1, ...extra,
})
const code = (kind: "endpoint" | "table", name: string, unitKey: string): CodeItem => ({
  key: keyOfNode({ kind, name, method: kind === "endpoint" ? "GET" : undefined, path: kind === "endpoint" ? name : undefined, unit: unitKey }),
  kind, name, ...(kind === "endpoint" ? { method: "GET" as const, path: name } : {}), unit: unitKey, evidence: [{ file: `${unitKey}/a.py`, line: 1 }], confidence: "exact", origin: "extractor",
})

describe("matching a plan card that names no unit", () => {
  const items = [code("endpoint", "/api/x", "code"), code("endpoint", "/api/x", "copy"), code("table", "orders", "code"), code("table", "orders", "copy"), code("endpoint", "/api/only-copy", "copy")]
  const plan = [planNode("endpoint", "/api/x"), planNode("table", "orders"), planNode("endpoint", "/api/only-copy")]

  it("is left unbound when several units hold the same thing and nothing says which one is meant", () => {
    const m = matchPlanToCode(plan, items)
    expect(m.get(plan[0]!.key)).toBeUndefined()
    expect(m.get(plan[1]!.key)).toBeUndefined()
    // the one that exists in a single unit still binds
    expect(m.get(plan[2]!.key)).toBe("endpoint:copy/GET /api/only-copy")
  })

  it("prefers the primary unit: endpoints by exact name and tables alike", () => {
    const m = matchPlanToCode(plan, items, { primaryUnit: "code" })
    expect(m.get(plan[0]!.key)).toBe("endpoint:code/GET /api/x")
    expect(m.get(plan[1]!.key)).toBe("table:code/orders")
    expect(m.get(plan[2]!.key)).toBe("endpoint:copy/GET /api/only-copy")
  })

  it("a card that names its unit never crosses to another one", () => {
    const named = planNode("endpoint", "/api/x", { unit: "copy" })
    const m = matchPlanToCode([named], items, { primaryUnit: "code" })
    expect(m.get(named.key)).toBe("endpoint:copy/GET /api/x")
  })

  it("the suffix match prefers the primary unit too", () => {
    const suffixed = [code("endpoint", "/v1/api/x", "code"), code("endpoint", "/v1/api/x", "copy")]
    const card = planNode("endpoint", "/api/x")
    expect(matchPlanToCode([card], suffixed).size).toBe(0)
    expect(matchPlanToCode([card], suffixed, { primaryUnit: "copy" }).get(card.key)).toBe("endpoint:copy/GET /v1/api/x")
  })
})

describe("the primary unit", () => {
  it("is the root unit, else the one with the most items, else the first by folder; none for a single unit", () => {
    const units = [unit("b", "b"), unit("a", "a")]
    expect(primaryUnitOf([unit("only", "x")], [])).toBeNull()
    expect(primaryUnitOf(undefined, [])).toBeNull()
    expect(primaryUnitOf([unit("r", "", "root"), ...units], [])).toBe("r")
    expect(primaryUnitOf(units, [code("endpoint", "/1", "b"), code("endpoint", "/2", "b"), code("endpoint", "/3", "a")])).toBe("b")
    expect(primaryUnitOf(units, [])).toBe("a")
  })
})

describe("a plan drafted before the project was split into units still counts as built", () => {
  it("binds the unit-less plan to the primary unit, so the real figure of missing items is what is missing", () => {
    const main: CodeSnapshot = {
      v: 1, source: "main", root: "/p", extractedAt: NOW, durationMs: 1, filesScanned: 4, stacks: ["flask"], truncated: false, warnings: [],
      items: [code("endpoint", "/api/x", "code"), code("endpoint", "/api/x", "copy"), code("table", "orders", "code")], units: [unit("code", "code"), unit("copy", "copy")],
    }
    const plan: StructurePlan = {
      v: 1, rev: 1, approvedRev: null, approvedAt: null, links: [], updatedAt: NOW,
      nodes: [planNode("endpoint", "/api/x"), planNode("table", "orders"), planNode("endpoint", "/api/missing")],
    }
    const view = mergeStructure({ plan, main, overlays: [], reported: null, claims: null, now: NOW })
    const of = (key: string) => view.items.find((i) => i.key === key)!
    expect(of("endpoint:code/GET /api/x").status).toBe("live")
    expect(of("table:code/orders").status).toBe("live")
    expect(of("endpoint:GET /api/missing").status).toBe("draft")
    // the same thing in the second unit is code the plan does not mention
    expect(of("endpoint:copy/GET /api/x").status).toBe("found")
    expect(view.items.filter((i) => i.kind !== "link" && i.status === "draft")).toHaveLength(1)
  })
})
