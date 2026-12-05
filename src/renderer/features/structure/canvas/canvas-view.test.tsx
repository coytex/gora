// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { CanvasView } from "./canvas-view"
import { registerCanvasKind, resetCanvasKindsForTests, type NodeCardProps } from "./kinds"
import type { CanvasModel } from "./model"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeAll(() => {
  class RO { observe() {} unobserve() {} disconnect() {} }
  vi.stubGlobal("ResizeObserver", RO)
  vi.stubGlobal("DOMMatrixReadOnly", class { m22 = 1; constructor(_t?: string) {} })
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, value: 800 })
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, value: 600 })
})

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
  resetCanvasKindsForTests()
})

const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const all = (id: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`))

async function mount(model: CanvasModel, props: Partial<React.ComponentProps<typeof CanvasView>> = {}) {
  const onSelect = vi.fn()
  const onToggleGroup = vi.fn()
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<CanvasView model={model} selectedId={null} onSelect={onSelect} onToggleGroup={onToggleGroup} {...props} />))
  await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
  return { onSelect, onToggleGroup }
}

const model: CanvasModel = {
  nodes: [
    { id: "screen:orders", title: "Orders", subtitle: "/orders", kind: "screen", status: "ok", group: "web", badge: "3/4" },
    { id: "screen:order", title: "Order", subtitle: "/orders/:id", kind: "screen", status: "planned", group: "web" },
    { id: "endpoint:GET /orders", title: "GET /orders", kind: "request" },
    { id: "table:orders", title: "orders", subtitle: "table", kind: "table" },
    { id: "code:file", title: "page.tsx", kind: "file", selectable: false },
  ],
  groups: [{ id: "web", title: "Web app", collapsed: false, countLabel: "2 screens" }],
  edges: [
    { from: "screen:orders", to: "screen:order", label: "open order" },
    { from: "screen:orders", to: "endpoint:GET /orders", label: "reads", weak: true },
    { from: "endpoint:GET /orders", to: "table:orders", label: "reads", tone: "accent" },
  ],
}

describe("CanvasView", () => {
  it("draws nodes, an open group frame with its title and count, and the labelled edges of a neutral model", async () => {
    await mount(model)
    expect(all("structure-map-node").map((n) => n.dataset.key).sort()).toEqual(["code:file", "endpoint:GET /orders", "screen:order", "screen:orders", "table:orders"])
    expect(all("structure-map-group-open")).toHaveLength(1)
    expect(q("structure-map-group-open")!.textContent).toContain("Web app")
    expect(q("structure-map-group-count")!.textContent).toBe("2 screens")
    const edges = q("structure-graph-edges")!
    expect(edges.textContent).toContain("open order")
    expect(edges.textContent).toContain("reads")
    // a weak edge is dashed, an accent one is the brand blue
    const lines = Array.from(edges.querySelectorAll<SVGPathElement>('[data-part="line"]'))
    expect(lines.filter((l) => l.getAttribute("stroke-dasharray")).length).toBe(1)
    expect(Array.from(edges.querySelectorAll('[data-part="head"]')).some((h) => h.getAttribute("fill") === "#0034FF")).toBe(true)
  })

  it("draws a table as a cylinder, a badge and the subtitle and status on a plain card", async () => {
    await mount(model)
    expect(all("structure-look-cylinder")).toHaveLength(1)
    const card = document.querySelector<HTMLElement>('[data-key="screen:orders"]')!
    expect(card.textContent).toContain("/orders")
    expect(card.textContent).toContain("3/4")
    expect(document.querySelector<HTMLElement>('[data-key="screen:order"]')!.dataset.status).toBe("planned")
  })

  it("reports a click on a selectable card, not on one that is not", async () => {
    const { onSelect } = await mount(model)
    await act(async () => void document.querySelector<HTMLElement>('[data-key="screen:order"]')!.click())
    expect(onSelect).toHaveBeenCalledWith("screen:order")
    await act(async () => void document.querySelector<HTMLElement>('[data-key="code:file"]')!.click())
    expect(onSelect).toHaveBeenCalledTimes(1)
  })

  it("leaves folding to the owner: a click on the group frame asks to toggle it", async () => {
    const { onToggleGroup } = await mount(model)
    await act(async () => void q("structure-map-group-open")!.click())
    expect(onToggleGroup).toHaveBeenCalledWith("web")
  })

  it("draws a folded group as one card with its count", async () => {
    const folded: CanvasModel = { nodes: [{ id: "x", title: "x", kind: "request" }], groups: [{ id: "web", title: "Web app", collapsed: true, countLabel: "2 screens" }], edges: [{ from: "web", to: "x", label: "reads" }] }
    await mount(folded)
    expect(all("structure-map-group")).toHaveLength(1)
    expect(q("structure-map-group")!.textContent).toContain("Web app")
    expect(q("structure-map-group-count")!.textContent).toBe("2 screens")
    expect(all("structure-map-group-open")).toHaveLength(0)
  })

  it("draws a kind with the renderer that was registered for it, at its size", async () => {
    function ScreenCard({ node, w, h, onClick }: NodeCardProps) {
      return <button type="button" data-testid="screen-card" data-w={w} data-h={h} onClick={onClick}>{node.title}</button>
    }
    registerCanvasKind("screen", { node: ScreenCard, size: { w: 220, h: 150 } })
    await mount(model)
    const cards = all("screen-card")
    expect(cards.map((c) => c.textContent).sort()).toEqual(["Order", "Orders"])
    expect(cards[0]!.dataset.w).toBe("220")
    expect(cards[0]!.dataset.h).toBe("150")
    // the other kinds keep the plain card
    expect(all("structure-map-node")).toHaveLength(3)
  })

  it("is busy when the model says it is large: a grid, and no weak line until a card is looked at", async () => {
    await mount({ ...model, edges: model.edges.map((e) => ({ ...e, weak: true })), large: true })
    expect(q("structure-map")!.dataset.busy).toBe("true")
    expect(all("structure-graph-edge")).toHaveLength(0)
  })

  it("says a merged line with describeEdge", async () => {
    const m: CanvasModel = {
      nodes: [{ id: "a", title: "a", kind: "x" }, { id: "b", title: "b", kind: "x" }],
      edges: [{ from: "a", to: "b", relations: ["reads"], count: 3 }],
    }
    await mount(m, { describeEdge: (s) => `${s.relations.join("+")} x${s.count}` })
    expect(q("structure-graph-edges")!.textContent).toContain("reads x3")
  })

  it("lights the path through the focused ids and dims the rest", async () => {
    await mount(model, { focus: ["endpoint:GET /orders"] })
    const dim = (key: string) => document.querySelector<HTMLElement>(`[data-key="${key}"]`)!.className.includes("gora-dim")
    expect(dim("table:orders")).toBe(false)
    expect(dim("screen:orders")).toBe(false)
    expect(dim("code:file")).toBe(true)
  })

  it("lets the layer put its own buttons in the strip over the drawing", async () => {
    await mount(model, { children: ({ narrow }) => <button type="button" data-testid="strip-button" data-narrow={String(narrow)}>go</button> })
    expect(q("strip-button")).not.toBeNull()
  })
})
