import { describe, expect, it } from "vitest"
import { clipWords, countSteps, flattenFlow, layoutFlow, type Tr } from "./flow-layout"

const t: Tr = (key, p) => (p ? `${key}${JSON.stringify(p)}` : key)
const ev = [{ file: "a.ts", line: 1 }]
const base = (id: string) => ({ id, label: id, evidence: ev, confidence: "exact" as const })

const guard: any = { ...base("g1"), kind: "branch", cond: "unavailable.length", then: [], exit: { status: 409, errorKind: "custom", code: "product_unavailable", message: "товар недоступен" } }
const steps: any[] = [
  { ...base("m1"), kind: "middleware", name: "authenticate", role: "other" },
  { ...base("i1"), kind: "input", place: "body" },
  {
    ...base("c1"), kind: "call", fn: "submitOrder", file: "s.ts", line: 3,
    steps: [
      { ...base("t1"), kind: "tx", steps: [
        { ...base("d1"), kind: "db", op: "select", tables: ["table:products"] },
        guard,
        { ...base("d2"), kind: "db", op: "insert", tables: ["table:orders"] },
      ] },
      { ...base("c2"), kind: "call", fn: "chargeCard", file: "p.ts", line: 9, steps: [{ ...base("x1"), kind: "external", service: "service:api-pay", client: "fetch", hostKnown: true }] },
    ],
  },
  { ...base("r1"), kind: "respond", statuses: [201, 200] },
]

describe("layoutFlow", () => {
  const l = layoutFlow(steps, t)
  it("keeps every node in one column (same centre x)", () => {
    const centres = new Set(l.nodes.map((n) => n.x + n.w / 2))
    expect(centres.size).toBe(1)
  })
  it("never overlaps nodes vertically and is deterministic", () => {
    const sorted = [...l.nodes].sort((a, b) => a.y - b.y)
    for (let i = 1; i < sorted.length; i++) expect(sorted[i]!.y).toBeGreaterThanOrEqual(sorted[i - 1]!.y + sorted[i - 1]!.h)
    expect(JSON.stringify(layoutFlow(steps, t))).toBe(JSON.stringify(l))
  })
  it("draws a guard as a diamond with a side pill to its right", () => {
    const d = l.nodes.find((n) => n.stepId === "g1")!
    expect(d.shape).toBe("diamond")
    const pill = l.pills.find((p) => p.ownerId === d.id)!
    expect(pill.text).toBe("409 · товар недоступен")
    expect(pill.x).toBeGreaterThan(d.x + d.w)
    expect(pill.y + pill.h / 2).toBeCloseTo(d.y + d.h / 2)
    // the pill never gets a node of its own in the column
    expect(l.nodes.filter((n) => n.x + n.w / 2 !== d.x + d.w / 2)).toHaveLength(0)
  })
  it("wraps the transaction in a bracket and hides calls deeper than the first level", () => {
    expect(l.brackets.some((b) => b.kind === "tx")).toBe(true)
    expect(l.nodes.find((n) => n.stepId === "x1")).toBeUndefined()
    const c2 = l.nodes.find((n) => n.stepId === "c2")!
    expect(c2.collapsible).toEqual({ expanded: false, children: 1 })
    const open = layoutFlow(steps, t, { expanded: new Set(["c2"]) })
    expect(open.nodes.find((n) => n.stepId === "x1")).toBeDefined()
  })
  it("keeps labels within five words", () => {
    for (const n of l.nodes) expect(n.label.replace("…", "").trim().split(/\s+/).length).toBeLessThanOrEqual(5)
  })
  it("marks agent notes as AI and inexact steps", () => {
    const withNote: any[] = [{ ...base("a"), kind: "db", op: "select", tables: ["table:x"], note: { text: "Проверяем, что товар в наличии на складе сейчас", source: "ai" } }, { ...base("b"), kind: "call", fn: "f", file: "f", line: 1, steps: [], confidence: "inexact" }]
    const r = layoutFlow(withNote, t)
    expect(r.nodes[0]!.ai).toBe(true)
    expect(r.nodes[0]!.label).toBe("Проверяем, что товар в наличии…")
    expect(r.nodes[1]!.inexact).toBe(true)
  })
  it("renders a non-terminating branch as then/else brackets", () => {
    const b: any = { ...base("b1"), kind: "branch", cond: "x", then: [{ ...base("a1"), kind: "db", op: "update", tables: ["table:o"] }], else: [{ ...base("a2"), kind: "db", op: "select", tables: ["table:o"] }] }
    const r = layoutFlow([b], t)
    expect(r.brackets.map((x) => x.kind)).toEqual(["then", "else"])
    expect(r.pills).toHaveLength(0)
  })
  it("handles an empty flow", () => {
    const r = layoutFlow([], t)
    expect(r.nodes).toHaveLength(0)
    expect(r.height).toBeGreaterThan(0)
  })
})

describe("flattenFlow", () => {
  const rows = flattenFlow(steps, t)
  it("numbers plain steps, flattening calls and transactions", () => {
    expect(rows.map((r) => r.n)).toEqual(rows.map((_, i) => i + 1))
    expect(rows.some((r) => r.id === "t1" || r.id === "c1")).toBe(false)
    expect(rows.find((r) => r.id === "d1")).toBeDefined()
    expect(rows.find((r) => r.id === "x1")).toBeDefined()
  })
  it("puts the exit of a guard on its own row", () => {
    expect(rows.find((r) => r.id === "g1")!.exit).toBe("409 · товар недоступен")
  })
})

it("clipWords and countSteps", () => {
  expect(clipWords("раз два три четыре пять шесть")).toBe("раз два три четыре пять…")
  expect(countSteps(steps)).toBe(10)
})
