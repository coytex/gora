/**
 * Phase 0 acceptance in a real browser (headless Chromium of the screenshot tool; skipped where there is none): the boxes the browser
 * lays out against the hand-worked reference boxes, the server PNG against the golden pictures, safety, and the big board.
 *
 * The goldens are REGRESSION pictures: taken from Gora's own render (look at them: golden/*.png) and compared by share of differing
 * pixels after a 1 px blur. They are not Figma's pictures; the real comparison happens on the first real file (fidelity report, phase 6).
 * `GORA_UPDATE_GOLDEN=1` rewrites them.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { fixtureMedia, loadFixtures } from "../../../../shared/design-canvas/__tests__/fixtures"
import { decodePng, diffRatio } from "../../../../shared/design-canvas/__tests__/fixtures/png"
import { parseBoard, serializeBoard } from "../../../../shared/design-canvas/format"
import type { Board, CanvasNode } from "../../../../shared/design-canvas/model"
import { renderBoard } from "../../../../shared/design-canvas/render"
import { findBrowser } from "../../chat-files/screenshot-tool"
import { measureBoard } from "../canvas-png"

const browser = findBrowser()
const GOLDEN = join(__dirname, "golden")
const fx = loadFixtures()
const opts = { doc: fx.doc, media: fixtureMedia }

function boxMismatches(boardId: string, boxes: Record<string, { x: number; y: number; w: number; h: number }>, tol = 1): string[] {
  const bad: string[] = []
  for (const [id, ref] of Object.entries(fx.reference[boardId]!)) {
    const got = boxes[id]
    if (!got) { bad.push(`${id}: not drawn`); continue }
    const d = [got.x - ref.x, got.y - ref.y, got.w - ref.w, got.h - ref.h]
    if (d.some((v) => Math.abs(v) > tol)) bad.push(`${id}: got ${[got.x, got.y, got.w, got.h].map((v) => Math.round(v * 100) / 100).join(",")} want ${[ref.x, ref.y, ref.w, ref.h].join(",")}`)
  }
  return bad
}

describe.skipIf(!browser)("boxes in Chromium against the reference boxes (tolerance 1 px)", () => {
  it.each([["1:1", "F1 basic"], ["2:1", "F2 auto-layout"], ["3:1", "F3 text"], ["5:1", "F5 vector and component"], ["5:10", "components board"]])("%s %s", async (id) => {
    const m = await measureBoard(fx.board(id), opts, browser)
    expect(boxMismatches(id, m.boxes)).toEqual([])
    expect(Object.keys(fx.reference[id]!).length).toBeGreaterThan(2)
  }, 60_000)

  it("text that hugs in auto-layout follows its glyphs: the price sits on the right edge of a SPACE_BETWEEN row, a hug button is its text plus padding", async () => {
    const m = await measureBoard(fx.board("3:1"), opts, browser)
    const b = m.boxes
    expect(b["3:11"]!.x + b["3:11"]!.w).toBeCloseTo(1060, 0)
    expect(b["3:10"]!.x).toBeCloseTo(700, 0)
    expect(b["3:12"]!.w).toBeCloseTo(b["3:13"]!.w + 32, 0)
    expect(b["3:12"]!.h).toBeCloseTo(b["3:13"]!.h + 20, 0)
    expect(b["3:13"]!.x).toBeCloseTo(716, 0)
    // the stored (Inter) width is not what is drawn: the real glyphs decide
    expect(Math.abs(b["3:11"]!.w - 90)).toBeGreaterThan(0.5)
  }, 60_000)

  it("wrap with FILL children makes two rows of 174 (four 150-wide fill children in a 358-wide wrap frame)", async () => {
    const kids = [1, 2, 3, 4].map((i) => ({ id: `w${i}`, type: "RECTANGLE" as const, name: `w${i}`, p: "wrap", w: 150, h: 40, layoutSizingHorizontal: "FILL" as const, layoutSizingVertical: "FIXED" as const }))
    const board: Board = { header: { id: "r", name: "r", page: "p", x: 0, y: 0 }, nodes: [
      { id: "r", type: "FRAME", name: "r", w: 390, h: 300, layoutMode: "VERTICAL", paddingLeft: 16, paddingRight: 16, paddingTop: 16, paddingBottom: 16 },
      { id: "wrap", type: "FRAME", name: "wrap", p: "r", w: 358, h: 40, layoutMode: "HORIZONTAL", layoutWrap: "WRAP", itemSpacing: 10, counterAxisSpacing: 6, layoutSizingHorizontal: "FILL", primaryAxisSizingMode: "FIXED", counterAxisSizingMode: "AUTO" },
      ...kids,
    ] }
    const m = await measureBoard(board, {}, browser)
    expect(m.boxes.w1!.w).toBeCloseTo(174, 0)
    expect(m.boxes.w3!.y).toBeCloseTo(62, 0)
    expect(m.boxes.wrap!.h).toBeCloseTo(86, 0)
  }, 60_000)

  it("a frame's stroke is on top of its image child, and a turned mask clips in its own frame", async () => {
    const board: Board = { header: { id: "r", name: "r", page: "p", x: 0, y: 0 }, nodes: [
      { id: "r", type: "FRAME", name: "r", w: 300, h: 200, fills: [{ type: "SOLID", color: "#ffffff" }] },
      { id: "card", type: "FRAME", name: "card", p: "r", x: 10, y: 10, w: 100, h: 100, clipsContent: true, strokes: [{ type: "SOLID", color: "#ff0000" }], strokeWeight: 4, strokeAlign: "INSIDE" },
      { id: "fill", type: "RECTANGLE", name: "fill", p: "card", x: 0, y: 0, w: 100, h: 100, fills: [{ type: "SOLID", color: "#0000ff" }] },
      { id: "m", type: "RECTANGLE", name: "m", p: "r", x: 200, y: 20, w: 60, h: 60, rotation: 45, isMask: true, fills: [{ type: "SOLID", color: "#000000" }] },
      { id: "c", type: "RECTANGLE", name: "c", p: "r", x: 120, y: 0, w: 180, h: 200, fills: [{ type: "SOLID", color: "#00aa00" }] },
    ] }
    const { png } = await measureBoard(board, {}, browser)
    const img = decodePng(png)
    const px = (x: number, y: number) => { const i = (y * img.width + x) * 4; return [img.data[i]!, img.data[i + 1]!, img.data[i + 2]!] }
    expect(px(12, 60)).toEqual([255, 0, 0]) // the stroke, above the blue child
    expect(px(60, 60)).toEqual([0, 0, 255])
    // the mask: a 60 x 60 square turned 45 degrees counter-clockwise about (200,20): a diamond centred at (242,20). Inside it the green shows,
    // a point inside the UNTURNED square but outside the diamond stays white (an axis-aligned clip would show green there)
    expect(px(242, 30)).toEqual([0, 170, 0])
    expect(px(205, 70)).toEqual([255, 255, 255])
    expect(px(140, 150)).toEqual([255, 255, 255])
  }, 60_000)

  it("the check can fail: a wrong gap moves boxes by more than a pixel", async () => {
    const b: Board = { ...fx.board("2:1"), nodes: fx.board("2:1").nodes.map((n) => (n.id === "2:1" ? { ...n, itemSpacing: 20 } : n)) }
    const m = await measureBoard(b, opts, browser)
    expect(boxMismatches("2:1", m.boxes).length).toBeGreaterThan(3)
  }, 60_000)
})

describe.skipIf(!browser)("server PNG against the golden pictures", () => {
  const cases: Array<[string, "light" | "dark", number, string]> = [["1:1", "light", 0.005, "F1"], ["2:1", "light", 0.005, "F2"], ["3:1", "light", 0.005, "F3"], ["4:1", "light", 0.005, "F4"], ["5:1", "light", 0.01, "F5"], ["5:1", "dark", 0.01, "F5-dark"]]
  it.each(cases)("board %s (%s) matches its golden within %s of the pixels", async (id, theme, limit, name) => {
    const board = fx.board(id)
    const { png } = await measureBoard(board, { ...opts, theme }, browser)
    const got = decodePng(png)
    expect([got.width, got.height]).toEqual([board.nodes[0]!.w, board.nodes[0]!.h])
    const file = join(GOLDEN, `${name}.png`)
    if (process.env.GORA_UPDATE_GOLDEN === "1" || !existsSync(file)) { mkdirSync(GOLDEN, { recursive: true }); writeFileSync(file, png) }
    expect(diffRatio(got, decodePng(readFileSync(file)))).toBeLessThanOrEqual(limit)
  }, 60_000)

  it("rendering twice gives the same picture", async () => {
    const a = decodePng((await measureBoard(fx.board("1:1"), opts, browser)).png)
    const b = decodePng((await measureBoard(fx.board("1:1"), opts, browser)).png)
    expect(diffRatio(a, b)).toBe(0)
  }, 60_000)

  describe("the test catches real differences (and only those)", () => {
    const golden = () => decodePng(readFileSync(join(GOLDEN, "F1.png")))
    const mutate = (f: (n: CanvasNode) => CanvasNode | null): Board => { const b = fx.board("1:1"); return { ...b, nodes: b.nodes.flatMap((n) => { const r = n.id === "1:1" ? n : f(n); return r ? [r] : [] }) } }
    it("a shift of every element by 2 px is caught", async () => {
      const moved = mutate((n) => ({ ...n, x: (n.x ?? 0) + 2, y: (n.y ?? 0) + 2 }))
      expect(diffRatio(decodePng((await measureBoard(moved, opts, browser)).png), golden())).toBeGreaterThan(0.005)
    }, 60_000)
    it("a changed colour of two big blocks is caught", async () => {
      const recoloured = mutate((n) => (n.id === "1:2" || n.id === "1:3" ? { ...n, fills: [{ type: "SOLID", color: "#000000" }] } : n))
      expect(diffRatio(decodePng((await measureBoard(recoloured, opts, browser)).png), golden())).toBeGreaterThan(0.005)
    }, 60_000)
    it("a missing node is caught", async () => {
      const lost = mutate((n) => (n.id === "1:2" || n.id === "1:3" || n.id === "1:7" ? null : n))
      expect(diffRatio(decodePng((await measureBoard(lost, opts, browser)).png), golden())).toBeGreaterThan(0.005)
    }, 60_000)
    it("a 1 px anti-aliasing difference is not caught (a half pixel blur of the whole board)", () => {
      const g = golden()
      const noisy = { ...g, data: Uint8Array.from(g.data, (v, i) => (i % 4 === 3 ? v : Math.max(0, Math.min(255, v + ((i >> 2) % 7 === 0 ? 6 : 0))))) }
      expect(diffRatio(noisy, g)).toBeLessThan(0.005)
    })
  })
})

describe.skipIf(!browser)("safety in the browser", () => {
  it("script in text, bad refs and bad paths run nothing and fetch nothing", async () => {
    const hostile: Board = { header: { id: "r", name: "r", page: "p", x: 0, y: 0 }, nodes: [
      { id: "r", type: "FRAME", name: "r", w: 200, h: 100, fills: [{ type: "SOLID", color: "#ffffff" }] },
      { id: "t", type: "TEXT", name: "t", p: "r", x: 0, y: 0, w: 200, h: 30, characters: "<script>window.__gora_ran=1</script><img src=\"https://evil.example/a.png\" onerror=\"window.__gora_ran=2\">" },
      { id: "i", type: "RECTANGLE", name: "i", p: "r", x: 0, y: 40, w: 50, h: 50, fills: [{ type: "IMAGE", imageRef: "https://evil.example/pixel.png" }] },
      { id: "v", type: "VECTOR", name: "v", p: "r", x: 60, y: 40, w: 50, h: 50, fills: [{ type: "SOLID", color: "#ff0000" }], fillGeometry: [{ path: "M0 0 L50 50 </svg><img src=https://evil.example/b.png>" }] },
      { id: "c", type: "RECTANGLE", name: "c", p: "r", x: 120, y: 40, w: 50, h: 50, fills: [{ type: "SOLID", color: "url(https://evil.example/c.png)" }] },
    ] }
    const m = await measureBoard(hostile, {}, browser)
    expect(m.blocked).toEqual([])
    expect(m.scriptRan).toBe(false)
  }, 60_000)
})

describe.skipIf(!browser)("a board of 5000 nodes", () => {
  it("parses in under 1 s, builds the tree in under 1.5 s and draws the PNG in under 30 s", async () => {
    const nodes: CanvasNode[] = [{ id: "root", type: "FRAME", name: "root", w: 1200, h: 6000, layoutMode: "VERTICAL", itemSpacing: 4, paddingTop: 8, paddingLeft: 8, clipsContent: true, fills: [{ type: "SOLID", color: "#ffffff" }] }]
    for (let r = 0; r < 49; r++) {
      nodes.push({ id: `row${r}`, type: "FRAME", name: `row ${r}`, p: "root", w: 1184, h: 24, layoutMode: "HORIZONTAL", itemSpacing: 2, layoutSizingHorizontal: "FILL", layoutSizingVertical: "FIXED", counterAxisAlignItems: "CENTER" })
      for (let c = 0; c < 100; c++) nodes.push({ id: `c${r}_${c}`, type: "RECTANGLE", name: "cell", p: `row${r}`, w: 10, h: 20, cornerRadius: 2, fills: [{ type: "SOLID", color: c % 2 ? "#3b82f6" : "#94a3b8" }], effects: c % 25 === 0 ? [{ type: "DROP_SHADOW", color: "#00000040", offset: { x: 0, y: 1 }, radius: 2 }] : [] })
    }
    expect(nodes.length).toBe(4950)
    const board: Board = { header: { id: "root", name: "big", page: "p", x: 0, y: 0 }, nodes }
    const text = serializeBoard(board)
    const t0 = performance.now()
    const parsed = parseBoard(text)
    const tParse = performance.now() - t0
    expect(parsed.ok).toBe(true)
    const t1 = performance.now()
    const tree = renderBoard(parsed.board!)
    const tTree = performance.now() - t1
    expect(tree.children!.length).toBe(49)
    const t2 = performance.now()
    const m = await measureBoard(parsed.board!, {}, browser)
    const tPng = performance.now() - t2
    // eslint-disable-next-line no-console
    console.log(`5000-node board: parse ${tParse.toFixed(0)} ms, tree ${tTree.toFixed(0)} ms, png ${tPng.toFixed(0)} ms, file ${(text.length / 1024).toFixed(0)} KB`)
    expect(tParse).toBeLessThan(1000)
    expect(tTree).toBeLessThan(1500)
    expect(tPng).toBeLessThan(30_000)
    expect(Object.keys(m.boxes).length).toBe(4950)
  }, 120_000)
})
