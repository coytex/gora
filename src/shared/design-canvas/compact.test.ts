import { describe, expect, it } from "vitest"
import { compactNode, compactTree, expandScene, parentOf, tokenizeLine, type CompactCtx, type ExpandCtx } from "./compact"
import { loadFixtures } from "./__tests__/fixtures"
import { nodeLine } from "./format"
import type { CanvasNode } from "./model"

const mk = (): ExpandCtx => {
  const used = new Set<string>()
  const counters: Record<string, number> = {}
  return {
    newId: (p) => { let id: string; do { counters[p] = (counters[p] ?? 0) + 1; id = `${p}${counters[p]}` } while (used.has(id)); used.add(id); return id },
    claimId: (id) => { let r = id, k = 2; while (used.has(r)) r = `${id}-${k++}`; used.add(r); return r },
    boardRef: (ref) => (ref === "screen:web/cart" ? { id: "B2", screen: "screen:web/cart" } : ref === "Каталог" ? { id: "B3" } : null),
    boardRefOf: (id) => (id === "B2" ? "screen:web/cart" : id === "B3" ? "Каталог" : null),
    vars: ["bg", "fg", "muted", "accent"],
  }
}
const cctx: CompactCtx = { boardRef: mk().boardRef, boardRefOf: mk().boardRefOf }

const SCENE = `frame #f1 Каталог 390x844 col pad=56,16,16 gap=12 fill=$bg clip
  text #t1 "Свежий хлеб" font="PT Sans"/700/28
  row #r1 gap=8 wrap
    text "Все" c=$muted
  rect #img1 358x180 r=12 fill=lin(90,#fff,#000)
  rect #b1 w=fill h=48 r=12 fill=$accent shadow=0,4,12,#0003 go=screen:web/cart anim=push-left ms=300 ease=out role=button`

describe("tokenizer", () => {
  it("keeps quotes, brackets and spaces inside values", () => {
    expect(tokenizeLine(`text "a b" label="Все время" fill=lin(90, #fff, #000) raw={"a":1}`).map((t) => `${t.kind}:${t.key ?? ""}:${t.text}`)).toEqual(["word::text", "str::a b", "kv:label:Все время", "kv:fill:lin(90, #fff, #000)", `kv:raw:{"a":1}`])
  })
})

describe("expand", () => {
  it("builds nodes with context defaults", () => {
    const r = expandScene(SCENE, mk())
    expect(r.errors).toEqual([])
    const by = Object.fromEntries(r.nodes.map((n) => [n.id, n]))
    expect(by.f1).toMatchObject({ type: "FRAME", name: "Каталог", w: 390, h: 844, layoutMode: "VERTICAL", paddingTop: 56, paddingLeft: 16, itemSpacing: 12, clipsContent: true })
    expect(by.t1).toMatchObject({ p: "f1", layoutSizingHorizontal: "FILL", style: { fontFamily: "PT Sans", fontWeight: 700, fontSize: 28, textAutoResize: "HEIGHT" } })
    expect(by.r1).toMatchObject({ layoutMode: "HORIZONTAL", layoutWrap: "WRAP", layoutSizingHorizontal: "FILL", layoutSizingVertical: "HUG" })
    expect(by.b1!.interactions).toEqual([{ trigger: { type: "ON_CLICK" }, actions: [{ type: "NODE", destinationId: "B2", navigation: "NAVIGATE", transition: { type: "PUSH", direction: "LEFT", duration: 0.3, easing: { type: "EASE_OUT" } } }] }])
    expect(by.b1!.gora).toEqual({ go: "screen:web/cart", role: "button" })
  })
  it("reports every problem at once with hints, and survives", () => {
    const r = expandScene(`frame 100x100\n  rext 10x10\n  rect 10x10 fil=#fff r=abc fill=#zzz\n  text\n  rect 5x5 fill=$acent`, mk())
    expect(r.errors.map((e) => e.line)).toEqual([2, 3, 3, 4])
    expect(r.errors[0]!.hint).toMatch(/rect/)
    expect(r.warnings.some((w) => w.message.includes("unknown key fil") && /fill/.test(w.hint ?? ""))).toBe(true)
    expect(r.warnings.some((w) => w.hint === "did you mean $accent?")).toBe(true)
  })
  it("accepts forgiving units, colours and Figma names", () => {
    const r = expandScene(`rect #a 10px x 5 w=12px h=8 fill=rgb(255,0,0) layoutPositioning=absolute`, mk())
    expect(r.nodes[0]).toMatchObject({ w: 12, h: 8, layoutPositioning: "ABSOLUTE", fills: [{ type: "SOLID", color: "#ff0000" }] })
  })
  it("renames an id that is taken", () => {
    const ctx = mk()
    expandScene(`frame #a 10x10`, ctx)
    const r = expandScene(`frame #a 10x10`, ctx)
    expect(r.nodes[0]!.id).toBe("a-2")
    expect(r.idMap.a).toBe("a-2")
  })
})

describe("compact is the inverse of expand", () => {
  it("a normalised scene expands and compacts to itself", () => {
    const n = expandScene(SCENE, mk()).nodes
    const text = compactTree(n, { ...cctx, lossless: false })
    const again = compactTree(expandScene(text, mk()).nodes, { ...cctx, lossless: false })
    expect(again).toBe(text)
    expect(text.split("\n")).toHaveLength(6)
  })
  it("expand(compact(node)) == node for every node of the fixtures (lossless)", () => {
    const fx = loadFixtures()
    let count = 0
    for (const b of fx.doc.boards) {
      const byId = new Map(b.nodes.map((n) => [n.id, n]))
      for (const n of b.nodes) {
        const p = n.p ? byId.get(n.p) : undefined
        const parent = p ? parentOf(p) : null
        const line = compactNode(n, cctx, parent)
        const back = expandScene(line, { newId: () => n.id, claimId: (id) => id, boardRef: cctx.boardRef, boardRefOf: cctx.boardRefOf }, { parent })
        expect(back.errors, line).toEqual([])
        const node = back.nodes[0] as CanvasNode
        const want = { ...n } as Record<string, unknown>
        delete want.p
        const got = { ...node } as unknown as Record<string, unknown>
        delete got.p
        // compare through the canonical parser so key order and defaults do not matter
        const norm = (o: Record<string, unknown>) => nodeLine(o as unknown as CanvasNode)
        expect(norm(got), line).toBe(norm(want))
        count++
      }
    }
    expect(count).toBeGreaterThan(70)
  })
})
