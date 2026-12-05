import { describe, expect, it } from "vitest"
import { loadFixtures, loadUnknown } from "./__tests__/fixtures"
import { sampleFrames } from "./__tests__/sample-frames"
import { CANVAS_LIMITS, parseBoard, parseIndex, parseVariables, serializeBoard, serializeIndex, serializeVariables } from "./format"
import { migrateV1Frame } from "./migrate-v1"

describe("board file v2: parse and write are byte-idempotent", () => {
  const fx = loadFixtures()
  it.each(fx.doc.boards.map((b) => [b.header.id, b] as const))("board %s: write, parse, write gives the same bytes", (_id, board) => {
    const t1 = serializeBoard(board)
    const p = parseBoard(t1)
    expect(p.errors).toEqual([])
    expect(p.warnings).toEqual([])
    const t2 = serializeBoard(p.board!)
    expect(t2).toBe(t1)
    expect(serializeBoard(parseBoard(t2).board!)).toBe(t1)
  })

  it("writes the keys in the fixed order, no defaults, one node per line, header first", () => {
    const text = serializeBoard(fx.board("2:1"))
    const lines = text.trimEnd().split("\n")
    expect(JSON.parse(lines[0]!)).toMatchObject({ v: 2, kind: "board", id: "2:1", page: "0:1", x: 500, dev: "m390" })
    expect(lines.length).toBe(fx.board("2:1").nodes.length + 1)
    const root = lines[1]!
    expect(root.startsWith('{"id":"2:1","type":"FRAME","name":"F2 Auto-layout","x":0,"y":0,"w":390,"h":844')).toBe(true)
    expect(root).not.toContain('"visible"')
    expect(root).not.toContain('"layoutWrap"')
    expect(root).toContain('"layoutMode":"VERTICAL"')
  })

  it("F6: unknown fields and an unknown type come back verbatim, a bad value is kept in ext", () => {
    const { doc, report } = loadUnknown()
    const text = serializeBoard(doc.boards[0]!)
    const back = parseBoard(text).board!
    const future = back.nodes.find((n) => n.id === "6:2")!
    expect(future.ext).toMatchObject({ futureField: { a: [1, 2, 3], b: "x", nested: { z: 1, a: 2 } }, exportSettings: [{ suffix: "", format: "PNG", constraint: { type: "SCALE", value: 1 } }], pluginData: { k: "v" }, cornerRadius: "not a number" })
    expect(future.cornerRadius).toBeUndefined()
    expect(back.nodes.find((n) => n.id === "6:3")).toMatchObject({ type: "UNSUPPORTED", ext: { _type: "WIDGET", widgetSyncedState: { n: 1 } } })
    expect(serializeBoard(back)).toBe(text)
    expect(report.issues.some((i) => i.node === "6:2" && i.field === "cornerRadius")).toBe(true)
  })

  it("index, variables and the small files round-trip", () => {
    const idx = serializeIndex(fx.doc.index)
    expect(serializeIndex(parseIndex(idx))).toBe(idx)
    expect(parseIndex(idx).pages.map((p) => p.dir)).toEqual(["ekrany", "komponenty"])
    expect(parseIndex("not json").pages).toEqual([])
    expect(parseIndex(JSON.stringify({ pages: [{ id: "x", name: "x", dir: "../etc" }] })).pages).toEqual([])
    const v = serializeVariables(fx.doc.variables)
    expect(serializeVariables(parseVariables(v))).toBe(v)
  })

  it("limits: a board over the size or the node count is refused with a line", () => {
    const many = [JSON.stringify({ v: 2, kind: "board", id: "r", name: "r", page: "p", x: 0, y: 0 }), JSON.stringify({ id: "r", type: "FRAME", name: "r", w: 1, h: 1 })]
    for (let i = 0; i < CANVAS_LIMITS.nodes + 5; i++) many.push(JSON.stringify({ id: `n${i}`, type: "RECTANGLE", name: "n", p: "r" }))
    const r = parseBoard(many.join("\n"))
    expect(r.ok).toBe(false)
    expect(r.errors[0]!.message).toMatch(/more than 5000 nodes/)
    expect(r.board!.nodes.length).toBeLessThanOrEqual(CANVAS_LIMITS.nodes)
    expect(parseBoard("x".repeat(CANVAS_LIMITS.fileBytes + 1)).ok).toBe(false)
  })
})

describe("v1 frames are read and become v2 boards", () => {
  it.each(sampleFrames().map((f) => [f.meta.screen + "." + f.meta.dev, f] as const))("%s", (_name, frame) => {
    const board = migrateV1Frame(frame)
    const t = serializeBoard(board)
    const back = parseBoard(t)
    expect(back.errors).toEqual([])
    expect(back.warnings).toEqual([])
    expect(serializeBoard(back.board!)).toBe(t)
    expect(board.nodes[0]).toMatchObject({ type: "FRAME", w: frame.meta.w, h: frame.meta.h })
    expect(board.header).toMatchObject({ screen: frame.meta.screen, dev: frame.meta.dev, x: frame.meta.x, y: frame.meta.y })
    const withGo = frame.elements.filter((e) => e.go)
    for (const e of withGo) {
      const n = board.nodes.find((x) => x.id === e.id)!
      expect(n.gora?.go).toBe(e.go)
      expect(n.interactions?.[0]).toMatchObject({ trigger: { type: "ON_CLICK" }, actions: [{ type: "NODE", navigation: "NAVIGATE" }] })
    }
    expect(withGo.length).toBeGreaterThan(0)
    for (const e of frame.elements.filter((x) => x.bind)) expect(board.nodes.find((x) => x.id === e.id)!.gora?.bind).toBe(e.bind)
  })
})
