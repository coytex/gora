import { describe, expect, it } from "vitest"
import { compactNode, expandScene, type ExpandCtx } from "../compact"
import { emptyDocument, type CanvasDocument, type CanvasNode } from "../model"
import { ensureKit, isKitId, kitIdsUsed, makeCompHook, makeCompPrint } from "./index"

const doc = (): CanvasDocument => emptyDocument()
const ctxFor = (d: CanvasDocument): ExpandCtx & { hookOnly: true } => {
  const used = new Set<string>()
  let n = 0
  const none = { find: () => null }
  return { hookOnly: true, newId: (p) => { let id: string; do { id = `${p}${++n}` } while (used.has(id)); used.add(id); return id }, claimId: (id) => { used.add(id); return id }, comp: makeCompHook(none), vars: ["bg", "fg", "muted", "surface", "border", "accent", "accentFg", "danger"] }
}
const ALL = ["kit:Button", "kit:Button-secondary", "kit:Button-ghost", "kit:Button-danger", "kit:Input", "kit:Chip", "kit:Chip-on", "kit:ListRow", "kit:Badge", "kit:Divider", "kit:Avatar", "kit:Icon"]

describe("the Gora kit", () => {
  it("every component expands without errors or warnings and is a COMPONENT root with explicit ids", () => {
    const d = doc()
    expect(ensureKit(d, ALL)).toEqual(ALL)
    expect(d.boards.map((b) => b.header.id)).toEqual(ALL)
    for (const b of d.boards) {
      expect(b.nodes[0]).toMatchObject({ id: b.header.id, type: "COMPONENT" })
      expect(b.header.page).toBe("kit")
      expect(new Set(b.nodes.map((n) => n.id)).size).toBe(b.nodes.length)
    }
    expect(d.index.pages.map((p) => p.id)).toEqual(["kit"])
    expect(Object.keys(d.components)).toHaveLength(ALL.length)
    expect(ensureKit(d, ALL)).toEqual([])
  })
  it("a component written twice is not duplicated; the ids used are found in the nodes", () => {
    const r = expandScene(`frame #s 390x800 col\n  comp Button label=A\n  comp Button label=B kind=danger\n  comp Chip label=C on`, ctxFor(doc()))
    expect(r.errors).toEqual([])
    expect(kitIdsUsed(r.nodes).sort()).toEqual(["kit:Button", "kit:Button-danger", "kit:Chip-on"])
    expect(isKitId("kit:Badge")).toBe(true)
    expect(isKitId("x")).toBe(false)
  })
  it("a wrong kind or a missing icon is an error with the choices", () => {
    const r = expandScene(`frame #s 390x800 col\n  comp Button kind=huge\n  comp Icon`, ctxFor(doc()))
    expect(r.errors.map((e) => e.message)).toEqual(["Button: kind=huge does not exist", "Icon needs icon=<name>"])
    expect(r.errors[0]!.hint).toMatch(/secondary, ghost, danger/)
    expect(r.errors[1]!.hint).toMatch(/home/)
  })
  it("macros: Card keeps its children, AppBar and TabBar bring theirs; keys of the line go to the frame", () => {
    const r = expandScene(`frame #s 390x800 col\n  comp Card gap=4 fill=$surface\n    text "Внутри"\n  comp AppBar title="Заказы" back actions=search,plus\n  comp TabBar items=home:Главная,user:Профиль active=0`, ctxFor(doc()))
    expect(r.errors).toEqual([])
    const by = (name: string) => r.nodes.filter((n) => n.name === name)
    expect(by("Card")[0]).toMatchObject({ itemSpacing: 4, fills: [{ type: "SOLID", color: "$surface" }], layoutMode: "VERTICAL" })
    expect(r.nodes.find((n) => n.characters === "Внутри")!.p).toBe(by("Card")[0]!.id)
    expect(by("Back")).toHaveLength(1)
    expect(by("Back")[0]).toMatchObject({ w: 44, h: 44, gora: { role: "button" } })
    expect(by("search")).toHaveLength(1)
    expect(r.nodes.filter((n) => n.gora?.role === "tab")).toHaveLength(2)
    expect(r.warnings.filter((w) => /unknown key/.test(w.message))).toEqual([])
  })
  it("an instance prints back as `comp Name props` and expands to the same node", () => {
    const d = doc()
    const ctx = ctxFor(d)
    const lk = { nameOf: (id: string) => (isKitId(id) ? id.slice(4) : null), childName: () => null }
    const cctx = { comp: ctx.comp, compPrint: makeCompPrint(lk) }
    const scene = `frame #s 390x800 col\n  comp Input #in1 label="Email" value="a@b.ru" error="Нет такого"\n  comp ListRow #lr1 title="Багет" sub="от 90" meta="90 ₽"\n  comp Chip #c1 label="Все" on\n  comp Button #b1 label="Go" kind=ghost w=hug\n  comp Icon #ic1 icon=home c=$accent size=20`
    const r = expandScene(scene, ctx)
    expect(r.errors).toEqual([])
    for (const n of r.nodes.slice(1)) {
      const line = compactNode(n, cctx, { type: "FRAME", layout: "VERTICAL" })
      expect(line).not.toMatch(/raw=/)
      const back = expandScene(line, { ...ctx, newId: () => n.id, claimId: (i) => i }, { parent: { type: "FRAME", layout: "VERTICAL" } }).nodes[0] as CanvasNode
      expect({ ...back, p: undefined }).toEqual({ ...n, p: undefined })
    }
    expect(compactNode(r.nodes[3]!, cctx, { type: "FRAME", layout: "VERTICAL" })).toBe(`comp Chip #c1 label=Все on`)
    expect(compactNode(r.nodes[1]!, cctx, { type: "FRAME", layout: "VERTICAL" })).toBe(`comp Input #in1 label=Email value=a@b.ru error="Нет такого"`)
  })
})
