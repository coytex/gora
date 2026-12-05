import { describe, expect, it } from "vitest"
import { GROUP_HEADER, labelBox, layoutStructure, type LayoutResult, type LayoutSpecNode } from "./layout"
import { absoluteRects, checkLayout, DRAWN_HEADER, issueCount, type LayoutIssues } from "./layout-check"
import { foldedMap, largeMap, mediumMap, schemaMap, screenshotMap, shopMap, smallMap, wideGroupMap, type LayoutFixture } from "./layout.test.fixtures"

/** A typical map panel. */
const PANEL = { w: 1300, h: 900 }
const ASPECT = PANEL.w / PANEL.h

const report = (issues: LayoutIssues) => Object.entries(issues).filter(([k, v]) => k !== "bbox" && (v as string[]).length > 0).map(([k, v]) => `${k}: ${(v as string[]).slice(0, 5).join("; ")}`).join("\n")
const lay = (f: LayoutFixture) => layoutStructure(f.nodes, f.edges, { aspect: ASPECT })
/** Everything drawn: cards, groups, lines and labels. */
const extent = (f: LayoutFixture, r: LayoutResult) => {
  let w = 0
  let h = 0
  for (const b of absoluteRects(f.nodes, r).rects.values()) { w = Math.max(w, b.x + b.w); h = Math.max(h, b.y + b.h) }
  for (const e of r.edges.values()) for (const p of e.points) { w = Math.max(w, p.x); h = Math.max(h, p.y) }
  return { w, h }
}
/** The scale the map opens at in the panel (16 px of padding, never above 1). */
const fit = (f: LayoutFixture, r: LayoutResult) => { const e = extent(f, r); return Math.min(1, (PANEL.w - 32) / e.w, (PANEL.h - 32) / e.h) }
const boxes = (r: LayoutResult, ids: string[]) => new Set(ids.map((id) => { const l = r.edges.get(id)!.label; return l ? `${l.x}:${l.y}` : "none" }))

describe("the checker itself", () => {
  const nodes: LayoutSpecNode[] = [{ id: "a", w: 100, h: 40 }, { id: "b", w: 100, h: 40 }, { id: "c", w: 100, h: 40 }, { id: "d", w: 100, h: 40 }, { id: "g", w: 0, h: 0, children: [{ id: "m", w: 100, h: 40 }] }]

  it("sees what the old layout did: a straight line through a card, a label on a card, labels on each other, a member on its header", () => {
    const edges = [{ id: "e1", from: "a", to: "c", label: { w: 40, h: 18 } }, { id: "e2", from: "a", to: "c", label: { w: 40, h: 18 } }]
    const r: LayoutResult = {
      nodes: new Map([["a", { x: 0, y: 0, w: 100, h: 40 }], ["b", { x: 200, y: 30, w: 100, h: 40 }], ["c", { x: 400, y: 80, w: 100, h: 40 }], ["d", { x: 400, y: 300, w: 100, h: 40 }], ["g", { x: 0, y: 200, w: 128, h: 80 }], ["m", { x: 14, y: 20, w: 100, h: 40 }]]),
      edges: new Map([
        ["e1", { points: [{ x: 100, y: 20 }, { x: 400, y: 100 }], label: { x: 230, y: 51, w: 40, h: 18 } }],
        ["e2", { points: [{ x: 100, y: 20 }, { x: 400, y: 100 }], label: { x: 240, y: 55, w: 40, h: 18 } }],
      ]),
    }
    const issues = checkLayout(nodes, edges, r)
    expect(issues.edgesThroughCards).toContain("e1 through b")
    expect(issues.diagonal).toContain("e1")
    expect(issues.labelOnCard).toContain("e1 on b")
    expect(issues.labelOnLabel).toContain("e2 on e1")
    expect(issues.membersOutside).toEqual(["m in g"])
  })

  it("sees what the first clean-up did: unrelated lines on one trunk, a label on a line it does not name, a label across a group's border, a line glued to a card", () => {
    const edges = [
      { id: "ac", from: "a", to: "c", label: { w: 40, h: 18, text: "x" } },
      { id: "bd", from: "b", to: "d", label: { w: 40, h: 18, text: "y" } },
    ]
    const r: LayoutResult = {
      nodes: new Map([["a", { x: 0, y: 0, w: 100, h: 40 }], ["b", { x: 0, y: 100, w: 100, h: 40 }], ["c", { x: 400, y: 0, w: 100, h: 40 }], ["d", { x: 400, y: 345, w: 100, h: 40 }], ["g", { x: 0, y: 200, w: 128, h: 100 }], ["m", { x: 14, y: 40, w: 100, h: 40 }]]),
      edges: new Map([
        // both run down the same line at x = 250; the label of `ac` sits on it, where `bd` runs too
        ["ac", { points: [{ x: 100, y: 20 }, { x: 250, y: 20 }, { x: 250, y: 60 }, { x: 300, y: 60 }, { x: 300, y: 20 }, { x: 400, y: 20 }], label: { x: 230, y: 30, w: 40, h: 18 } }],
        ["bd", { points: [{ x: 100, y: 120 }, { x: 250, y: 120 }, { x: 250, y: 30 }, { x: 395, y: 30 }, { x: 395, y: 340 }, { x: 400, y: 340 }, { x: 400, y: 365 }], label: { x: 110, y: 290, w: 40, h: 18 } }],
      ]),
    }
    const issues = checkLayout(nodes, edges, r)
    expect(issues.foreignShared.join()).toContain("ac with bd")
    expect(issues.labelOnLine).toContain("label of ac on bd")
    expect(issues.labelOnGroup).toContain("bd on g")
    expect(issues.hugging.join()).toContain("bd by c")
  })

  it("reserves more than the drawn header above the members: a card travels toward it with the pointer", () => {
    expect(GROUP_HEADER - DRAWN_HEADER).toBeGreaterThanOrEqual(14)
  })
})

const MAPS = [
  ["small", smallMap],
  ["medium", mediumMap],
  ["screenshot", screenshotMap],
  ["folded", foldedMap],
  ["schema", schemaMap],
  ["shop (4 open groups in a circle, long labels)", () => shopMap()],
  ["shop, 3 levels", () => shopMap(true)],
  ["one group of 26 members", () => wideGroupMap()],
  ["large (120 cards)", () => largeMap(120)],
  ["large (380 cards)", () => largeMap(380)],
] as const

describe.each(MAPS)("layout geometry: %s", (_name, make) => {
  const f = make()
  const r = lay(f)

  it("cards apart, members under their header, lines around the cards, every bundle on its own lane, labels free and all there", () => {
    const issues = checkLayout(f.nodes, f.edges, r)
    expect(report(issues)).toBe("")
    expect(issueCount(issues)).toBe(0)
    const count = (list: readonly LayoutSpecNode[]): number => list.reduce((n, node) => n + 1 + count(node.children ?? []), 0)
    expect(r.nodes.size).toBe(count(f.nodes))
    expect(r.edges.size).toBe(f.edges.length)
  })

  it("the members of a group keep their order, top to bottom and column by column", () => {
    const { rects } = absoluteRects(f.nodes, r)
    const walk = (list: readonly LayoutSpecNode[]) => {
      for (const node of list) {
        const kids = node.children ?? []
        for (let i = 1; i < kids.length; i++) {
          const a = rects.get(kids[i - 1]!.id)!
          const b = rects.get(kids[i]!.id)!
          expect(b.x > a.x + a.w || (Math.abs(b.x - a.x) < 30 && b.y >= a.y + a.h), `${kids[i - 1]!.id} then ${kids[i]!.id}`).toBe(true)
        }
        walk(kids)
      }
    }
    walk(f.nodes)
  })

  it("is the same every time", () => {
    const again = lay(make())
    expect([...again.nodes]).toEqual([...r.nodes])
    expect([...again.edges]).toEqual([...r.edges])
  })
})

describe("layout shape", () => {
  it.each(MAPS.filter(([name]) => name !== "small"))("%s fills the panel's shape instead of one tall column or one thin strip", (_name, make) => {
    const f = make()
    const e = extent(f, lay(f))
    expect(e.w / e.h, `${Math.round(e.w)}x${Math.round(e.h)}`).toBeGreaterThan(ASPECT / 1.8)
    expect(e.w / e.h, `${Math.round(e.w)}x${Math.round(e.h)}`).toBeLessThan(ASPECT * 1.8)
  })

  it("opens readable: the owner's map and the folded project near full size", () => {
    expect(fit(screenshotMap(), lay(screenshotMap()))).toBeGreaterThanOrEqual(0.75)
    expect(fit(foldedMap(), lay(foldedMap()))).toBeGreaterThanOrEqual(0.9)
    expect(fit(mediumMap(), lay(mediumMap()))).toBeGreaterThanOrEqual(0.7)
    expect(fit(schemaMap(), lay(schemaMap()))).toBeGreaterThanOrEqual(0.75)
  })

  it("without a wanted shape the forty folded groups are one column (what the wrapping is for)", () => {
    const f = foldedMap()
    const e = extent(f, layoutStructure(f.nodes, f.edges))
    expect(e.w / e.h).toBeLessThan(0.4)
    const xs = new Set(f.nodes.filter((n) => n.id !== "data").map((n) => lay(f).nodes.get(n.id)!.x))
    expect(xs.size).toBeGreaterThanOrEqual(3)
  })

  it("reads left to right: a card stands to the left of what it leads to, unless the two call each other in a circle", () => {
    for (const f of [smallMap(), screenshotMap(), foldedMap(), largeMap(120), mediumMap()]) {
      const { rects } = absoluteRects(f.nodes, lay(f))
      const forward = f.edges.filter((e) => rects.get(e.from)!.x < rects.get(e.to)!.x).length
      // (the medium map has one call between two members of a group: they stand one over the other)
      expect(forward / f.edges.length, f.name).toBeGreaterThanOrEqual(f.name === "medium" ? 0.95 : 1)
    }
    // the four groups of the shop call each other in a circle: they share a rank, most lines still run to the right
    const shop = shopMap()
    const { rects } = absoluteRects(shop.nodes, lay(shop))
    expect(shop.edges.filter((e) => rects.get(e.from)!.x < rects.get(e.to)!.x).length / shop.edges.length).toBeGreaterThan(0.7)
    for (const app of ["app:web", "app:adm", "app:bot"]) expect(rects.get(app)!.x).toBe(0)
  })

  it("the cards of one column share their left edge", () => {
    const f = screenshotMap()
    const { rects, containers } = absoluteRects(f.nodes, lay(f))
    const linked = new Set(f.edges.flatMap((e) => [e.from, e.to]))
    const xs = new Set([...rects].filter(([id]) => linked.has(id) && !containers.has(id)).map(([, r]) => r.x))
    expect(xs.size).toBe(5)
  })
})

describe("bundles and labels", () => {
  const f = screenshotMap()
  const r = lay(f)
  const into = (to: string, text: string) => f.edges.filter((e) => e.to === to && f.text[e.id] === text).map((e) => e.id)
  const outOf = (from: string, text: string) => f.edges.filter((e) => e.from === from && f.text[e.id] === text).map((e) => e.id)
  const end = (id: string) => { const p = r.edges.get(id)!.points; const q = p[p.length - 1]!; return `${q.x}:${q.y}` }
  const start = (id: string) => { const q = r.edges.get(id)!.points[0]!; return `${q.x}:${q.y}` }

  it("lines that say the same into one card arrive as one trunk with one label right at the card", () => {
    const changes = into("f:gminer", "меняет")
    expect(changes.length).toBeGreaterThanOrEqual(8)
    expect(new Set(changes.map(end)).size).toBe(1)
    for (const id of changes) { const p = r.edges.get(id)!.points; const n = p.length; expect(p[n - 1]!.y).toBe(p[n - 2]!.y); expect(p[n - 2]!.x).toBeLessThan(p[n - 1]!.x) }
    expect(boxes(r, changes).size).toBe(1)
    const label = r.edges.get(changes[0]!)!.label!
    const card = absoluteRects(f.nodes, r).rects.get("f:gminer")!
    expect(card.x - (label.x + label.w)).toBeLessThanOrEqual(12)
    expect(label.y + label.h / 2).toBe(Number(end(changes[0]!).split(":")[1]))
  })

  it("what says something else into the same card comes in on a port of its own, with its own label", () => {
    const reads = into("f:gminer", "читает")
    expect(reads).toHaveLength(1)
    expect(end(reads[0]!)).not.toBe(end(into("f:gminer", "меняет")[0]!))
    expect(boxes(r, reads)).not.toEqual(boxes(r, into("f:gminer", "меняет")))
  })

  it("lines that say the same out of one card leave as one trunk with one label: «вызывает» once, not three times", () => {
    const calls = outOf("app", "вызывает")
    expect(calls.length).toBeGreaterThanOrEqual(6)
    expect(new Set(calls.map(start)).size).toBe(1)
    expect(boxes(r, calls).size).toBe(1)
    // every text is drawn once per card it belongs to: no stack of the same word
    const drawn = new Map<string, number>()
    for (const e of f.edges) { const l = r.edges.get(e.id)!.label!; drawn.set(`${f.text[e.id]}@${l.x}:${l.y}`, 1) }
    expect(drawn.size).toBeLessThanOrEqual(15)
  })

  it("a long label stands in two lines and is placed, not dropped", () => {
    const box = labelBox("подтверждает оплату и меняет статус")
    expect(box.text).toBe("подтверждает оплату\nи меняет статус")
    expect(box.h).toBe(32)
    expect(labelBox("меняет")).toEqual({ text: "меняет", w: 54, h: 18 })
    const shop = shopMap()
    const laid = lay(shop)
    for (const e of shop.edges) expect(laid.edges.get(e.id)!.label, e.id).toBeDefined()
  })

  it("an edge whose label has no text of its own still gets its own box", () => {
    const nodes = [{ id: "a", w: 210, h: 46 }, { id: "b", w: 210, h: 46 }, { id: "c", w: 210, h: 46 }]
    const edges = [{ id: "ab", from: "a", to: "b", label: { w: 60, h: 18 } }, { id: "ac", from: "a", to: "c", label: { w: 60, h: 18 } }]
    const laid = layoutStructure(nodes, edges, { aspect: ASPECT })
    expect(issueCount(checkLayout(nodes, edges, laid))).toBe(0)
    expect(laid.edges.get("ab")!.label).not.toEqual(laid.edges.get("ac")!.label)
  })
})

describe("the parts of a map", () => {
  it("the cards nothing is linked to stand together as one block, apart from the linked part", () => {
    const f = screenshotMap()
    const { rects } = absoluteRects(f.nodes, lay(f))
    const linkedIds = new Set(f.edges.flatMap((e) => [e.from, e.to]))
    const plans = f.nodes.filter((n) => n.id.startsWith("plan:")).map((n) => rects.get(n.id)!)
    const linked = f.nodes.filter((n) => linkedIds.has(n.id) || n.children).map((n) => rects.get(n.id)!)
    const below = Math.min(...plans.map((p) => p.y)) >= Math.max(...linked.map((p) => p.y + p.h))
    const right = Math.min(...plans.map((p) => p.x)) >= Math.max(...linked.map((p) => p.x + p.w))
    expect(below || right).toBe(true)
    expect(new Set(plans.map((p) => p.y)).size).toBe(1)
  })

  it("open groups nothing outside is linked to stand side by side in that block, with the lines between their members", () => {
    const f = mediumMap()
    const r = lay(f)
    const { rects } = absoluteRects(f.nodes, r)
    const alone = rects.get("g:alone")!
    const inner = rects.get("g:inner")!
    expect(alone.y).toBe(inner.y)
    const linked = f.nodes.filter((n) => !["g:alone", "g:inner"].includes(n.id)).map((n) => rects.get(n.id)!)
    expect(alone.y).toBeGreaterThanOrEqual(Math.max(...linked.map((p) => p.y + p.h)))
    expect(r.edges.get("ep:imp:0->ep:imp:1")!.points.length).toBeGreaterThanOrEqual(4)
  })

  it("an open group too tall for the panel stands in several columns, and its lines pass between its members", () => {
    const f = wideGroupMap()
    const r = lay(f)
    const { rects } = absoluteRects(f.nodes, r)
    const members = f.nodes.find((n) => n.id === "g:api")!.children!.map((m) => rects.get(m.id)!)
    expect(new Set(members.map((m) => m.x)).size).toBeGreaterThanOrEqual(3)
    const group = rects.get("g:api")!
    expect(group.w / group.h).toBeGreaterThan(1)
    // no line of a member leaves the group through its bottom to come back in
    const lowest = Math.max(...[...r.edges.values()].flatMap((e) => e.points.map((p) => p.y)))
    expect(lowest).toBeLessThanOrEqual(group.y + group.h)
  })

  it("a map of hundreds of cards is laid out and routed quickly", () => {
    const f = largeMap(380)
    const started = performance.now()
    const r = lay(f)
    const ms = performance.now() - started
    console.info(`layout: ${f.nodes.length} top-level nodes, ${f.edges.length} edges, ${ms.toFixed(0)} ms`)
    expect(r.edges.size).toBe(f.edges.length)
    expect(ms).toBeLessThan(2500)
  })
})
