import { describe, expect, it } from "vitest"
import { isErrorExit, layoutSequence } from "./sequence-layout"

const actors = [
  { id: "client", kind: "client", label: "Клиент" },
  { id: "api", kind: "api", label: "API" },
  { id: "db", kind: "db", label: "БД" },
  { id: "pay", kind: "external", label: "Платежи" },
]
const msg = (id: string, from: string, to: string, over: any = {}): any => ({ t: "msg", id, from, to, kind: "call", label: id, confidence: "exact", status: "ok", ...over })
const items: any[] = [
  msg("m1", "client", "api", { kind: "request", label: "POST /orders" }),
  msg("m2", "api", "api", { kind: "middleware", label: "проверка" }),
  { t: "frag", id: "f1", kind: "alt", cond: "товара нет", items: [msg("e1", "api", "client", { kind: "return", label: "409 товар недоступен", dashed: true })] },
  { t: "frag", id: "f2", kind: "tx", cond: "транзакция", items: [
    msg("m3", "api", "db", { kind: "db", note: "Проверяем наличие" }),
    msg("m4", "db", "api", { kind: "return", label: "строки", dashed: true }),
    { t: "frag", id: "f3", kind: "loop", cond: "для каждой позиции", items: [msg("m5", "api", "db", { label: "запись" })] },
  ] },
  msg("m6", "api", "pay", { label: "списание" }),
  msg("m7", "api", "client", { kind: "respond", label: "201", dashed: true }),
]

describe("layoutSequence", () => {
  const l = layoutSequence(actors, items, 900)
  it("places lanes left to right with equal spacing", () => {
    const xs = l.lanes.map((x) => x.x)
    expect([...xs].sort((a, b) => a - b)).toEqual(xs)
    expect(xs[1]! - xs[0]!).toBe(xs[2]! - xs[1]!)
  })
  it("orders rows top to bottom without overlap", () => {
    for (let i = 1; i < l.rows.length; i++) expect(l.rows[i]!.y).toBeGreaterThanOrEqual(l.rows[i - 1]!.y + l.rows[i - 1]!.h - 1)
  })
  it("draws an error return inside an alt as a side exit, not an arrow", () => {
    const e = l.rows.find((r) => r.id === "e1")!
    expect(e.type).toBe("exit")
    const api = l.lanes[1]!
    expect(e.type === "exit" && e.x).toBe(api.x)
  })
  it("does not turn a normal 2xx reply into an exit", () => {
    expect(l.rows.find((r) => r.id === "m7")!.type).toBe("msg")
  })
  it("nests fragments: the loop box sits inside the transaction box", () => {
    const tx = l.frags.find((f) => f.id === "f2")!
    const loop = l.frags.find((f) => f.id === "f3")!
    expect(loop.x).toBeGreaterThanOrEqual(tx.x)
    expect(loop.x + loop.w).toBeLessThanOrEqual(tx.x + tx.w)
    expect(loop.y).toBeGreaterThan(tx.y)
    expect(loop.y + loop.h).toBeLessThanOrEqual(tx.y + tx.h)
    expect(loop.depth).toBe(1)
  })
  it("makes the alt box cover its exit pill", () => {
    const alt = l.frags.find((f) => f.id === "f1")!
    const e = l.rows.find((r) => r.id === "e1")!
    if (e.type === "exit") expect(alt.x + alt.w).toBeGreaterThanOrEqual(e.x + e.w)
  })
  it("makes self messages a loop and keeps notes on the arrow", () => {
    const self = l.rows.find((r) => r.id === "m2")!
    expect(self.type === "msg" && self.self).toBe(true)
    const note = l.rows.find((r) => r.id === "m3")!
    expect(note.type === "msg" && note.note).toBe("Проверяем наличие")
    expect(note.h).toBeGreaterThan((l.rows.find((r) => r.id === "m5") as any).h)
  })
  it("dashes returns and replies", () => {
    expect((l.rows.find((r) => r.id === "m4") as any).dashed).toBe(true)
    expect((l.rows.find((r) => r.id === "m1") as any).dashed).toBe(false)
  })
  it("is deterministic and skips messages to unknown actors", () => {
    expect(JSON.stringify(layoutSequence(actors, items, 900))).toBe(JSON.stringify(l))
    const r = layoutSequence(actors, [msg("z", "api", "nobody")], 900)
    expect(r.rows).toHaveLength(0)
  })
  it("never makes lanes narrower than the minimum", () => {
    const narrow = layoutSequence(actors, items, 200)
    expect(narrow.lanes[1]!.x - narrow.lanes[0]!.x).toBeGreaterThanOrEqual(150)
    expect(narrow.width).toBeGreaterThan(200)
  })
})

it("isErrorExit", () => {
  expect(isErrorExit(msg("a", "api", "client", { kind: "throw", label: "x" }), false)).toBe(true)
  expect(isErrorExit(msg("a", "api", "client", { kind: "return", label: "404" }), false)).toBe(false)
  expect(isErrorExit(msg("a", "api", "client", { kind: "return", label: "404 нет" }), true)).toBe(true)
})
