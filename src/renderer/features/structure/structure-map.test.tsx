// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { UnitView } from "../../../shared/structure"
import { item, sampleItems, sampleUnits, sampleWire, unitItems } from "./structure-fixtures"

const h = vi.hoisted(() => ({ wire: null as unknown, processes: [] as unknown[] }))
vi.mock("../../lib/trpc", () => ({
  trpc: {
    structure: {
      map: { useQuery: () => ({ data: h.wire, isLoading: false }) },
      processes: { useQuery: () => ({ data: h.processes, isLoading: false }) },
    },
  },
}))

import { PLANE_SHIFT, shiftOf, writeDepthPref } from "./canvas/depth"
import { StructureMap } from "./structure-map"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeAll(() => {
  class RO { observe() {} unobserve() {} disconnect() {} }
  vi.stubGlobal("ResizeObserver", RO)
  vi.stubGlobal("DOMMatrixReadOnly", class { m22 = 1; constructor(_t?: string) {} })
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, value: 800 })
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, value: 600 })
})
beforeEach(() => {
  h.wire = sampleWire()
  h.processes = []
})

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})
async function mount(items = sampleItems(), props: { focusProcessId?: string | null; units?: UnitView[] } = {}) {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<StructureMap items={items} projectId="p1" selectedKey={null} onSelect={onSelect} {...props} />))
  await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
}
const onSelect = vi.fn()
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const all = (id: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`))
const click = async (el: Element | null) => { expect(el).not.toBeNull(); await act(async () => void (el as HTMLElement).click()) }

describe("StructureMap", () => {
  it("opens expanded for a small structure: containers with their members, labelled edges, no pill row", async () => {
    await mount()
    expect(all("structure-map-node").map((n) => n.dataset.key)).toEqual(expect.arrayContaining(["endpoint:POST /orders", "table:orders", "module:services/orders", "app:web"]))
    expect(all("structure-map-group-open").length).toBe(2)
    expect(q("structure-map-groups")).toBeNull()
    expect(q("structure-graph-edges")!.textContent).toContain("меняет")
    expect(q("structure-graph-edges")!.textContent).toContain("обращается")
  })

  it("folds the groups of a big structure and expands one on click", async () => {
    const many = Array.from({ length: 20 }, (_, i) => item(`table:t${i}`, { name: `t${i}`, resource: i % 2 ? "even" : "odd" }))
    h.wire = { nodes: many.map((m) => ({ key: m.key, kind: "table", label: m.name, group: m.resource ?? "" })), edges: [] }
    await mount(many)
    expect(all("structure-map-group")).toHaveLength(0) // tables are never grouped; they all stand as nodes
    h.wire = { nodes: [...Array.from({ length: 20 }, (_, i) => ({ key: `endpoint:GET /e${i}`, kind: "endpoint" as const, label: `e${i}`, group: i % 2 ? "even" : "odd" }))], edges: [] }
    await act(async () => root?.unmount())
    const eps = Array.from({ length: 20 }, (_, i) => item(`endpoint:GET /e${i}`, { method: "GET", path: `/e${i}`, resource: i % 2 ? "even" : "odd" }))
    await mount(eps)
    expect(all("structure-map-group")).toHaveLength(2)
    expect(all("structure-map-node")).toHaveLength(0)
    await click(q("structure-map-group"))
    expect(all("structure-map-node").length).toBeGreaterThan(0)
    expect(all("structure-map-group-open")).toHaveLength(1)
  })

  it("a node shows the plain title first and the technical label small; no status chip", async () => {
    const items = sampleItems().map((i) => (i.key === "endpoint:POST /orders" ? { ...i, summary: "Принять заказ" } : i))
    await mount(items)
    const node = document.querySelector('[data-key="endpoint:POST /orders"]')!
    expect(node.textContent).toContain("Принять заказ")
    expect(node.textContent).toContain("POST /orders")
    expect(document.querySelector('[data-testid="structure-status-chip"]')).toBeNull()
  })

  it("a click on a node selects it and dims everything off its path to 55%", async () => {
    await mount()
    await click(document.querySelector('[data-key="service:payments"]'))
    expect(onSelect).toHaveBeenCalledWith("service:payments")
    const dimmed = all("structure-map-node").filter((n) => n.className.includes("opacity-[0.55]")).map((n) => n.dataset.key)
    // payments: back along its path to the endpoint and the app, the rest of the map fades
    expect(dimmed).toContain("table:orders")
    expect(dimmed).toContain("endpoint:GET /orders")
    expect(dimmed).not.toContain("endpoint:POST /orders")
    expect(dimmed).not.toContain("module:services/payments")
    expect(dimmed).not.toContain("app:web")
    // the background clears the focus
    await act(async () => { document.querySelector<HTMLElement>(".react-flow__pane")!.click() })
    expect(all("structure-map-node").some((n) => n.className.includes("opacity-[0.55]"))).toBe(false)
  })

  it("explains itself in words: icon corner controls with tooltips, no legend popover and no depth switch to learn", async () => {
    await mount()
    expect(q("structure-map-legend-button")).toBeNull()
    // a folded part is one tile: no node type the canvas library draws a box of its own for
    expect(document.querySelector(".react-flow__node-group, .react-flow__node-default, .react-flow__node-input, .react-flow__node-output")).toBeNull()
    expect(q("structure-map-depth-button")).toBeNull()
    expect(q("structure-map-process-button")!.textContent).toBe("")
    expect(q("structure-map-process-button")!.title).toBe("Путь процесса")
    expect(q("structure-map-files-button")!.textContent).toBe("")
    expect(q("structure-map-files-button")!.title).toBe("Файлы кода")
  })

  it("marks only deviations: a node that works, or was found in code, carries no dot; a group says what it counts", async () => {
    await mount()
    // «found in code» is a working card, not something that needs attention
    expect(document.querySelector<HTMLElement>('[data-key="service:payments"]')!.dataset.status).toBe("ok")
    expect(document.querySelector('[data-key="service:payments"] .rounded-full')).toBeNull()
    expect(document.querySelector('[data-key="endpoint:POST /orders"] .rounded-full')).toBeNull()
    expect(document.querySelector('[data-key="endpoint:GET /orders"] .rounded-full')).not.toBeNull()
    const counts = all("structure-map-group-count").map((c) => c.textContent)
    expect(counts.length).toBeGreaterThan(0)
    for (const text of counts) expect(text).toMatch(/действи|таблиц|файл/)
    expect(q("structure-map")!.textContent).not.toMatch(/шт\.|связей:/)
  })

  it("the process filter is a labelled button that opens a list; the chosen process shows as a chip with ×, and highlights its path", async () => {
    h.processes = [{ id: "orders", name: "Оформление заказа", hidden: false, ownerStatus: "ok", endpoints: [{ key: "endpoint:POST /orders" }] }]
    await mount()
    expect(q("structure-map-process-chip")).toBeNull()
    await click(q("structure-map-process-button"))
    await click(q("structure-map-process-item"))
    expect(q("structure-map-process-chip")!.textContent).toContain("Оформление заказа")
    const dimmed = all("structure-map-node").filter((n) => n.className.includes("opacity-[0.55]")).map((n) => n.dataset.key)
    expect(dimmed).toContain("endpoint:GET /orders")
    expect(dimmed).not.toContain("table:orders")
    await click(q("structure-map-process-chip")!.querySelector("button"))
    expect(q("structure-map-process-chip")).toBeNull()
    expect(all("structure-map-node").some((n) => n.className.includes("opacity-[0.55]"))).toBe(false)
  })

  it("a process passed in from outside is focused from the start", async () => {
    h.processes = [{ id: "orders", name: "Оформление заказа", hidden: false, ownerStatus: "ok", endpoints: [{ key: "endpoint:POST /orders" }] }]
    await mount(sampleItems(), { focusProcessId: "orders" })
    expect(q("structure-map-process-chip")).not.toBeNull()
  })

  it("works without a code graph: the plan's own items and draft links still show", async () => {
    h.wire = { nodes: [], edges: [] }
    await mount()
    expect(all("structure-map-node").length).toBeGreaterThan(0)
    expect(q("structure-graph-edges")!.textContent).toContain("читает")
  })

  it("a one-backend project has no service containers", async () => {
    await mount()
    expect(all("structure-map-unit-open")).toHaveLength(0)
    expect(all("structure-map-unit")).toHaveLength(0)
    expect(all("structure-map-group-open").length).toBe(2)
  })

  it("several own services: a container per service with its groups inside, outside services outside, a dashed line for a likely link", async () => {
    h.wire = { nodes: [], edges: [] }
    await mount(unitItems(), { units: sampleUnits() })
    expect(all("structure-map-unit-open").map((u) => u.dataset.unit)).toEqual(["api", "billing", "worker"])
    expect(all("structure-map-unit-open")[0]!.textContent).toContain("api")
    // the service nothing was read from is a quiet folded box
    expect(all("structure-map-unit").map((u) => u.dataset.unit)).toEqual(["reports"])
    expect(all("structure-map-unit")[0]!.textContent).toContain("стек не распознан")
    expect(all("structure-map-group-open")).toHaveLength(1)
    const keys = all("structure-map-node").map((n) => n.dataset.key)
    expect(keys).toEqual(expect.arrayContaining(["endpoint:api:GET /health", "endpoint:billing:GET /health", "service:stripe", "table:worker:jobs"]))
    const line = (id: string) => document.querySelector(`[data-edge="${id}"] path`)
    expect(line("unit:api>unit:billing")!.getAttribute("stroke-dasharray")).toBe("1.5 5")
    expect(line("unit:api>unit:worker")!.getAttribute("stroke-dasharray")).toBeNull()
    expect(line("endpoint:api:POST /orders>endpoint:billing:POST /charge")).not.toBeNull()
    expect(q("structure-graph-edges")!.textContent).toContain("публикует")
    // a service folds like a group does
    await click(document.querySelector('[data-testid="structure-map-unit-open"][data-unit="billing"] button'))
    expect(all("structure-map-unit").map((u) => u.dataset.unit)).toEqual(["billing", "reports"])
    expect(all("structure-map-node").map((n) => n.dataset.key)).not.toContain("endpoint:billing:GET /health")
    expect(line("unit:billing>service:stripe")).not.toBeNull()
    await click(document.querySelector('[data-testid="structure-map-unit"][data-unit="billing"]'))
    expect(all("structure-map-node").map((n) => n.dataset.key)).toContain("endpoint:billing:GET /health")
  })

  const planeEl = (el: Element | null) => el!.closest<HTMLElement>(".gora-plane")!
  const planeOfKey = (key: string) => planeEl(document.querySelector(`[data-key="${key}"]`))

  it("depth: every node stands on the plane of its role and travels by that plane's shift", async () => {
    await mount()
    expect(q("structure-graph")!.dataset.depth).toBe("on")
    expect(planeOfKey("app:web").dataset.plane).toBe("client")
    expect(planeOfKey("endpoint:POST /orders").dataset.plane).toBe("api")
    expect(planeOfKey("module:services/orders").dataset.plane).toBe("api")
    expect(planeOfKey("table:orders").dataset.plane).toBe("data")
    expect(planeOfKey("service:payments").dataset.plane).toBe("outside")
    expect(planeEl(q("structure-map-group-open")).dataset.plane).toBe("floor")
    expect(planeOfKey("app:web").style.getPropertyValue("--plane-shift")).toBe(String(PLANE_SHIFT.client))
    expect(planeEl(q("structure-map-group-open")).style.getPropertyValue("--plane-shift")).toBe("0")
  })

  it("depth: each end of an edge takes the shift of the plane its card is on", async () => {
    await mount()
    const shiftOfNode = new Map(all("structure-map-node").map((n) => [n.dataset.key!, planeEl(n).style.getPropertyValue("--plane-shift")]))
    const edges = all("structure-graph-edge").filter((e) => shiftOfNode.has(e.dataset.edge!.split(">")[0]!) && shiftOfNode.has(e.dataset.edge!.split(">")[1]!))
    expect(edges.length).toBeGreaterThan(0)
    for (const e of edges) {
      const [from, to] = e.dataset.edge!.split(">") as [string, string]
      expect(e.dataset.fromShift).toBe(shiftOfNode.get(from))
      expect(e.dataset.toShift).toBe(shiftOfNode.get(to))
    }
    // some edge crosses planes: its ends move by different amounts
    expect(edges.some((e) => e.dataset.fromShift !== e.dataset.toShift)).toBe(true)
  })

  it("depth: a picked card lifts off its plane and the rest steps back; the background puts it down", async () => {
    await mount()
    await click(document.querySelector('[data-key="service:payments"]'))
    expect(planeOfKey("service:payments").dataset.lift).toBe("true")
    expect(planeOfKey("service:payments").style.getPropertyValue("--plane-shift")).toBe(String(shiftOf("outside", true)))
    expect(planeOfKey("table:orders").dataset.lift).toBeUndefined()
    expect(q("structure-graph")!.dataset.depthFocus).toBe("pinned")
    await act(async () => { document.querySelector<HTMLElement>(".react-flow__pane")!.click() })
    expect(planeOfKey("service:payments").dataset.lift).toBeUndefined()
    expect(q("structure-graph")!.dataset.depthFocus).toBeUndefined()
  })

  it("depth: the pointer moves the planes against it, the edges follow their cards, and all of it comes back to rest", async () => {
    await mount()
    const graph = q("structure-graph")!
    graph.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}) })
    const crossing = all("structure-graph-edge").find((e) => e.dataset.fromShift !== e.dataset.toShift)!
    const line = crossing.querySelector('[data-part="line"]')!
    const rest = line.getAttribute("d")
    const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 900)) })
    graph.dispatchEvent(new MouseEvent("pointermove", { clientX: 800, clientY: 300, bubbles: true }))
    await settle()
    // far right, vertically centred: a plane of shift 1 goes one px left
    expect(parseFloat(graph.style.getPropertyValue("--depth-x"))).toBeCloseTo(-1, 1)
    expect(parseFloat(graph.style.getPropertyValue("--depth-y"))).toBeCloseTo(0, 1)
    expect(line.getAttribute("d")).not.toBe(rest)
    graph.dispatchEvent(new MouseEvent("pointerleave"))
    await settle()
    expect(parseFloat(graph.style.getPropertyValue("--depth-x"))).toBeCloseTo(0, 1)
  })

  it("depth: always on, whatever an old device preference says", async () => {
    try {
      writeDepthPref(false)
      await mount()
      expect(q("structure-graph")!.dataset.depth).toBe("on")
    } finally {
      writeDepthPref(true)
    }
  })

  it("depth: reduced motion keeps the planes and shadows but nothing moves", async () => {
    const original = window.matchMedia
    window.matchMedia = ((query: string) => ({ matches: query.includes("reduce"), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
    try {
      await mount()
      expect(q("structure-graph")!.dataset.depth).toBe("on")
      expect(q("structure-graph")!.dataset.depthMotion).toBe("still")
      expect(planeOfKey("app:web").dataset.plane).toBe("client")
    } finally {
      window.matchMedia = original
    }
  })

  it("look: a table is a cylinder, other cards are plain boxes with the kind over the name, arrow heads are filled, labels sit on a chip", async () => {
    await mount()
    const table = document.querySelector<HTMLElement>('[data-key="table:orders"]')
    if (table) {
      expect(table.querySelector('[data-testid="structure-look-cylinder"]')).not.toBeNull()
      expect(table.className).not.toContain("border")
    }
    const service = document.querySelector<HTMLElement>('[data-key="service:payments"]')!
    expect(service.querySelector('[data-testid="structure-look-cylinder"]')).toBeNull()
    expect(service.className).toContain("rounded-md")
    expect(service.textContent).toContain("Сервис")
    const edge = document.querySelector('[data-testid="structure-graph-edge"]')!
    expect(edge.querySelector('[data-part="head"]')!.getAttribute("d")).toMatch(/Z$/)
    const chip = document.querySelector('[data-part="label"] rect')
    if (chip) expect(chip.getAttribute("fill")).toBe("hsl(var(--background))")
  })
})
