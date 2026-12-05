/** Regression tests for the defects the phase-0 reviews found (correctness and visual): each one fails on the code before the fix. */
import { describe, expect, it } from "vitest"
import { setSolidFill, topSolidIndex } from "./edit"
import { importFigmaFile } from "./figma-import"
import { parseBoard, serializeBoard } from "./format"
import { ancestorLin, parentSpaceDelta } from "./geometry"
import { mediaRefsOf } from "./media"
import type { Board, CanvasNode } from "./model"
import { MAX_DEPTH, nodeToHtml, renderBoard, type RNode } from "./render"
import { isSkewedLinear, svgFill, type SvgDef } from "./render-svg"
import { decomposeTransform, invLin, linOf, mulLin } from "./transform"
import { colorResolver } from "./variables"

const I = (tx: number, ty: number) => [[1, 0, tx], [0, 1, ty]]
const T = (deg: number, tx: number, ty: number) => { const a = (deg * Math.PI) / 180; return [[Math.cos(a), Math.sin(a), tx], [-Math.sin(a), Math.cos(a), ty]] }
const bb = (x: number, y: number, w: number, h: number) => ({ x, y, width: w, height: h })
const rect = (id: string, x: number, y: number, w: number, h: number, extra: Record<string, unknown> = {}) => ({ id, name: id, type: "RECTANGLE", relativeTransform: I(x, y), size: { x: w, y: h }, absoluteBoundingBox: bb(x, y, w, h), fills: [], ...extra })
const file = (children: unknown[]) => ({ name: "t", document: { id: "0:0", type: "DOCUMENT", children: [{ id: "0:1", type: "CANVAS", name: "P", children }] } })
const frame = (id: string, w: number, h: number, children: unknown[], extra: Record<string, unknown> = {}) => ({ id, name: id, type: "FRAME", relativeTransform: I(0, 0), size: { x: w, y: h }, absoluteBoundingBox: bb(0, 0, w, h), fills: [], children, ...extra })
const imp = (children: unknown[]) => importFigmaFile(file(children) as never)
const find = (n: RNode | string, id: string): RNode | null => {
  if (typeof n === "string") return null
  if (n.attrs?.["data-id"] === id) return n
  for (const c of n.children ?? []) { const r = find(c, id); if (r) return r }
  return null
}
const mini = (nodes: Array<Partial<CanvasNode> & { id: string; type: CanvasNode["type"] }>, root: Partial<CanvasNode> = {}): Board => ({ header: { id: "r", name: "r", page: "p", x: 0, y: 0 }, nodes: [{ id: "r", type: "FRAME", name: "r", w: 400, h: 400, ...root }, ...nodes.map((n) => ({ name: n.id, p: "r", ...n }))] as CanvasNode[] })
const blue = [{ type: "SOLID" as const, color: "#0000ff" }]

describe("importer", () => {
  it("Cyrillic variable names stay distinct: white and black do not collapse into one `$/`", () => {
    const rgb = (v: number) => ({ r: v, g: v, b: v, a: 1 })
    const meta = { variableCollections: { c1: { id: "c1", name: "Тема", modes: [{ modeId: "m", name: "Light" }], defaultModeId: "m" } }, variables: {
      v1: { id: "v1", name: "Фон/Основной", variableCollectionId: "c1", resolvedType: "COLOR", valuesByMode: { m: rgb(1) } },
      v2: { id: "v2", name: "Текст/Основной", variableCollectionId: "c1", resolvedType: "COLOR", valuesByMode: { m: rgb(0) } },
      v3: { id: "v3", name: "日本語", variableCollectionId: "c1", resolvedType: "COLOR", valuesByMode: { m: rgb(0.5) } },
      v4: { id: "v4", name: "中文", variableCollectionId: "c1", resolvedType: "COLOR", valuesByMode: { m: rgb(0.2) } },
    } }
    const bound = (id: string) => [{ type: "SOLID", color: rgb(0), boundVariables: { color: { type: "VARIABLE_ALIAS", id } } }]
    const r = importFigmaFile(file([frame("1:1", 100, 100, [rect("1:2", 0, 0, 10, 10, { fills: bound("v1") }), rect("1:3", 0, 0, 10, 10, { fills: bound("v2") }), rect("1:4", 0, 0, 10, 10, { fills: bound("v3") }), rect("1:5", 0, 0, 10, 10, { fills: bound("v4") })])]) as never, { variables: meta as never })
    const names = r.doc.variables.collections[0]!.variables.map((v) => v.name)
    expect(new Set(names).size).toBe(4)
    expect(names.every((n) => /^[A-Za-z0-9_./-]+$/.test(n))).toBe(true)
    const nodes = r.doc.boards[0]!.nodes
    const res = colorResolver(r.doc.variables, "light")
    const hexes = ["1:2", "1:3", "1:4", "1:5"].map((id) => res.hex(nodes.find((n) => n.id === id)!.fills![0]!.color))
    expect(hexes).toEqual(["#ffffff", "#000000", "#808080", "#333333"])
  })

  it("an instance can show again a child its component hides, and reset an opacity", () => {
    const hidden = rect("c:3", 0, 30, 50, 50, { visible: false, opacity: 0.5 })
    const t1 = rect("c:2", 0, 0, 50, 20)
    const comp = { id: "c:1", name: "Comp", type: "COMPONENT", size: { x: 200, y: 100 }, relativeTransform: I(500, 0), absoluteBoundingBox: bb(500, 0, 200, 100), children: [t1, hidden], fills: [] }
    const inst = { id: "9:1", name: "Inst", type: "INSTANCE", componentId: "c:1", size: { x: 200, y: 100 }, relativeTransform: I(0, 0), absoluteBoundingBox: bb(0, 0, 200, 100), fills: [], children: [rect("I9:1;c:2", 0, 0, 50, 20), (() => { const c = rect("I9:1;c:3", 0, 30, 50, 50); return c })()] }
    const b = imp([inst, comp]).doc.boards.find((x) => x.header.id === "9:1")!
    expect(b.nodes[0]!.overrides).toMatchObject({ "c:3": { visible: true, opacity: 1 } })
    const tree = renderBoard(b, { doc: { boards: [b, imp([inst, comp]).doc.boards.find((x) => x.header.id === "c:1")!], variables: { collections: [] } } })
    const shown = find(tree, "I9:1;c:3")!
    expect(shown.style!.display).toBeUndefined()
    expect(shown.style!.opacity).toBeUndefined()
  })

  it("a child of a rotated group goes into the group's own space: a group turned 90 holding a child with the same transform", () => {
    const g = T(90, 150, 100)
    const child = rect("g1", 0, 0, 100, 50, { relativeTransform: g, absoluteBoundingBox: bb(100, 100, 50, 100) })
    const group = { id: "g", name: "g", type: "GROUP", size: { x: 100, y: 50 }, relativeTransform: g, absoluteBoundingBox: bb(100, 100, 50, 100), children: [child] }
    const b = imp([frame("r", 400, 400, [group])]).doc.boards[0]!
    const n = b.nodes.find((x) => x.id === "g1")!
    expect(n.x ?? 0).toBeCloseTo(0, 3)
    expect(n.y ?? 0).toBeCloseTo(0, 3)
    expect(n.rotation ?? 0).toBeCloseTo(0, 3)
    const gn = b.nodes.find((x) => x.id === "g")!
    expect(gn.rotation).toBeCloseTo(90, 3)
  })

  it("a flip is kept: horizontal and vertical flips are not turned into a 180 degree rotation or dropped", () => {
    const flipH = rect("fh", 0, 0, 100, 40, { relativeTransform: [[-1, 0, 300], [0, 1, 20]], absoluteBoundingBox: bb(200, 20, 100, 40) })
    const flipV = rect("fv", 0, 0, 100, 40, { relativeTransform: [[1, 0, 20], [0, -1, 300]], absoluteBoundingBox: bb(20, 260, 100, 40) })
    const turned = rect("ft", 0, 0, 100, 40, { relativeTransform: [[0, 1, 50], [1, 0, 50]], absoluteBoundingBox: bb(50, 50, 40, 100) })
    const b = imp([frame("r", 400, 400, [flipH, flipV, turned])]).doc.boards[0]!
    expect(b.nodes.find((x) => x.id === "fh")).toMatchObject({ x: 300, y: 20, flip: "X" })
    expect(b.nodes.find((x) => x.id === "fh")!.rotation ?? 0).toBe(0)
    expect(b.nodes.find((x) => x.id === "fv")).toMatchObject({ x: 20, y: 300, flip: "Y" })
    expect(b.nodes.find((x) => x.id === "ft")!.flip).toBe("Y")
    // the stored x/y/rotation/flip give back the file's transform
    for (const [id, t] of [["fh", [[-1, 0], [0, 1]]], ["fv", [[1, 0], [0, -1]]], ["ft", [[0, 1], [1, 0]]]] as const) {
      const n = b.nodes.find((x) => x.id === id)!
      const m = linOf(n)
      expect([m[0], m[2], m[1], m[3]].map((v) => Math.round(v * 1e6) / 1e6 + 0)).toEqual([t[0]![0], t[0]![1], t[1]![0], t[1]![1]].map((v) => v + 0))
    }
    // survives the board file
    const back = parseBoard(serializeBoard(b)).board!
    expect(back.nodes.find((x) => x.id === "fh")!.flip).toBe("X")
  })

  it("decomposeTransform and linOf are inverse for turns, flips and both", () => {
    for (const deg of [0, 30, 90, 135, -45, 180]) for (const f of [undefined, "X", "Y"] as const) {
      const m = linOf({ rotation: deg, flip: f })
      const d = decomposeTransform([[m[0], m[2], 7], [m[1], m[3], 9]])
      const back = linOf({ rotation: d.rotation, flip: d.flip })
      m.forEach((v, i) => expect(back[i]!).toBeCloseTo(v, 6))
      expect([d.x, d.y]).toEqual([7, 9])
    }
  })

  it("a malformed file is reported, never a raw TypeError; a chain 4500 deep is cut", () => {
    const weird = { ...rect("1:2", 0, 0, 10, 10), fills: "x", strokes: [null, 1], effects: "none", relativeTransform: [null, null], children: "nope" }
    const r = imp([frame("1:1", 100, 100, [weird, null, 5, "s"])])
    expect(r.doc.boards.length).toBe(1)
    expect(r.report.issues.map((i) => i.field)).toEqual(expect.arrayContaining(["fills"]))
    let chain: Record<string, unknown> = frame("d:0", 10, 10, [])
    for (let i = 1; i < 4500; i++) chain = frame(`d:${i}`, 10, 10, [chain])
    const deep = imp([chain])
    expect(deep.report.truncated).toContain("depth")
    expect(importFigmaFile({ document: { id: "0", type: "DOCUMENT", children: {} } } as never).doc.boards).toEqual([])
    expect(() => importFigmaFile({ document: { id: "0", type: "DOCUMENT", children: [{ id: "p", type: "CANVAS", name: 5, children: "x" }] } } as never)).not.toThrow()
  })
})

describe("renderer", () => {
  it("auto-layout wrap with FILL children keeps its basis: four 150-wide fill children in 358 make two rows", () => {
    const kids = [1, 2, 3, 4].map((i) => ({ id: `w${i}`, type: "RECTANGLE" as const, p: "wrap", w: 150, h: 40, layoutSizingHorizontal: "FILL" as const, layoutSizingVertical: "FIXED" as const }))
    const t = renderBoard(mini([{ id: "wrap", type: "FRAME", w: 358, h: 86, layoutMode: "HORIZONTAL", layoutWrap: "WRAP", itemSpacing: 10, counterAxisSpacing: 6 }, ...kids]))
    expect(find(t, "w1")!.style!.flex).toBe("1 1 150px")
    const plain = renderBoard(mini([{ id: "row", type: "FRAME", w: 358, h: 86, layoutMode: "HORIZONTAL" }, { ...kids[0]!, p: "row" }]))
    expect(find(plain, "w1")!.style!.flex).toBe("1 1 0px")
  })

  it("text that hugs inside auto-layout is as wide as its glyphs (fit-content), not the stored width; absolute text keeps its width", () => {
    const hug = { textAutoResize: "WIDTH_AND_HEIGHT" as const, fontSize: 18, lineHeightPx: 24 }
    const t = renderBoard(mini([
      { id: "row", type: "FRAME", w: 300, h: 40, layoutMode: "HORIZONTAL", primaryAxisAlignItems: "SPACE_BETWEEN" },
      { id: "a", type: "TEXT", p: "row", w: 120, h: 24, characters: "Итого", style: hug, layoutSizingHorizontal: "HUG" },
      { id: "abs", type: "TEXT", p: "r", w: 120, h: 24, x: 0, y: 100, characters: "Hug", style: hug },
    ]))
    expect(find(t, "a")!.style!.width).toBe("fit-content")
    expect(find(t, "abs")!.style!.width).toBe("120px")
  })

  it("fixed-width text in a font that is not embedded keeps its stored height; in the embedded font it follows the glyphs", () => {
    const style = { textAutoResize: "HEIGHT" as const, fontSize: 16, lineHeightPx: 24 }
    const t = renderBoard(mini([
      { id: "col", type: "FRAME", w: 200, h: 200, layoutMode: "VERTICAL" },
      { id: "inter", type: "TEXT", p: "col", w: 200, h: 48, characters: "two lines of text here", style: { ...style, fontFamily: "Inter" } },
      { id: "pt", type: "TEXT", p: "col", w: 200, h: 48, characters: "two lines of text here", style: { ...style, fontFamily: "PT Sans" } },
    ]))
    expect(find(t, "inter")!.style!.height).toBe("48px")
    expect(find(t, "pt")!.style!.height).toBe("auto")
  })

  it("a frame's stroke is painted above its children (an overlay), a childless box keeps the cheap shadow", () => {
    const stroke = { strokes: blue, strokeWeight: 2, strokeAlign: "INSIDE" as const }
    const t = renderBoard(mini([
      { id: "card", type: "FRAME", w: 200, h: 100, fills: [{ type: "SOLID", color: "#ffffff" }], ...stroke },
      { id: "img", type: "RECTANGLE", p: "card", w: 200, h: 100, fills: blue },
      { id: "empty", type: "RECTANGLE", x: 0, y: 150, w: 50, h: 50, ...stroke },
    ]))
    const card = find(t, "card")!
    expect(card.style!["box-shadow"]).toBeUndefined()
    const overlay = card.children!.at(-1) as RNode
    expect(overlay.attrs!["data-stroke"]).toBe("overlay")
    expect(overlay.style!["border-width"]).toBe("2px 2px 2px 2px")
    expect(find(t, "empty")!.style!["box-shadow"]).toBe("inset 0 0 0 2px #0000ff")
    // outside: the part outside the box stays a shadow, nothing is over the children
    const out = renderBoard(mini([{ id: "card", type: "FRAME", w: 200, h: 100, strokes: blue, strokeWeight: 2, strokeAlign: "OUTSIDE" }, { id: "k", type: "RECTANGLE", p: "card", w: 10, h: 10 }]))
    expect(find(out, "card")!.style!["box-shadow"]).toBe("0 0 0 2px #0000ff")
  })

  it("a drop shadow of a box without a fill is a filter of what it holds, not a rectangle", () => {
    const shadow = [{ type: "DROP_SHADOW" as const, color: "#00000080", offset: { x: 0, y: 4 }, radius: 8 }]
    const t = renderBoard(mini([
      { id: "g", type: "FRAME", w: 100, h: 100, effects: shadow },
      { id: "k", type: "RECTANGLE", p: "g", w: 30, h: 30, fills: blue },
      { id: "filled", type: "FRAME", x: 200, y: 0, w: 50, h: 50, fills: blue, effects: shadow },
    ]))
    expect(find(t, "g")!.style!.filter).toMatch(/^drop-shadow\(0px 4px 4px /)
    expect(find(t, "g")!.style!["box-shadow"]).toBeUndefined()
    expect(find(t, "filled")!.style!["box-shadow"]).toMatch(/^0px 4px 8px 0px /)
  })

  it("per-side strokes sit where each side's weight puts them (bottom 2, left 4, outside: just outside the edges)", () => {
    const base = { type: "RECTANGLE" as const, w: 100, h: 50, strokes: blue, individualStrokeWeights: { top: 0, right: 0, bottom: 2, left: 4 } }
    const outside = renderBoard(mini([{ id: "o", ...base, strokeAlign: "OUTSIDE" }]))
    const ov = find(outside, "o")!.children!.at(-1) as RNode
    expect(ov.style!.inset).toBe("0px 0px -2px -4px")
    expect(ov.style!["border-width"]).toBe("0px 0px 2px 4px")
    const centre = renderBoard(mini([{ id: "c", ...base, strokeAlign: "CENTER" }]))
    expect((find(centre, "c")!.children!.at(-1) as RNode).style!.inset).toBe("0px 0px -1px -2px")
    const inside = renderBoard(mini([{ id: "i", ...base, strokeAlign: "INSIDE" }]))
    expect((find(inside, "i")!.children!.at(-1) as RNode).style!.inset).toBe("0px 0px 0px 0px")
  })

  it("a linear gradient follows its third handle: isolines parallel to P2 - P0 (bottom-left is t = 0 for (0,0) (1,1) (0,1))", () => {
    const p = { type: "GRADIENT_LINEAR" as const, gradientStops: [{ position: 0, color: "#000000" }, { position: 1, color: "#ffffff" }], gradientHandlePositions: [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }] }
    expect(isSkewedLinear(p, 200, 100)).toBe(true)
    expect(isSkewedLinear({ ...p, gradientHandlePositions: [{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }, { x: 0, y: 1 }] }, 200, 100)).toBe(false)
    const defs: SvgDef[] = []
    svgFill(p, "g", 200, 100, (v) => v ?? null, defs)
    const a = defs[0]!.attrs
    const [m0, m1, m2, m3, m4, m5] = a.gradientTransform!.replace(/matrix\(|\)/g, "").split(" ").map(Number) as [number, number, number, number, number, number]
    // t of a point: gradient space is (t, s) = inverse of the matrix applied to the point; the bottom-left corner (0, 100) must be t = 0
    const det = m0 * m3 - m1 * m2
    const tOf = (x: number, y: number) => (m3 * (x - m4) - m2 * (y - m5)) / det
    expect(tOf(0, 100)).toBeCloseTo(0, 6)
    expect(tOf(200, 100)).toBeCloseTo(1, 6)
    expect(tOf(200, 0)).toBeCloseTo(1, 6)
  })

  it("a mask that is turned clips in its own frame (the content is turned back), an unturned one keeps the simple clip", () => {
    const content = { id: "c", type: "RECTANGLE" as const, p: "r", w: 200, h: 200, x: 0, y: 0, fills: blue }
    const turned = renderBoard(mini([{ id: "m", type: "RECTANGLE", w: 100, h: 100, x: 100, y: 50, rotation: 45, isMask: true, fills: blue }, content]))
    const group = (turned.children![0] as RNode).children![0] as RNode
    expect(group.style!.transform).toMatch(/^matrix\(/)
    expect(group.style!["clip-path"]).toMatch(/^inset\(0/)
    expect(find(turned, "c")).not.toBeNull()
    const flat = renderBoard(mini([{ id: "m", type: "RECTANGLE", w: 100, h: 100, x: 100, y: 50, isMask: true, fills: blue }, content]))
    expect((flat.children![0] as RNode).style!["clip-path"]).toMatch(/^inset\(50px /)
  })

  it("inherited property names are not icons", () => {
    const html = nodeToHtml(renderBoard(mini([{ id: "i1", type: "RECTANGLE", w: 10, h: 10, gora: { icon: "constructor" } }, { id: "i2", type: "RECTANGLE", w: 10, h: 10, gora: { icon: "__proto__" } }])))
    expect(html).not.toContain("function")
    expect(html).not.toContain("[object")
  })

  it("a board nested thousands deep is drawn to a cap, never a RangeError", () => {
    const nodes: Array<Partial<CanvasNode> & { id: string; type: CanvasNode["type"] }> = []
    for (let i = 0; i < 2000; i++) nodes.push({ id: `n${i}`, type: "FRAME", p: i === 0 ? "r" : `n${i - 1}`, w: 10, h: 10 })
    const b = mini(nodes)
    const tree = renderBoard(b)
    let depth = 0
    for (let n: RNode | undefined = tree; n; n = n.children?.find((c): c is RNode => typeof c !== "string")) depth++
    expect(depth).toBeLessThanOrEqual(MAX_DEPTH + 1)
    expect(() => nodeToHtml(tree)).not.toThrow()
  })
})

describe("editing", () => {
  it("the colour picker edits the top fill and keeps alpha, opacity and the other fills", () => {
    const b = mini([{ id: "x", type: "RECTANGLE", w: 10, h: 10, fills: [{ type: "SOLID", color: "#ff000080", opacity: 0.5 }, { type: "SOLID", color: "#00ff00cc" }] }])
    const next = setSolidFill(b, "x", "#112233")
    expect(next.nodes.find((n) => n.id === "x")!.fills).toEqual([{ type: "SOLID", color: "#ff000080", opacity: 0.5 }, { type: "SOLID", color: "#112233cc" }])
    expect(topSolidIndex([{ type: "SOLID", color: "#000000" }, { type: "SOLID", color: "#ffffff", visible: false }])).toBe(0)
  })

  it("a fill of an instance's child is edited from the fills as they are drawn, into the instance's overrides", () => {
    const comp = [{ id: "c", type: "COMPONENT" as const, w: 50, h: 50 }, { id: "c1", type: "RECTANGLE" as const, p: "c", w: 10, h: 10, fills: [{ type: "SOLID" as const, color: "#ff000080" }, { type: "SOLID" as const, color: "#0000ffff" }] }]
    const b = mini([...comp, { id: "inst", type: "INSTANCE", componentId: "c", w: 50, h: 50 }])
    const drawn = [{ type: "SOLID" as const, color: "#ff000080" }, { type: "SOLID" as const, color: "#0000ffff" }]
    const next = setSolidFill(b, "Iinst;c1", "#00ff00", drawn)
    expect(next.nodes.find((n) => n.id === "inst")!.overrides!.c1!.fills).toEqual([{ type: "SOLID", color: "#ff000080" }, { type: "SOLID", color: "#00ff00" }])
  })

  it("pointer deltas inside a turned frame are mapped back into the frame's axes", () => {
    const lin = ancestorLin([{ rotation: 30 }])
    const d = parentSpaceDelta(lin, 40, 0)
    expect(d.x).toBeCloseTo(34.641, 2)
    expect(d.y).toBeCloseTo(20, 2)
    const both = ancestorLin([{ rotation: 90 }, { rotation: -90 }])
    expect(parentSpaceDelta(both, 5, 7)).toEqual({ x: 5, y: 7 })
    const flipped = ancestorLin([{ flip: "X" }])
    expect(parentSpaceDelta(flipped, 10, 3)).toEqual({ x: -10, y: 3 })
    const inv = invLin(mulLin(linOf({ rotation: 20 }), linOf({ flip: "Y" })))
    expect(inv.length).toBe(4)
  })

  it("the media refs of boards are found in fills, strokes and overrides, once each", () => {
    const img = (ref: string) => ({ type: "IMAGE" as const, imageRef: ref })
    const b = mini([{ id: "a", type: "RECTANGLE", w: 1, h: 1, fills: [img("media/a.png"), img("fig:zzz")], strokes: [img("media/b.png")] }, { id: "i", type: "INSTANCE", w: 1, h: 1, overrides: { x: { fills: [img("media/a.png"), img("media/c.png")] } } }])
    expect(mediaRefsOf([b]).sort()).toEqual(["media/a.png", "media/b.png", "media/c.png"])
  })
})
