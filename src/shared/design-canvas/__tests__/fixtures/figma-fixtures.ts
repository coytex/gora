/**
 * Hand-built Figma files in the shape of the REST API types (`@figma/rest-api-spec`), for the phase-0 tests. Not an export of a real
 * Figma file: every `absoluteBoundingBox` is worked out by hand from the documented rules of Figma's layout (see the comment at each
 * board), so the browser boxes are checked against the documentation, not against Figma itself. Boards F1-F5 are the five of the
 * plan (section 14), F6 carries unknown fields. Nothing here is product code.
 */
import type { CanvasNode, ComponentNode, ComponentSetNode, FrameNode, InstanceNode, Paint, RectangleNode, TextNode, VectorNode } from "@figma/rest-api-spec"
import type { FigmaFileLike } from "../../figma-import"
import type { FigmaVariablesMeta } from "../../figma-source"

type Box = [number, number, number, number]
const rgb = (hex: string, a = 1) => ({ r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5, 7), 16) / 255, a })
export const solid = (hex: string, a = 1): Paint => ({ type: "SOLID", color: rgb(hex), opacity: a, visible: true, blendMode: "NORMAL" }) as Paint
const stops = (...s: Array<[number, string, number?]>) => s.map(([position, hex, a]) => ({ position, color: rgb(hex, a ?? 1) }))
const H3 = (cx: number, cy: number) => [{ x: cx, y: cy }, { x: cx + 0.5, y: cy }, { x: cx, y: cy + 0.5 }]

/** Page origins of the boards (the page is one long strip). */
export const ORIGIN = { F1: { x: 0, y: 0 }, F2: { x: 500, y: 0 }, F3: { x: 1000, y: 0 }, F4: { x: 2400, y: 0 }, F5: { x: 2900, y: 0 }, C: { x: 0, y: 0 }, F6: { x: 0, y: 0 } } as const

interface Place { origin: { x: number; y: number }; parent: Box; rotation?: number }
/** The common part of every node: id, name, boxes (board-relative `box`), transform relative to the parent. */
function common(id: string, name: string, box: Box, pl: Place) {
  const [x, y, w, h] = box
  const rot = ((pl.rotation ?? 0) * Math.PI) / 180
  const c = Math.cos(rot), s = Math.sin(rot)
  // an unrotated node: the box is the AABB; a rotated one: `box` is the AABB and (x, y) is given by `origin` in `rotatedOrigin`
  return {
    id, name, visible: true, scrollBehavior: "SCROLLS", blendMode: "PASS_THROUGH",
    absoluteBoundingBox: { x: pl.origin.x + x, y: pl.origin.y + y, width: w, height: h },
    absoluteRenderBounds: { x: pl.origin.x + x, y: pl.origin.y + y, width: w, height: h },
    size: { x: w, y: h },
    relativeTransform: [[c, s, x - pl.parent[0]], [-s, c, y - pl.parent[1]]],
  }
}
const frame = (id: string, name: string, box: Box, pl: Place, o: Partial<FrameNode> = {}, children: unknown[] = []): FrameNode =>
  ({ type: "FRAME", clipsContent: false, fills: [], strokes: [], strokeWeight: 1, strokeAlign: "INSIDE", effects: [], constraints: { horizontal: "LEFT", vertical: "TOP" }, ...common(id, name, box, pl), ...o, children }) as unknown as FrameNode
const rect = (id: string, name: string, box: Box, pl: Place, o: Partial<RectangleNode> = {}): RectangleNode =>
  ({ type: "RECTANGLE", fills: [], strokes: [], strokeWeight: 1, strokeAlign: "INSIDE", effects: [], constraints: { horizontal: "LEFT", vertical: "TOP" }, ...common(id, name, box, pl), ...o }) as unknown as RectangleNode
const text = (id: string, name: string, box: Box, pl: Place, characters: string, style: Record<string, unknown>, o: Partial<TextNode> = {}): TextNode =>
  ({ type: "TEXT", characters, fills: [solid("#111827")], strokes: [], strokeWeight: 1, strokeAlign: "OUTSIDE", effects: [], constraints: { horizontal: "LEFT", vertical: "TOP" }, style: { fontFamily: "Inter", fontPostScriptName: "Inter-Regular", fontWeight: 400, fontSize: 16, lineHeightPx: 20, lineHeightUnit: "PIXELS", letterSpacing: 0, textAlignHorizontal: "LEFT", textAlignVertical: "TOP", textAutoResize: "HEIGHT", ...style }, characterStyleOverrides: [], styleOverrideTable: {}, ...common(id, name, box, pl), ...o }) as unknown as TextNode
const at = (origin: { x: number; y: number }, parent: Box): Place => ({ origin, parent })

// ============================================================ F1 Basic (390 x 844)
// Every node is absolute (no layout), so its box is what is written. The rotated rectangle's origin is (60, 460) and it is 120 x 60,
// turned 15 degrees counter-clockwise about its top-left: the corners are (60,460) (175.911,428.942) (191.440,486.897) (75.529,517.955),
// so the bounding box is x 60..191.440, y 428.942..517.955 = [60, 428.942, 131.44, 89.013].
const F1_BOX: Box = [0, 0, 390, 844]
function f1(): FrameNode {
  const pl = at(ORIGIN.F1, F1_BOX)
  const rot = (15 * Math.PI) / 180
  const rotated = rect("1:9", "rotated", [60, 428.942, 131.44, 89.013], pl, { fills: [solid("#0ea5e9")] })
  ;(rotated as { relativeTransform: number[][] }).relativeTransform = [[Math.cos(rot), Math.sin(rot), 60], [-Math.sin(rot), Math.cos(rot), 460]]
  ;(rotated as { size: { x: number; y: number } }).size = { x: 120, y: 60 }
  ;(rotated as { rotation?: number }).rotation = rot
  const link = rect("1:2", "radius 12", [20, 20, 150, 100], pl, { cornerRadius: 12, fills: [{ ...solid("#3b82f6"), color: rgb("#3b82f6", 0.8) } as Paint] })
  ;(link as unknown as { interactions: unknown[] }).interactions = [{ trigger: { type: "ON_CLICK" }, actions: [{ type: "NODE", destinationId: "2:1", navigation: "NAVIGATE", transition: { type: "DISSOLVE", duration: 300, easing: { type: "EASE_OUT" } } }] }]
  return frame("1:1", "F1 Basic", F1_BOX, at(ORIGIN.F1, [0, 0, 0, 0]), { clipsContent: true, fills: [solid("#ffffff")] }, [
    link,
    rect("1:3", "per-corner radii", [190, 20, 150, 100], pl, { rectangleCornerRadii: [24, 4, 24, 4], cornerRadius: 24, fills: [solid("#10b981")] }),
    rect("1:4", "stroke inside", [20, 150, 100, 100], pl, { fills: [solid("#ffffff")], strokes: [solid("#111827")], strokeWeight: 2, strokeAlign: "INSIDE" }),
    rect("1:5", "stroke center", [140, 150, 100, 100], pl, { fills: [solid("#fde68a")], strokes: [solid("#111827")], strokeWeight: 2, strokeAlign: "CENTER" }),
    rect("1:6", "stroke outside", [260, 150, 100, 100], pl, { fills: [solid("#fecaca")], strokes: [solid("#111827")], strokeWeight: 2, strokeAlign: "OUTSIDE" }),
    rect("1:7", "shadows", [20, 290, 150, 100], pl, { cornerRadius: 16, fills: [solid("#6366f1")], effects: [{ type: "DROP_SHADOW", visible: true, color: rgb("#000000", 0.35), offset: { x: 0, y: 6 }, radius: 12, spread: 0, blendMode: "NORMAL" }, { type: "INNER_SHADOW", visible: true, color: rgb("#ffffff", 0.5), offset: { x: 0, y: -4 }, radius: 8, spread: 0, blendMode: "NORMAL" }] as unknown as RectangleNode["effects"] }),
    rect("1:8", "opacity", [200, 300, 120, 80], pl, { opacity: 0.5, fills: [solid("#ef4444")] }),
    rotated,
    rect("1:10", "ellipse-ish", [220, 440, 100, 100], pl, { fills: [solid("#a855f7")] }),
  ])
}
function f1Ellipse(f: FrameNode): FrameNode {
  // the last child is an ELLIPSE with a stroke (a rectangle node cannot be one)
  const kids = f.children as unknown as Array<Record<string, unknown>>
  const last = kids[kids.length - 1]!
  last.type = "ELLIPSE"
  last.name = "ellipse"
  last.strokes = [solid("#581c87")]
  last.strokeWeight = 3
  last.strokeAlign = "CENTER"
  return f
}

// ============================================================ F2 Auto-layout (390 x 844)
// Root: vertical, padding 20/16/20/16, spacing 12, content width 390-32 = 358. Heights by the rules: header HUG = 40 + 2*12 = 64;
// chips (wrap, SPACE_BETWEEN, 100 x 32, spacing 8/8): 3 fit a row (3*100 + 2*8 = 316 <= 358, 4 would be 424), rows of 3 and 2, rows
// spread to the edges: x 0, 129, 258 and 0, 258; height 32 + 8 + 32 = 72; card HUG = 16 + 120 + 8 + 20 + 16 = 180;
// grid 3 x 2 with gaps 8: column (358 - 16) / 3 = 114 at x 0, 122, 244, rows 40 at y 0, 48, height 88.
// y of the blocks: 20, 20+64+12 = 96, 96+72+12 = 180, 180+180+12 = 372.
const F2_BOX: Box = [0, 0, 390, 844]
function f2(): FrameNode {
  const O = ORIGIN.F2
  const root = at(O, F2_BOX)
  const header: Box = [16, 20, 358, 64]
  const chips: Box = [16, 96, 358, 72]
  const card: Box = [16, 180, 358, 180]
  const row: Box = [32, 324, 326, 20]
  const inner: Box = [96, 324, 80, 20]
  const grid: Box = [16, 372, 358, 88]
  const fill = (extra: Partial<RectangleNode>): Partial<RectangleNode> => ({ fills: [solid("#94a3b8")], ...extra })
  const chip = (i: number, box: Box) => rect(`2:${7 + i}`, `chip ${i + 1}`, box, at(O, chips), fill({ cornerRadius: 16 }))
  const absChild = rect("2:18", "badge (absolute)", [334, 188, 24, 24], at(O, card), fill({ fills: [solid("#ef4444")] }))
  Object.assign(absChild, { layoutPositioning: "ABSOLUTE", constraints: { horizontal: "RIGHT", vertical: "TOP" } })
  const cell = (i: number) => {
    const col = i % 3, rowI = Math.floor(i / 3)
    const n = rect(`2:${21 + i}`, `cell ${i + 1}`, [16 + col * 122, 372 + rowI * 48, 114, 40], at(O, grid), fill({ fills: [solid("#cbd5e1")] }))
    Object.assign(n, { layoutSizingHorizontal: "FILL", layoutSizingVertical: "FIXED", gridColumnAnchorIndex: col, gridRowAnchorIndex: rowI })
    return n
  }
  const filler = rect("2:4", "filler", [76, 40, 254, 24], at(O, header), fill({ fills: [solid("#e2e8f0")] }))
  Object.assign(filler, { layoutGrow: 1, layoutSizingHorizontal: "FILL", layoutSizingVertical: "FIXED" })
  const image = rect("2:13", "image", [32, 196, 326, 120], at(O, card), fill({ fills: [solid("#fdba74")] }))
  Object.assign(image, { layoutAlign: "STRETCH", layoutSizingHorizontal: "FILL", layoutSizingVertical: "FIXED" })
  const tree = frame("2:1", "F2 Auto-layout", F2_BOX, at(O, [0, 0, 0, 0]), {
    clipsContent: true, fills: [solid("#f9fafb")],
    layoutMode: "VERTICAL", primaryAxisSizingMode: "FIXED", counterAxisSizingMode: "FIXED", primaryAxisAlignItems: "MIN", counterAxisAlignItems: "MIN",
    paddingTop: 20, paddingRight: 16, paddingBottom: 20, paddingLeft: 16, itemSpacing: 12,
  }, [
    frame("2:2", "header", header, root, { fills: [solid("#ffffff")], layoutMode: "HORIZONTAL", primaryAxisSizingMode: "FIXED", counterAxisSizingMode: "AUTO", counterAxisAlignItems: "CENTER", paddingTop: 12, paddingRight: 12, paddingBottom: 12, paddingLeft: 12, itemSpacing: 8, layoutAlign: "STRETCH", layoutGrow: 0, layoutSizingHorizontal: "FILL", layoutSizingVertical: "HUG" } as Partial<FrameNode>, [
      rect("2:3", "avatar", [28, 32, 40, 40], at(O, header), fill({ cornerRadius: 20 })),
      filler,
      rect("2:5", "icon", [338, 40, 24, 24], at(O, header), fill({})),
    ]),
    frame("2:6", "chips", chips, root, { layoutMode: "HORIZONTAL", layoutWrap: "WRAP", primaryAxisSizingMode: "FIXED", counterAxisSizingMode: "AUTO", primaryAxisAlignItems: "SPACE_BETWEEN", counterAxisAlignItems: "MIN", itemSpacing: 8, counterAxisSpacing: 8, layoutAlign: "STRETCH", layoutSizingHorizontal: "FILL", layoutSizingVertical: "HUG" } as Partial<FrameNode>, [
      chip(0, [16, 96, 100, 32]), chip(1, [145, 96, 100, 32]), chip(2, [274, 96, 100, 32]), chip(3, [16, 136, 100, 32]), chip(4, [274, 136, 100, 32]),
    ]),
    frame("2:12", "card", card, root, { fills: [solid("#ffffff")], cornerRadius: 12, layoutMode: "VERTICAL", primaryAxisSizingMode: "AUTO", counterAxisSizingMode: "FIXED", paddingTop: 16, paddingRight: 16, paddingBottom: 16, paddingLeft: 16, itemSpacing: 8, layoutAlign: "STRETCH", layoutSizingHorizontal: "FILL", layoutSizingVertical: "HUG" } as Partial<FrameNode>, [
      image,
      frame("2:14", "row", row, at(O, card), { layoutMode: "HORIZONTAL", primaryAxisSizingMode: "FIXED", counterAxisSizingMode: "AUTO", itemSpacing: 4, layoutAlign: "STRETCH", layoutSizingHorizontal: "FILL", layoutSizingVertical: "HUG" } as Partial<FrameNode>, [
        rect("2:15", "pill", [32, 324, 60, 20], at(O, row), fill({ cornerRadius: 10 })),
        frame("2:16", "inner", inner, at(O, row), { layoutMode: "VERTICAL", primaryAxisSizingMode: "AUTO", counterAxisSizingMode: "AUTO", layoutSizingHorizontal: "HUG", layoutSizingVertical: "HUG" } as Partial<FrameNode>, [
          rect("2:17", "pill 2", inner, at(O, inner), fill({ cornerRadius: 10, fills: [solid("#64748b")] })),
        ]),
      ]),
      absChild,
    ]),
    frame("2:20", "grid", grid, root, { layoutMode: "GRID", gridColumnCount: 3, gridRowCount: 2, gridColumnGap: 8, gridRowGap: 8, layoutAlign: "STRETCH", layoutSizingHorizontal: "FILL", layoutSizingVertical: "HUG" } as Partial<FrameNode>, [0, 1, 2, 3, 4, 5].map(cell)),
  ])
  ;(tree.children[0] as unknown as { children: Array<{ interactions?: unknown[] }> }).children[0]!.interactions = [{ trigger: { type: "ON_CLICK" }, actions: [{ type: "NODE", destinationId: "3:1", navigation: "NAVIGATE", transition: { type: "SMART_ANIMATE", duration: 250, easing: { type: "EASE_IN_AND_OUT" } } }] }]
  ;(tree.children[0] as unknown as { children: Array<{ interactions?: unknown[] }> }).children[2]!.interactions = [{ trigger: { type: "ON_CLICK" }, actions: [{ type: "BACK" }] }, { trigger: { type: "ON_HOVER" }, actions: [{ type: "URL", url: "https://example.com/help" }] }]
  return tree
}

// ============================================================ F3 Text (1200 x 800)
// Text boxes: width as written, height = lines * lineHeightPx (all line breaks are explicit or the text is far shorter than the
// box), so no box depends on the width of a glyph. 3:2 one line (32); 3:3 three lines of 28 (84); 3:4 clamped to 2 lines of 24 (48);
// 3:5 fixed 300 x 100 (NONE); 3:6 a hugging text is kept at its written width (120) with one line of 24.
const F3_BOX: Box = [0, 0, 1200, 800]
function f3(): FrameNode {
  const O = ORIGIN.F3
  const pl = at(O, F3_BOX)
  const runs = text("3:2", "runs", [40, 40, 600, 32], pl, "Привет, мир! Жирный и цветной", { fontSize: 24, lineHeightPx: 32, letterSpacing: 0.5, textAlignHorizontal: "CENTER" }, {
    characterStyleOverrides: [...Array(13).fill(0), ...Array(6).fill(1), ...Array(3).fill(0), ...Array(7).fill(2)],
    styleOverrideTable: { 1: { fontWeight: 700 }, 2: { fills: [solid("#dc2626")] } },
  } as Partial<TextNode>)
  return frame("3:1", "F3 Text", F3_BOX, at(O, [0, 0, 0, 0]), { clipsContent: true, fills: [solid("#ffffff")] }, [
    runs,
    text("3:3", "lines", [40, 120, 400, 84], pl, "Первая строка\nВторая строка\nТретья строка", { fontSize: 18, lineHeightPx: 28 }),
    text("3:4", "truncated", [40, 260, 200, 48], pl, "Очень длинный текст который не поместится в две строки и будет обрезан многоточием в конце", { fontSize: 16, lineHeightPx: 24, textTruncation: "ENDING", maxLines: 2 }),
    text("3:5", "fixed centre", [300, 260, 300, 100], pl, "Центр", { fontSize: 20, lineHeightPx: 26, textAlignHorizontal: "CENTER", textAlignVertical: "CENTER", textAutoResize: "NONE" }),
    text("3:6", "hug", [40, 400, 120, 24], pl, "Hug content", { fontSize: 18, lineHeightPx: 24, textAutoResize: "WIDTH_AND_HEIGHT" }),
    // ruble sign, arrows, check mark and star: every glyph is in the embedded font (no system font is drawn)
    text("3:7", "price", [700, 40, 200, 32], pl, "1 890 ₽", { fontSize: 24, lineHeightPx: 32, fontWeight: 700 }),
    text("3:8", "symbols", [700, 90, 300, 32], pl, "← → ↑ ↓ ✓ ★ ₽", { fontSize: 24, lineHeightPx: 32 }),
    ...hugRows(),
  ])
}
/** Boxes that depend on the width of glyphs have no hand-worked reference (`unmeasured`): the tests check their relations instead. */
function unmeasured<T>(n: T): T { const o = n as unknown as Record<string, unknown>; delete o.absoluteBoundingBox; delete o.absoluteRenderBounds; return n }
/** A price row (SPACE_BETWEEN, two hugging texts) and a hugging button, as in a shop's card: widths follow the glyphs. */
function hugRows(): unknown[] {
  const O = ORIGIN.F3
  const row = at(O, [700, 160, 360, 40])
  const btn = at(O, [700, 230, 0, 0])
  const hug = { textAutoResize: "WIDTH_AND_HEIGHT" }
  const priceRow = frame("3:9", "price row", [700, 160, 360, 40], at(O, F3_BOX), { layoutMode: "HORIZONTAL", primaryAxisSizingMode: "FIXED", counterAxisSizingMode: "FIXED", primaryAxisAlignItems: "SPACE_BETWEEN", counterAxisAlignItems: "CENTER", fills: [solid("#f3f4f6")], layoutSizingHorizontal: "FIXED", layoutSizingVertical: "FIXED" } as Partial<FrameNode>, [
    unmeasured(text("3:10", "label", [700, 168, 60, 24], row, "Итого", { fontSize: 18, lineHeightPx: 24, ...hug }, { layoutSizingHorizontal: "HUG", layoutSizingVertical: "HUG" } as Partial<TextNode>)),
    unmeasured(text("3:11", "amount", [900, 168, 90, 24], row, "1 890 ₽", { fontSize: 18, lineHeightPx: 24, fontWeight: 700, ...hug }, { layoutSizingHorizontal: "HUG", layoutSizingVertical: "HUG" } as Partial<TextNode>)),
  ])
  const button = unmeasured(frame("3:12", "hug button", [700, 230, 100, 44], at(O, F3_BOX), { layoutMode: "HORIZONTAL", primaryAxisSizingMode: "AUTO", counterAxisSizingMode: "AUTO", primaryAxisAlignItems: "CENTER", counterAxisAlignItems: "CENTER", paddingLeft: 16, paddingRight: 16, paddingTop: 10, paddingBottom: 10, cornerRadius: 8, fills: [solid("#2563eb")], layoutSizingHorizontal: "HUG", layoutSizingVertical: "HUG" } as Partial<FrameNode>, [
    unmeasured(text("3:13", "button label", [716, 240, 68, 24], btn, "Купить", { fontSize: 18, lineHeightPx: 24, ...hug }, { fills: [solid("#ffffff")], layoutSizingHorizontal: "HUG", layoutSizingVertical: "HUG" } as Partial<TextNode>)),
  ]))
  return [unmeasured(priceRow) as unknown, button]
}

// ============================================================ F4 Fills, masks, effects (390 x 844)
const F4_BOX: Box = [0, 0, 390, 844]
function f4(): FrameNode {
  const O = ORIGIN.F4
  const pl = at(O, F4_BOX)
  const g = (type: "GRADIENT_LINEAR" | "GRADIENT_RADIAL", s: ReturnType<typeof stops>, h: Array<{ x: number; y: number }>): Paint => ({ type, gradientStops: s, gradientHandlePositions: h, visible: true, opacity: 1, blendMode: "NORMAL" }) as unknown as Paint
  const img = (ref: string, mode: "FILL" | "FIT"): Paint => ({ type: "IMAGE", scaleMode: mode, imageRef: ref, visible: true, opacity: 1, blendMode: "NORMAL" }) as unknown as Paint
  const group1: Box = [200, 260, 170, 100]
  const group2: Box = [20, 500, 170, 100]
  const maskEllipse = rect("4:8", "mask ellipse", [210, 270, 80, 80], at(O, group1), { fills: [solid("#000000")], isMask: true, maskType: "ALPHA" } as Partial<RectangleNode>)
  ;(maskEllipse as unknown as { type: string }).type = "ELLIPSE"
  return frame("4:1", "F4 Fills", F4_BOX, at(O, [0, 0, 0, 0]), { clipsContent: true, fills: [solid("#f3f4f6")] }, [
    rect("4:2", "linear", [20, 20, 170, 100], pl, { fills: [g("GRADIENT_LINEAR", stops([0, "#ff0000"], [0.5, "#ffff00"], [1, "#00ff00"]), [{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }, { x: 0, y: 1 }])] }),
    rect("4:3", "radial", [200, 20, 170, 100], pl, { fills: [g("GRADIENT_RADIAL", stops([0, "#ffffff"], [0.6, "#3b82f6"], [1, "#1e3a8a"]), [{ x: 0.5, y: 0.5 }, { x: 1, y: 0.5 }, { x: 0.5, y: 1 }])] }),
    rect("4:4", "two fills", [20, 140, 170, 100], pl, { fills: [solid("#2563eb"), g("GRADIENT_LINEAR", stops([0, "#ffffff", 0.7], [1, "#ffffff", 0]), [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }])], cornerRadius: 14 }),
    rect("4:5", "image fill", [200, 140, 170, 100], pl, { fills: [img("IMGWIDE", "FILL")], cornerRadius: 10 }),
    rect("4:6", "image fit", [20, 260, 170, 100], pl, { fills: [solid("#e5e7eb"), img("IMGWIDE", "FIT")] }),
    frame("4:7", "vector mask", group1, pl, {}, [
      maskEllipse,
      rect("4:9", "masked", [200, 260, 170, 100], at(O, group1), { fills: [g("GRADIENT_LINEAR", stops([0, "#ef4444"], [1, "#3b82f6"]), [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }])] }),
    ]),
    rect("4:10", "layer blur", [20, 380, 170, 100], pl, { fills: [solid("#f97316")], effects: [{ type: "LAYER_BLUR", visible: true, radius: 8, blendMode: "NORMAL" }] as unknown as RectangleNode["effects"] }),
    rect("4:12", "behind", [210, 390, 60, 60], pl, { fills: [solid("#ef4444")] }),
    rect("4:11", "background blur", [200, 380, 170, 100], pl, { fills: [solid("#ffffff", 0.35)], effects: [{ type: "BACKGROUND_BLUR", visible: true, radius: 12, blendMode: "NORMAL" }] as unknown as RectangleNode["effects"] }),
    frame("4:13", "alpha mask", group2, pl, {}, [
      rect("4:14", "mask fade", group2, at(O, group2), { isMask: true, maskType: "ALPHA", fills: [g("GRADIENT_LINEAR", stops([0, "#000000"], [1, "#000000", 0]), [{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }, { x: 0, y: 1 }])] } as Partial<RectangleNode>),
      rect("4:15", "under mask", group2, at(O, group2), { fills: [solid("#0f172a")] }),
    ]),
  ])
}

// ============================================================ F5 Vector, components, variables (390 x 844)
// Component set (page "Components", board 5:10): two variants 160 x 48, a horizontal auto-layout centred both ways with a text of
// fixed width 100, so the text sits at x (160-100)/2 = 30, y (48-20)/2 = 14. The instances in F5 keep that and override text and fill.
const F5_BOX: Box = [0, 0, 390, 844]
const C_BOX: Box = [0, 0, 400, 120]
function variant(id: string, name: string, textId: string, x: number, fill: string): ComponentNode {
  const pl = at(ORIGIN.C, [x, 0, 160, 48])
  return {
    type: "COMPONENT", ...common(id, name, [x, 0, 160, 48], at(ORIGIN.C, C_BOX)),
    clipsContent: false, fills: [solid(fill)], strokes: [], strokeWeight: 1, strokeAlign: "INSIDE", effects: [], cornerRadius: 12, constraints: { horizontal: "LEFT", vertical: "TOP" },
    layoutMode: "HORIZONTAL", primaryAxisSizingMode: "FIXED", counterAxisSizingMode: "FIXED", primaryAxisAlignItems: "CENTER", counterAxisAlignItems: "CENTER", paddingLeft: 16, paddingRight: 16, paddingTop: 12, paddingBottom: 12, itemSpacing: 0,
    children: [text(textId, "label", [x + 30, 14, 100, 20], pl, "Button", { fontSize: 16, lineHeightPx: 20, textAlignHorizontal: "CENTER" }, { fills: [solid("#ffffff")] })],
  } as unknown as ComponentNode
}
function instance(id: string, componentId: string, x: number, fill: string, label: string, childSrc: string): InstanceNode {
  const O = ORIGIN.F5
  const box: Box = [x, 160, 160, 48]
  const pl = at(O, box)
  return {
    type: "INSTANCE", componentId, ...common(id, "Button", box, at(O, F5_BOX)),
    clipsContent: false, fills: [solid(fill)], strokes: [], strokeWeight: 1, strokeAlign: "INSIDE", effects: [], cornerRadius: 12, constraints: { horizontal: "LEFT", vertical: "TOP" },
    layoutMode: "HORIZONTAL", primaryAxisSizingMode: "FIXED", counterAxisSizingMode: "FIXED", primaryAxisAlignItems: "CENTER", counterAxisAlignItems: "CENTER", paddingLeft: 16, paddingRight: 16, paddingTop: 12, paddingBottom: 12, itemSpacing: 0,
    children: [text(`I${id};${childSrc}`, "label", [x + 30, 174, 100, 20], pl, label, { fontSize: 16, lineHeightPx: 20, textAlignHorizontal: "CENTER" }, { fills: [solid(label === "Оплатить" ? "#ffffff" : "#fef08a")] })],
  } as unknown as InstanceNode
}
function bound(hexFill: string, variableId: string): Paint {
  return { ...solid(hexFill), boundVariables: { color: { type: "VARIABLE_ALIAS", id: variableId } } } as unknown as Paint
}
function f5(): FrameNode {
  const O = ORIGIN.F5
  const pl = at(O, F5_BOX)
  const tri: VectorNode = { type: "VECTOR", ...common("5:2", "triangle", [20, 20, 100, 100], pl), fills: [solid("#f59e0b")], strokes: [solid("#92400e")], strokeWeight: 4, strokeAlign: "CENTER", effects: [], constraints: { horizontal: "LEFT", vertical: "TOP" }, fillGeometry: [{ path: "M50 0L100 100L0 100L50 0Z", windingRule: "NONZERO" }], strokeGeometry: [] } as unknown as VectorNode
  const heart: VectorNode = { type: "VECTOR", ...common("5:3", "heart", [140, 20, 100, 100], pl), fills: [solid("#ef4444")], strokes: [], strokeWeight: 1, strokeAlign: "INSIDE", effects: [], constraints: { horizontal: "LEFT", vertical: "TOP" }, fillGeometry: [{ path: "M50 90C0 50 0 10 50 30C100 10 100 50 50 90Z", windingRule: "EVENODD" }], strokeGeometry: [] } as unknown as VectorNode
  return frame("5:1", "F5 Vector and component", F5_BOX, at(O, [0, 0, 0, 0]), { clipsContent: true, fills: [bound("#ffffff", "VariableID:2:1")] }, [
    tri, heart,
    instance("5:20", "5:11", 20, "#2563eb", "Заказать", "5:13"),
    instance("5:21", "5:12", 200, "#16a34a", "Оплатить", "5:14"),
    rect("5:30", "brand block", [20, 240, 350, 80], pl, { cornerRadius: 12, fills: [bound("#2563eb", "VariableID:2:3")] }),
    text("5:31", "themed text", [20, 340, 350, 20], pl, "Тема: цвет из переменной", { fontSize: 16, lineHeightPx: 20 }, { fills: [bound("#111827", "VariableID:2:2")] }),
  ])
}
export const F5_VARIABLES: FigmaVariablesMeta = {
  variableCollections: { "VariableCollectionId:1:1": { id: "VariableCollectionId:1:1", name: "Theme", modes: [{ modeId: "1:0", name: "Light" }, { modeId: "1:1", name: "Dark" }], defaultModeId: "1:0" } },
  variables: {
    "VariableID:2:1": { id: "VariableID:2:1", name: "bg/surface", variableCollectionId: "VariableCollectionId:1:1", resolvedType: "COLOR", valuesByMode: { "1:0": rgb("#ffffff"), "1:1": rgb("#111827") } },
    "VariableID:2:2": { id: "VariableID:2:2", name: "text/main", variableCollectionId: "VariableCollectionId:1:1", resolvedType: "COLOR", valuesByMode: { "1:0": rgb("#111827"), "1:1": rgb("#f9fafb") } },
    "VariableID:2:3": { id: "VariableID:2:3", name: "brand/primary", variableCollectionId: "VariableCollectionId:1:1", resolvedType: "COLOR", valuesByMode: { "1:0": rgb("#2563eb"), "1:1": rgb("#60a5fa") } },
  },
}

// ============================================================ the files
const page = (id: string, name: string, children: unknown[], extra: Record<string, unknown> = {}): CanvasNode =>
  ({ id, name, type: "CANVAS", backgroundColor: rgb("#e5e7eb"), children, ...extra }) as unknown as CanvasNode

export function figmaFixtureFile(): FigmaFileLike {
  const set = {
    type: "COMPONENT_SET", ...common("5:10", "Button", C_BOX, at(ORIGIN.C, [0, 0, 0, 0])), clipsContent: false, fills: [], strokes: [], effects: [],
    children: [variant("5:11", "Size=Default, State=Normal", "5:13", 0, "#2563eb"), variant("5:12", "Size=Default, State=Pressed", "5:14", 200, "#1d4ed8")],
  } as unknown as ComponentSetNode
  const components = {
    "5:11": { key: "k11", name: "Size=Default, State=Normal", description: "", componentSetId: "5:10" },
    "5:12": { key: "k12", name: "Size=Default, State=Pressed", description: "", componentSetId: "5:10" },
  }
  return {
    name: "Gora phase 0 fixture", version: "1",
    document: { id: "0:0", name: "Document", type: "DOCUMENT", children: [
      page("0:1", "Экраны", [f1Ellipse(f1()), f2(), f3(), f4(), f5()], { flowStartingPoints: [{ nodeId: "1:1", name: "Start" }], prototypeDevice: { type: "PRESET", rotation: "NONE" } }),
      page("0:2", "Компоненты", [set]),
    ] },
    components: components as never,
    componentSets: { "5:10": { key: "ks", name: "Button", description: "" } } as never,
    styles: { "S:1": { key: "sk1", name: "Brand/Orange", styleType: "FILL", description: "" } } as never,
  }
}

/** F6: unknown fields, an unknown node type and a value that does not fit: all must come back verbatim. */
export function unknownFixtureFile(): FigmaFileLike {
  const pl = at(ORIGIN.F6, [0, 0, 200, 120])
  const weird = rect("6:2", "future", [10, 10, 80, 40], pl, { fills: [solid("#10b981")] })
  Object.assign(weird, { futureField: { a: [1, 2, 3], b: "x", nested: { z: 1, a: 2 } }, exportSettings: [{ suffix: "", format: "PNG", constraint: { type: "SCALE", value: 1 } }], pluginData: { k: "v" }, cornerRadius: "not a number" })
  const widget = { id: "6:3", name: "sticky", type: "WIDGET", absoluteBoundingBox: { x: 100, y: 10, width: 60, height: 60 }, widgetSyncedState: { n: 1 } }
  return { name: "unknown", document: { id: "0:0", name: "Document", type: "DOCUMENT", children: [page("0:1", "Page 1", [frame("6:1", "F6 Unknown", [0, 0, 200, 120], at(ORIGIN.F6, [0, 0, 0, 0]), { fills: [solid("#ffffff")] }, [weird, widget])])] } }
}

/** Board-relative boxes of every node of a REST board (by node id, instance children included): the reference the browser is checked against. */
export function referenceBoxes(boardNode: FrameNode | ComponentSetNode | ComponentNode): Record<string, { x: number; y: number; w: number; h: number }> {
  const out: Record<string, { x: number; y: number; w: number; h: number }> = {}
  const o = (boardNode as unknown as { absoluteBoundingBox: { x: number; y: number } }).absoluteBoundingBox
  const walk = (n: Record<string, any>) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const b = n.absoluteBoundingBox
    if (b) out[n.id] = { x: b.x - o.x, y: b.y - o.y, w: b.width, h: b.height }
    for (const c of n.children ?? []) walk(c)
  }
  walk(boardNode as unknown as Record<string, unknown>)
  return out
}
export const F_ALL = ["F1", "F2", "F3", "F4", "F5"] as const
