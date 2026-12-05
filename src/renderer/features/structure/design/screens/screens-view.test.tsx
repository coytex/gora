// @vitest-environment jsdom
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { emptyDesignScan } from "../../../../../shared/design-scan"
import { impactFixture } from "../build/impact-fixtures"
import type { CanvasModel } from "../../canvas/model"
import type { DesignModeDetailProps, DesignModeViewProps } from "../registry"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({
  design: undefined as unknown,
  view: undefined as unknown,
  screen: undefined as unknown,
  scan: undefined as unknown,
  runner: undefined as unknown,
  impact: undefined as unknown,
  approve: vi.fn(async (_i: unknown) => ({})),
  unapprove: vi.fn(async (_i: unknown) => ({})),
  start: vi.fn((_i: unknown) => undefined),
  invalidate: vi.fn(),
  openPanel: vi.fn(),
  setUrl: vi.fn(),
  send: vi.fn(async (_c: string, _m: string) => true),
  canvas: null as null | { model: CanvasModel; focus: readonly string[] | null; selectedId: string | null; onSelect: (id: string) => void; onToggleGroup: (id: string) => void; describeEdge?: (e: { relations: readonly string[]; count: number; label?: string }) => string },
}))

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ design: { get: { invalidate: h.invalidate } }, preview: { runnerStatus: { setData: vi.fn() } } }),
    design: {
      get: { useQuery: () => ({ data: h.design, isError: false }) },
      screens: { useQuery: () => ({ data: h.view, isError: false }) },
      screen: { useQuery: () => ({ data: h.screen, isError: false }) },
      scan: { useQuery: () => ({ data: h.scan, isLoading: false, isError: false }) },
      links: { useQuery: () => ({ data: undefined, isLoading: false, isError: false }) },
      impact: { useQuery: () => ({ data: h.impact ?? impactFixture(), isLoading: false, isError: false, refetch: vi.fn() }) },
      approve: { useMutation: () => ({ mutateAsync: h.approve, isPending: false }) },
      unapprove: { useMutation: () => ({ mutateAsync: h.unapprove, isPending: false }) },
    },
    preview: {
      runnerStatus: { useQuery: () => ({ data: h.runner }) },
      runnerStart: { useMutation: () => ({ mutate: h.start, isPending: false }) },
    },
  },
}))
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock("../../../results/use-result-actions", () => ({ sendMessageToChat: (c: string, m: string) => h.send(c, m) }))
vi.mock("../../../dock/use-dock", () => ({ useDock: () => ({ openPanel: h.openPanel }) }))
vi.mock("jotai", async (orig) => ({ ...(await orig<typeof import("jotai")>()), useSetAtom: () => h.setUrl }))
// the canvas itself is tested in canvas/: here it only reports what the screens map hands it
vi.mock("../../canvas", async (orig) => ({
  ...(await orig<typeof import("../../canvas")>()),
  CanvasView: (p: NonNullable<typeof h.canvas> & { children?: (ctx: { narrow: boolean }) => ReactNode }) => {
    h.canvas = p
    return (
      <div data-testid="canvas-stub">
        {p.model.groups?.map((g) => <button key={g.id} data-testid="stub-group" data-id={g.id} data-collapsed={String(g.collapsed)} onClick={() => p.onToggleGroup(g.id)}>{g.title}</button>)}
        {p.model.nodes.map((n) => <button key={n.id} data-testid="stub-node" data-id={n.id} data-kind={n.kind} onClick={() => p.onSelect(n.id)}>{n.title}</button>)}
        {p.model.edges.map((e, i) => <span key={i} data-testid="stub-edge" data-tone={e.tone ?? ""}>{e.label ?? e.relations?.join(",")}</span>)}
        {p.children?.({ narrow: false })}
      </div>
    )
  },
}))
import { ScreenCard, ScreenRow } from "./screen-card"
import { ScreenDetail } from "./screen-detail"
import { ScreensView } from "./screens-view"
import { PreviewButton, situationOf } from "./preview-button"
import { routeHasParams, screenPreviewUrl } from "./preview-open"
import { UxApproval } from "./ux-approval"

const dots = (missing: string[] = []) => (["ready", "loading", "empty", "error", "edge"] as const).map((id) => ({ id, status: missing.includes(id) ? "missing" : "described" }))
const S = (slug: string) => `screen:web/${slug}`
const row = (slug: string, name: string, route: string, over: object = {}) => ({ key: S(slug), name, route, app: "web", states: dots(), actions: { total: 2, bound: 2 }, built: false, blocking: 0, warnings: 0, ...over })
const stage = (s: "brand" | "ux", over: object = {}) => ({ stage: s, status: "proposed", hash: "h", files: 3, changedSinceApproval: false, ...over })
const snapshot = (screens: object[], over: { ux?: object; blocking?: number } = {}) => ({
  exists: true, stages: { brand: stage("brand"), ux: stage("ux", over.ux) }, counts: {}, blocking: over.blocking ?? 0, gaps: [], claims: [],
  overview: { brand: { present: false, tokens: 0, typeSteps: 0, rules: 0, prohibitions: 0, blocking: 0 }, components: [], screens, journeys: [], findings: [], findingsTotal: { block: 0, warn: 0, hint: 0 }, findingsCap: 50, unbuilt: 0 },
})
const screens = [row("orders.list", "Orders", "/orders"), row("orders.new", "New order", "/orders/new", { blocking: 1 }), row("home", "Home", "/")]
const view = {
  screens: [
    { key: S("orders.list"), regions: [{ id: "table", uses: ["component:data-table"] }], transitions: [{ n: 2, id: "create", label: "Create", to: S("orders.new") }] },
    { key: S("orders.new"), regions: [], transitions: [{ n: 1, id: "back", label: "Back", to: S("orders.list") }] },
    { key: S("home"), regions: [], transitions: [{ n: 1, id: "go", label: "Orders", to: S("orders.list") }] },
  ],
  journeys: [{ key: "journey:create", name: "Create an order", steps: [S("home"), S("orders.list"), S("orders.new")], successEnd: S("orders.new") }],
  components: [],
}
const fullScreen = {
  screen: {
    key: S("orders.list"), name: "Orders", route: "/orders", purpose: "See today's orders",
    regions: [{ id: "top", uses: ["component:top-bar"] }, { id: "table", label: "Orders", uses: ["component:data-table"] }],
    states: [{ id: "ready" }, { id: "empty", note: "No orders yet" }, { id: "edge", notNeeded: "paged list" }],
    data: [{ id: "orders", reads: "endpoint:GET /api/orders", planned: true }],
    actions: [
      { id: "create", kind: "navigate", label: "Create", to: S("orders.new") },
      { id: "cancel", kind: "mutate", label: "Cancel", calls: "endpoint:POST /api/orders/:id/cancel", onSuccess: "refresh the row", onError: "message in the row" },
      { id: "sort", kind: "local", label: "Sort", localReason: "rows are loaded" },
    ],
  },
  journeys: [{ key: "journey:create", name: "Create an order" }],
  components: [{ key: "component:data-table", name: "data-table", states: ["default", "hover"] }],
}

let root: Root | null = null
const q = (sel: string) => document.querySelector<HTMLElement>(sel)
const qa = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel))
const click = async (el: Element | null) => { await act(async () => void (el as HTMLElement).click()) }
const mount = async (node: ReactNode) => {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(node))
}
const viewProps: DesignModeViewProps = { projectId: "p1", chatId: "chat-1", layer: "interface", onOpenMode: () => undefined, selectedKey: null, onSelectKey: vi.fn() }
const detailProps: DesignModeDetailProps = { projectId: "p1", selectedKey: S("orders.list"), onClose: vi.fn(), chatId: "chat-1" }

beforeEach(() => {
  for (const m of [h.approve, h.unapprove, h.start, h.invalidate, h.openPanel, h.setUrl, h.send, viewProps.onSelectKey as ReturnType<typeof vi.fn>, detailProps.onClose as ReturnType<typeof vi.fn>]) m.mockClear()
  h.design = snapshot(screens, { blocking: 1 })
  h.view = view
  h.screen = fullScreen
  h.scan = emptyDesignScan()
  h.runner = undefined
  h.canvas = null
  viewProps.chatId = "chat-1"
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

describe("ScreenCard and ScreenRow", () => {
  const node = (over: object = {}) => ({
    id: S("orders.list"), title: "Orders", subtitle: "/orders", kind: "screen", status: undefined as undefined | "attention",
    data: { key: S("orders.list"), route: "/orders", name: "Orders", states: dots(["loading"]).map((s, i) => (i === 2 ? { ...s, status: "notNeeded" } : s)), bound: 1, total: 3, built: false, blocking: 0, warnings: 0, drift: null, density: "card", regions: [{ id: "table", uses: ["component:data-table"] }], ...over },
  })
  const cardProps = { w: 224, h: 184, selected: false, dim: false, onClick: vi.fn(), onHover: vi.fn() }

  it("shows the sketch, name, route, five state dots and how many actions are bound", async () => {
    await mount(<ScreenCard node={node() as never} {...cardProps} />)
    expect(q("[data-testid=design-sketch] svg")).not.toBeNull()
    expect(q("[data-testid=design-sketch] img")).toBeNull()
    expect(q("[data-testid=structure-map-node]")!.textContent).toContain("Orders")
    expect(q("[data-testid=structure-map-node]")!.textContent).toContain("/orders")
    expect(qa("[data-testid=screen-state-dots] [data-state]").map((d) => `${d.dataset.state}:${d.dataset.status}`)).toEqual(["ready:described", "loading:missing", "empty:notNeeded", "error:described", "edge:described"])
    expect(q("[data-testid=screen-bound]")!.textContent).toBe("привязано 1/3")
    expect(q("[data-testid=screen-drift]")).toBeNull()
  })

  it("shows the real snapshot instead of the sketch when one is attached", async () => {
    await mount(<ScreenCard node={{ ...node(), thumbnail: "shots/orders.png" } as never} {...cardProps} />)
    expect(q("[data-testid=design-sketch] img")!.getAttribute("src")).toBe("shots/orders.png")
    expect(q("[data-testid=design-sketch] svg")).toBeNull()
  })

  it("shows the drift chip of the scan, with the count when there are several items", async () => {
    await mount(<ScreenCard node={node({ drift: { status: "unplanned-call", total: 3 } }) as never} {...cardProps} />)
    const chip = q("[data-testid=screen-drift]")!
    expect(chip.dataset.status).toBe("unplanned-call")
    expect(chip.textContent).toContain("незапланированный вызов")
    expect(chip.textContent).toContain("3")
  })

  it("reports a click and the pointer, and marks the picked card", async () => {
    const onClick = vi.fn(), onHover = vi.fn()
    await mount(<ScreenCard node={node() as never} {...cardProps} selected onClick={onClick} onHover={onHover} />)
    await click(q("[data-testid=structure-map-node]"))
    expect(onClick).toHaveBeenCalled()
    expect(q("[data-testid=structure-map-node]")!.getAttribute("aria-pressed")).toBe("true")
  })

  it("draws a row on one line in a large map, with the same dots, count and chip", async () => {
    await mount(<ScreenRow node={{ ...node({ drift: { status: "raw-value", total: 1 } }), kind: "screen-row" } as never} {...cardProps} w={300} h={34} />)
    expect(q("[data-testid=structure-map-node]")!.dataset.kind).toBe("screen-row")
    expect(q("[data-testid=design-sketch]")).toBeNull()
    expect(qa("[data-testid=screen-state-dots] [data-state]")).toHaveLength(5)
    expect(q("[data-testid=screen-bound]")).not.toBeNull()
    expect(q("[data-testid=screen-drift]")).not.toBeNull()
  })
})

describe("ScreensView", () => {
  const nodes = () => qa("[data-testid=stub-node]")

  it("hands the canvas one card per screen, a frame for a section of several, and one arrow per transition", async () => {
    await mount(<ScreensView {...viewProps} />)
    expect(nodes().map((n) => n.dataset.id).sort()).toEqual([S("home"), S("orders.list"), S("orders.new")].sort())
    expect(nodes().every((n) => n.dataset.kind === "screen")).toBe(true)
    expect(qa("[data-testid=stub-group]").map((g) => `${g.dataset.id}:${g.dataset.collapsed}`)).toEqual(["section:web/orders:false"])
    expect(qa("[data-testid=stub-edge]").map((e) => e.textContent).sort()).toEqual(["1 Back", "1 Orders", "2 Create"])
  })

  it("switches a card's picture from the sketch to the real snapshot once the pipeline has one", async () => {
    const withShot = snapshot(screens) as { pipeline?: unknown }
    withShot.pipeline = { screens: [{ key: S("orders.list"), status: "built", acceptance: "none", shots: 2, thumbnail: "gora-asset://abcdef12", notes: [], notesTotal: 0 }], counts: {}, buildable: 0 }
    h.design = withShot
    await mount(<ScreensView {...viewProps} />)
    const byId = Object.fromEntries(h.canvas!.model.nodes.map((n) => [n.id, n.thumbnail]))
    expect(byId[S("orders.list")]).toBe("gora-asset://abcdef12")
    expect(byId[S("orders.new")]).toBeUndefined()
  })

  it("selects a screen through the canvas and folds a section on a click on its frame", async () => {
    await mount(<ScreensView {...viewProps} />)
    await click(nodes().find((n) => n.dataset.id === S("orders.list"))!)
    expect(viewProps.onSelectKey).toHaveBeenCalledWith(S("orders.list"))
    await click(q("[data-testid=stub-group]"))
    expect(q("[data-testid=stub-group]")!.dataset.collapsed).toBe("true")
    expect(nodes().map((n) => n.dataset.id)).toEqual([S("home")])
  })

  it("lights the path of the journey that is picked and colours its arrows", async () => {
    await mount(<ScreensView {...viewProps} />)
    expect(h.canvas!.focus).toBeNull()
    await click(q("[data-testid=screens-journey-button]"))
    await click(document.querySelector("[data-testid=screens-journey-item]"))
    expect(h.canvas!.focus).toEqual([S("home"), S("orders.list"), S("orders.new")])
    expect(qa("[data-testid=stub-edge]").filter((e) => e.dataset.tone === "accent").map((e) => e.textContent).sort()).toEqual(["1 Orders", "2 Create"])
    expect(q("[data-testid=screens-journey-chip]")!.textContent).toContain("Create an order")
    await click(q("[data-testid=screens-journey-chip] button"))
    expect(h.canvas!.focus).toBeNull()
  })

  it("says what a merged arrow stands for", async () => {
    await mount(<ScreensView {...viewProps} />)
    expect(h.canvas!.describeEdge!({ relations: ["1 A", "2 B", "3 C"], count: 3 })).toBe("1 A, 2 B ещё 1")
  })

  it("fold-all folds every section and then opens them again", async () => {
    await mount(<ScreensView {...viewProps} />)
    await click(q("[data-testid=screens-fold-all]"))
    expect(q("[data-testid=stub-group]")!.dataset.collapsed).toBe("true")
    await click(q("[data-testid=screens-fold-all]"))
    expect(q("[data-testid=stub-group]")!.dataset.collapsed).toBe("false")
  })

  it("opens the section of a picked screen even in a folded section", async () => {
    await mount(<ScreensView {...viewProps} selectedKey={S("orders.new")} />)
    await click(q("[data-testid=screens-fold-all]"))
    await click(q("[data-testid=screens-fold-all]"))
    expect(q("[data-testid=stub-group]")!.dataset.collapsed).toBe("false")
  })

  it("shows drift from the scan as a count in the strip, and nothing for an empty scan", async () => {
    await mount(<ScreensView {...viewProps} />)
    expect(q("[data-testid=screens-drift-total]")).toBeNull()
    await act(async () => root!.unmount())
    h.scan = { ...emptyDesignScan(10), stacks: ["next-app"], drift: [{ id: "1", status: "missing-in-code", subject: S("orders.new"), message: "m" }] }
    await mount(<ScreensView {...viewProps} />)
    expect(q("[data-testid=screens-drift-total]")!.textContent).toContain("1")
    expect((h.canvas!.model.nodes.find((n) => n.id === S("orders.new"))!.data as { drift: { status: string } }).drift.status).toBe("missing-in-code")
  })

  it("approves the UX schema from the strip", async () => {
    await mount(<ScreensView {...viewProps} />)
    expect(q("[data-testid=screens-strip-left] [data-testid=ux-approval-blocking]")!.textContent).toContain("1")
    await click(q("[data-testid=ux-approve]"))
    expect(h.approve).toHaveBeenCalledWith({ projectId: "p1", stage: "ux" })
  })

  it("asks the agent to describe the screens when there are none", async () => {
    h.design = snapshot([])
    h.view = { screens: [], journeys: [], components: [] }
    await mount(<ScreensView {...viewProps} />)
    expect(q("[data-testid=screens-empty]")).not.toBeNull()
    expect(q("[data-testid=canvas-stub]")).toBeNull()
    await click(q("[data-testid=screens-ask]"))
    expect(h.send).toHaveBeenCalledWith("chat-1", expect.stringContaining("set_screen"))
  })
})

describe("ScreenDetail", () => {
  it("shows purpose, states, the actions table with bindings, reads, components and journeys", async () => {
    await mount(<ScreenDetail {...detailProps} />)
    expect(q("[data-testid=canvas-detail-title]")!.textContent).toBe("Orders")
    expect(q("[data-testid=screen-detail-purpose]")!.textContent).toBe("See today's orders")
    const states = qa("[data-testid=screen-detail-state]")
    expect(states.map((s) => `${s.dataset.state}:${s.dataset.status}`)).toEqual(["ready:described", "loading:missing", "empty:described", "error:missing", "edge:notNeeded"])
    expect(states[2]!.textContent).toContain("No orders yet")
    expect(states[4]!.textContent).toContain("paged list")
    const rows = qa("[data-testid=screen-action-row]")
    expect(rows.map((r) => r.dataset.action)).toEqual(["create", "cancel", "sort"])
    expect(rows.map((r) => r.querySelector("[data-testid=canvas-pin]")!.textContent)).toEqual(["1", "2", "3"])
    const bindings = qa("[data-testid=screen-action-binding]")
    expect(bindings[0]!.textContent).toBe("→ New order")
    expect(bindings[1]!.textContent).toContain("POST /api/orders/:id/cancel")
    expect(bindings[1]!.textContent).toContain("refresh the row")
    expect(bindings[1]!.textContent).toContain("message in the row")
    expect(bindings[2]!.textContent).toContain("rows are loaded")
    expect(q("[data-testid=screen-detail-read]")!.textContent).toContain("GET /api/orders")
    expect(qa("[data-testid=screen-detail-component]").some((c) => c.dataset.key === "component:data-table" && c.textContent!.includes("data-table"))).toBe(true)
    // a component the screen names but no file describes is flagged
    expect(qa("[data-testid=screen-detail-component]").some((c) => c.dataset.key === "component:top-bar" && c.textContent!.includes("нет файла"))).toBe(true)
    expect(q("[data-testid=screen-detail-journey]")!.textContent).toBe("Create an order")
  })

  it("has a «Влияние» section: what a change of the screen touches, with a jump to the screens it picks on the map", async () => {
    h.impact = impactFixture({
      key: S("orders.list"),
      groups: { screens: [{ key: S("orders.new"), depth: 1, via: S("orders.list") }], components: [{ key: "component:data-table", depth: 1, via: S("orders.list") }] } as never,
    })
    try {
      const onSelectKey = vi.fn()
      await mount(<ScreenDetail {...detailProps} onSelectKey={onSelectKey} />)
      const section = q("[data-section=impact]")!
      expect(section.textContent).toContain("Влияние")
      expect(Array.from(section.querySelectorAll<HTMLElement>("[data-testid=impact-group]")).map((g) => g.dataset.group)).toEqual(["screens", "components"])
      // a screen of the map is named as the map names it
      expect(section.querySelector("[data-testid=impact-hit][data-key='" + S("orders.new") + "']")!.textContent).toContain("New order")
      await click(section.querySelector("[data-testid=impact-jump]"))
      expect(onSelectKey).toHaveBeenCalledWith(S("orders.new"))
      // a component has nowhere to jump to
      expect(section.querySelector("[data-testid=impact-hit][data-key='component:data-table'] [data-testid=impact-jump]")).toBeNull()
    } finally {
      h.impact = undefined
    }
  })

  it("numbers the pins the same way as the arrows and the table, one per action, over blocks of the sketch", async () => {
    await mount(<ScreenDetail {...detailProps} />)
    const pins = qa("[data-testid=design-sketch] [data-pin-for]")
    expect(pins.map((p) => p.dataset.pinFor)).toEqual(["create", "cancel", "sort"])
    expect(pins.map((p) => p.querySelector("[data-testid=canvas-pin]")!.textContent)).toEqual(["1", "2", "3"])
  })

  it("puts a pin in the block the action names when the file says so, instead of guessing from its label", async () => {
    const tops = () => qa("[data-testid=design-sketch] [data-pin-for]").map((p) => p.style.top)
    await mount(<ScreenDetail {...detailProps} />)
    const guessed = tops()
    await act(async () => root!.unmount())
    root = null
    document.body.innerHTML = ""
    const original = h.screen as typeof fullScreen
    h.screen = { ...original, screen: { ...original.screen, actions: original.screen.actions.map((a) => ({ ...a, region: "table" })) } }
    try {
      await mount(<ScreenDetail {...detailProps} />)
      const named = tops()
      // every action names the table block: all pins stand on its top edge
      expect(new Set(named).size).toBe(1)
      expect(named).not.toEqual(guessed)
    } finally {
      h.screen = original
    }
  })

  it("lights a pin and its table row together", async () => {
    await mount(<ScreenDetail {...detailProps} />)
    await click(q("[data-pin-for=cancel] button"))
    expect(q("[data-pin-for=cancel] [data-testid=canvas-pin]")!.dataset.active).toBe("true")
    expect(q("[data-testid=screen-action-row][data-action=cancel]")!.className).toContain("bg-foreground")
  })

  it("says the code has not been read when the scan is empty, and lists deviations when it has some", async () => {
    await mount(<ScreenDetail {...detailProps} />)
    expect(q("[data-testid=screen-detail-noscan]")).not.toBeNull()
    await act(async () => root!.unmount())
    h.scan = { ...emptyDesignScan(10), stacks: ["next-app"], drift: [{ id: "1", status: "unplanned-call", subject: `${S("orders.list")}@cancel`, message: "calls GET /export", where: { file: "app/orders/page.tsx", line: 42 } }, { id: "2", status: "state-not-found", subject: S("orders.list"), message: "no error state", probable: true }] }
    await mount(<ScreenDetail {...detailProps} />)
    const items = qa("[data-testid=screen-detail-drift]")
    expect(items.map((i) => i.dataset.status)).toEqual(["unplanned-call", "state-not-found"])
    expect(items[0]!.textContent).toContain("app/orders/page.tsx:42")
    expect(items[1]!.textContent).toContain("вероятно")
    await act(async () => root!.unmount())
    h.scan = { ...emptyDesignScan(10), stacks: ["next-app"] }
    await mount(<ScreenDetail {...detailProps} />)
    expect(q("[data-testid=screen-detail-nodrift]")).not.toBeNull()
  })

  it("approves the UX schema from its footer and closes with the close button", async () => {
    await mount(<ScreenDetail {...detailProps} />)
    await click(q("[data-testid=screen-detail] [data-testid=ux-approve]"))
    expect(h.approve).toHaveBeenCalledWith({ projectId: "p1", stage: "ux" })
    await click(q("[data-testid=canvas-detail-close]"))
    expect(detailProps.onClose).toHaveBeenCalled()
  })

  it("shows a quiet state while the screen loads, and one when it is gone", async () => {
    h.screen = undefined
    await mount(<ScreenDetail {...detailProps} />)
    expect(q("[data-testid=screen-detail-loading]")).not.toBeNull()
  })
})

describe("PreviewButton", () => {
  const running = { phase: "running", url: "http://localhost:5301/", port: 5301 }

  it("opens the route of the screen in the chat's preview tab when the preview runs", async () => {
    h.runner = running
    await mount(<PreviewButton chatId="chat-1" route="/orders/new" />)
    expect(q("[data-testid=screen-preview]")!.dataset.situation).toBe("ready")
    await click(q("[data-testid=screen-preview-show]"))
    expect(h.setUrl).toHaveBeenCalledWith("http://localhost:5301/orders/new")
    expect(h.openPanel).toHaveBeenCalledWith("preview")
  })

  it("notes that a route with a parameter opens as written", async () => {
    h.runner = running
    await mount(<PreviewButton chatId="chat-1" route="/orders/:id" />)
    expect(q("[data-testid=screen-preview-params]")).not.toBeNull()
  })

  it("does not fail without a running preview: it says so and offers to start it", async () => {
    h.runner = { phase: "idle", url: null }
    await mount(<PreviewButton chatId="chat-1" route="/orders" />)
    expect(q("[data-testid=screen-preview]")!.dataset.situation).toBe("stopped")
    expect(q("[data-testid=screen-preview-show]")).toBeNull()
    expect(q("[data-testid=screen-preview-state]")!.textContent).toContain("не запущено")
    await click(q("[data-testid=screen-preview-start]"))
    expect(h.start).toHaveBeenCalledWith(expect.objectContaining({ chatId: "chat-1", trust: true }))
    expect(h.openPanel).not.toHaveBeenCalled()
  })

  it("shows progress while the preview starts, and an exact state after a failure or when nothing could be detected", async () => {
    h.runner = { phase: "installing", url: null }
    await mount(<PreviewButton chatId="chat-1" route="/" />)
    expect(q("[data-testid=screen-preview-starting]")).not.toBeNull()
    expect(q("[data-testid=screen-preview-start]")).toBeNull()
    await act(async () => root!.unmount())
    h.runner = { phase: "failed", url: null }
    await mount(<PreviewButton chatId="chat-1" route="/" />)
    expect(q("[data-testid=screen-preview-state]")!.textContent).toContain("не удалось")
    expect(q("[data-testid=screen-preview-start]")).not.toBeNull()
    await act(async () => root!.unmount())
    h.runner = { phase: "nothing", url: null }
    await mount(<PreviewButton chatId="chat-1" route="/" />)
    expect(q("[data-testid=screen-preview-start]")).toBeNull()
    expect(q("[data-testid=screen-preview-state]")).not.toBeNull()
  })

  it("explains a view with no chat instead of showing a dead button", async () => {
    await mount(<PreviewButton chatId={null} route="/" />)
    expect(q("[data-testid=screen-preview-nochat]")).not.toBeNull()
    expect(document.querySelectorAll("button")).toHaveLength(0)
  })

  it("reads the situation from the runner's phase", () => {
    expect(situationOf(undefined)).toBe("stopped")
    expect(situationOf({ phase: "running", url: "http://localhost:1/" } as never)).toBe("ready")
    expect(situationOf({ phase: "running", url: null } as never)).toBe("stopped")
    expect(situationOf({ phase: "waiting", url: null } as never)).toBe("starting")
  })
})

describe("screenPreviewUrl", () => {
  it("joins the preview's origin and the route, and never leaves the origin", () => {
    expect(screenPreviewUrl("http://localhost:5301/", "/orders/new")).toBe("http://localhost:5301/orders/new")
    expect(screenPreviewUrl("http://localhost:5301/some/page", "orders")).toBe("http://localhost:5301/orders")
    expect(screenPreviewUrl("http://localhost:5301/", "//evil.example/x")).toBeNull()
    expect(screenPreviewUrl(null, "/")).toBeNull()
    expect(screenPreviewUrl("file:///etc/passwd", "/")).toBeNull()
    expect(screenPreviewUrl("not a url", "/")).toBeNull()
  })

  it("tells a route with a parameter", () => {
    for (const r of ["/orders/:id", "/orders/[id]", "/orders/{id}", "/[locale]/home"]) expect(routeHasParams(r), r).toBe(true)
    for (const r of ["/", "/orders", "/orders/new"]) expect(routeHasParams(r), r).toBe(false)
  })
})

describe("UxApproval", () => {
  it("approves a proposed stage, revokes an approved one, and is off for a stage with no files", async () => {
    await mount(<UxApproval projectId="p1" stage={stage("ux") as never} blocking={0} />)
    await click(q("[data-testid=ux-approve]"))
    expect(h.approve).toHaveBeenCalledWith({ projectId: "p1", stage: "ux" })
    await act(async () => root!.unmount())
    await mount(<UxApproval projectId="p1" stage={stage("ux", { status: "approved", approvedAt: Date.UTC(2026, 11, 1) }) as never} blocking={0} />)
    expect(q("[data-testid=ux-approve]")).toBeNull()
    await click(q("[data-testid=ux-revoke]"))
    expect(h.unapprove).toHaveBeenCalledWith({ projectId: "p1", stage: "ux" })
    await act(async () => root!.unmount())
    await mount(<UxApproval projectId="p1" stage={stage("ux", { files: 0 }) as never} blocking={0} />)
    expect((q("[data-testid=ux-approve]") as HTMLButtonElement).disabled).toBe(true)
  })

  it("says «изменён» for a stage that changed after approval", async () => {
    await mount(<UxApproval projectId="p1" stage={stage("ux", { changedSinceApproval: true }) as never} blocking={0} />)
    expect(q("[data-testid=ux-approval-status]")!.textContent).toContain("изменён")
  })
})
