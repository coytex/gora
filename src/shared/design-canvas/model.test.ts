import { describe, expect, it } from "vitest"
import { parseBoard } from "./format"
import { FIELD_ORDER, FIELD_SCHEMAS, normalizeColor, treeOf, type CanvasNode } from "./model"

const board = (...lines: unknown[]): string => lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n"
const head = { v: 2, kind: "board", id: "1:1", name: "B", page: "0:1", x: 0, y: 0 }
const root = { id: "1:1", type: "FRAME", name: "B", w: 100, h: 100 }

describe("the node model (Figma parity)", () => {
  it("has a field for everything a real Figma file uses on a node", () => {
    for (const f of ["fills", "strokes", "strokeAlign", "individualStrokeWeights", "effects", "constraints", "layoutMode", "layoutWrap", "itemSpacing", "counterAxisSpacing", "primaryAxisAlignItems", "counterAxisAlignContent", "layoutSizingHorizontal", "layoutPositioning", "gridColumnCount", "isMask", "maskType", "characterStyleOverrides", "styleOverrideTable", "fillGeometry", "booleanOperation", "componentId", "overrides", "variantProperties", "interactions", "rectangleCornerRadii", "cornerSmoothing", "clipsContent", "blendMode", "rotation", "gora", "ext"]) {
      expect(FIELD_ORDER, f).toContain(f)
    }
    expect(FIELD_ORDER.length).toBe(Object.keys(FIELD_SCHEMAS).length)
  })

  it("colours: Figma {r,g,b,a} and short hex become #rrggbb[aa], tokens stay, nonsense is refused", () => {
    expect(normalizeColor({ r: 1, g: 0, b: 0.5, a: 1 })).toBe("#ff0080")
    expect(normalizeColor({ r: 0, g: 0, b: 0, a: 0.5 })).toBe("#00000080")
    expect(normalizeColor("#ABC")).toBe("#aabbcc")
    expect(normalizeColor("#112233ff")).toBe("#112233")
    expect(normalizeColor("$accent")).toBe("$accent")
    const r = parseBoard(board(head, { ...root, fills: [{ type: "SOLID", color: "red; background:url(x)" }] }))
    expect(r.errors.map((e) => e.field)).toEqual(["fills"])
  })

  it("reports every error at once, drops the bad field and keeps the rest of the node", () => {
    const text = board(head, { ...root, w: "abc", opacity: 2.5, layoutMode: "DIAGONAL", fills: "no" }, "{not json", { id: "a b", type: "TEXT", name: "x" }, { id: "t", type: "TEXT", name: "t", p: "1:1", characters: 5 })
    const r = parseBoard(text)
    expect(r.ok).toBe(false)
    const fields = r.errors.map((e) => `${e.line}:${e.field ?? ""}`)
    expect(fields).toEqual(expect.arrayContaining(["2:w", "2:layoutMode", "2:fills", "3:", "4:id", "5:characters"]))
    expect(r.board!.nodes[0]!.opacity).toBe(2.5) // a number is a number: the model keeps it (the renderer clamps nothing, Figma writes 0..1)
    expect(r.board!.nodes[0]!.w).toBeUndefined()
    expect(r.board!.nodes.map((n) => n.id)).toEqual(["1:1", "t"])
  })

  it("accepts a number written as a string and rounds to four decimals", () => {
    const r = parseBoard(board(head, { ...root, w: "390", h: 12.345678, x: 0.00004 }))
    expect(r.ok).toBe(true)
    expect(r.board!.nodes[0]).toMatchObject({ w: 390, h: 12.3457, x: 0 })
  })

  it("unknown fields go to ext verbatim; an unknown type becomes UNSUPPORTED and keeps its name in ext", () => {
    const r = parseBoard(board(head, { ...root, shiny: { a: [1, { b: 2 }] } }, { id: "w", type: "STICKY", name: "w", p: "1:1" }))
    expect(r.ok).toBe(true)
    expect(r.board!.nodes[0]!.ext).toEqual({ shiny: { a: [1, { b: 2 }] } })
    expect(r.board!.nodes[1]).toMatchObject({ type: "UNSUPPORTED", ext: { _type: "STICKY" } })
  })

  it("repairs a duplicate id, a missing parent and a parent loop with a warning each", () => {
    const r = parseBoard(board(head, root, { id: "a", type: "FRAME", name: "a", p: "b" }, { id: "b", type: "FRAME", name: "b", p: "a" }, { id: "a", type: "FRAME", name: "again", p: "nowhere" }, { id: "c", type: "FRAME", name: "c" }))
    expect(r.ok).toBe(true)
    const ids = r.board!.nodes.map((n) => n.id)
    expect(ids).toEqual(["1:1", "a", "b", "a~2", "c"])
    expect(r.board!.nodes.find((n) => n.id === "a~2")!.p).toBe("1:1")
    expect(r.board!.nodes.find((n) => n.id === "c")!.p).toBe("1:1")
    const t = treeOf(r.board!)
    // the a/b loop is cut: both reach the root
    const reach = (n: CanvasNode): boolean => (n.p === undefined ? n.id === "1:1" : reach(t.byId.get(n.p)!))
    expect(r.board!.nodes.every(reach)).toBe(true)
    expect(r.warnings.length).toBeGreaterThanOrEqual(3)
  })

  it("refuses an empty file, a missing header and a board with no nodes, each with a line", () => {
    expect(parseBoard("").errors[0]!.line).toBe(1)
    expect(parseBoard("[1]\n").errors[0]!.message).toMatch(/object|header/i)
    expect(parseBoard(JSON.stringify({ ...head, v: 1 }) + "\n").ok).toBe(false)
    expect(parseBoard(JSON.stringify(head) + "\n").errors[0]!.message).toMatch(/no nodes/)
  })
})
