// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { buildDesignLinks, emptyLinks, type DesignLinksWire } from "../../../../../shared/design-links"
import type { DesignModeViewProps } from "../registry"
import { bigInput, shopWire } from "./links-fixtures"
import { linksMode } from "./index"
import { LinksView } from "./links-view"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ wire: undefined as unknown, loading: false, error: false }))
vi.mock("../../../../lib/trpc", () => ({
  trpc: { design: { links: { useQuery: () => ({ data: h.wire, isLoading: h.loading, isError: h.error }) } } },
}))

beforeAll(() => {
  class RO { observe() {} unobserve() {} disconnect() {} }
  vi.stubGlobal("ResizeObserver", RO)
  vi.stubGlobal("DOMMatrixReadOnly", class { m22 = 1; constructor(_t?: string) {} })
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, value: 1100 })
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, value: 640 })
})

let root: Root | null = null
beforeEach(() => { h.wire = shopWire(); h.loading = false; h.error = false })
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const all = (id: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`))
const keys = () => all("structure-map-node").map((n) => n.dataset.key!).sort()

async function mount(over: Partial<DesignModeViewProps> = {}) {
  const onSelectKey = vi.fn<(key: string | null) => void>()
  const props = { projectId: "p1", chatId: "c1", layer: "links" as const, onOpenMode: vi.fn(), selectedKey: null as string | null, onSelectKey, ...over }
  root = createRoot(document.body.appendChild(document.createElement("div")))
  const render = async (next: Partial<DesignModeViewProps> = {}) => {
    Object.assign(props, next)
    await act(async () => root!.render(<LinksView {...props} />))
    await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
  }
  await render()
  return { props: { ...props, onSelectKey: props.onSelectKey as ReturnType<typeof vi.fn> }, render }
}

describe("the links layer view", () => {
  it("is the entry of the links mode: a canvas view with its own detail panel", () => {
    expect(linksMode.canvas).toBe(true)
    expect(linksMode.component).toBe(LinksView)
    expect(linksMode.detail).toBeDefined()
  })

  it("counts the three columns and draws every card with no line between them", async () => {
    await mount()
    expect(all("design-links-count").map((c) => `${c.dataset.column} ${c.textContent}`)).toEqual(["screens Экраны9", "requests Запросы15", "tables Данные7"])
    expect(keys().filter((k) => k.startsWith("screen:"))).toHaveLength(9)
    expect(keys().filter((k) => k.startsWith("endpoint:"))).toHaveLength(15)
    expect(keys().filter((k) => k.startsWith("table:"))).toHaveLength(7)
    expect(all("structure-look-cylinder")).toHaveLength(7)
    // nothing is drawn between the columns until a card is picked
    expect(document.querySelectorAll('[data-testid="structure-graph-edges"] [data-part="line"]')).toHaveLength(0)
    expect(q("design-links-caption")!.textContent).toContain("Выберите карточку")
  })

  it("picks a card on a click, and puts it down on a second click", async () => {
    const { props, render } = await mount()
    await act(async () => document.querySelector<HTMLElement>('[data-key="screen:web/orders.list"]')!.click())
    expect(props.onSelectKey).toHaveBeenLastCalledWith("screen:web/orders.list")
    await render({ selectedKey: "screen:web/orders.list" })
    await act(async () => document.querySelector<HTMLElement>('[data-key="screen:web/orders.list"]')!.click())
    expect(props.onSelectKey).toHaveBeenLastCalledWith(null)
  })

  it("draws the lines of the picked screen only: its requests, the tables behind them, each said on the card at the other end", async () => {
    const { render } = await mount()
    await render({ selectedKey: "screen:web/orders.list" })
    const lines = document.querySelectorAll('[data-testid="structure-graph-edges"] [data-part="line"]')
    // screen → 3 requests, and the requests' tables
    expect(lines.length).toBe(8)
    const said = (key: string) => document.querySelector<HTMLElement>(`[data-key="${key}"] [data-testid="structure-map-link-said"]`)?.textContent
    expect(said("endpoint:GET /api/orders")).toBe("читает")
    expect(said("endpoint:POST /api/orders/{}/cancel")).toContain("вызывает")
    expect(said("endpoint:POST /api/orders/{}/refund")).toContain("вызывает")
    // a request the screen does not reach says nothing and steps back
    expect(said("endpoint:GET /api/health")).toBeUndefined()
    expect(document.querySelector<HTMLElement>('[data-key="endpoint:GET /api/health"]')!.className).toContain("gora-dim")
    expect(document.querySelector<HTMLElement>('[data-key="screen:web/orders.list"]')!.getAttribute("aria-pressed")).toBe("true")
    expect(q("design-links-caption")!.textContent).toContain("Связи выбранной карточки")
  })

  it("dots the line of a planned binding and keeps the rest solid", async () => {
    const { render } = await mount()
    await render({ selectedKey: "screen:web/orders.list" })
    const dashed = Array.from(document.querySelectorAll('[data-testid="structure-graph-edges"] [data-part="line"]')).filter((l) => l.getAttribute("stroke-dasharray"))
    // the planned refund binding and the plan's link from refund to its tables
    expect(dashed.length).toBeGreaterThanOrEqual(1)
    expect(dashed.length).toBeLessThan(8)
  })

  it("draws a request's screens and tables when a request is picked, and a table's requests when a table is", async () => {
    const { render } = await mount()
    await render({ selectedKey: "endpoint:GET /api/orders" })
    const said = (key: string) => document.querySelector<HTMLElement>(`[data-key="${key}"] [data-testid="structure-map-link-said"]`)?.textContent
    expect(said("screen:web/orders.list")).toBe("читает")
    expect(said("screen:web/customers.detail")).toBe("читает")
    expect(said("table:orders")).toBe("читает")
    await render({ selectedKey: "table:payments" })
    expect(said("endpoint:POST /api/payments")).toContain("пишет")
    expect(said("endpoint:POST /api/webhooks/stripe")).toBe("пишет")
    // the screens behind it are lit, the rest steps back
    expect(document.querySelector<HTMLElement>('[data-key="screen:web/orders.detail"]')!.className).not.toContain("gora-dim")
    expect(document.querySelector<HTMLElement>('[data-key="screen:web/settings"]')!.className).toContain("gora-dim")
  })

  it("shows the holes on the cards, filters them from the menu, and puts everything back with the chip's cross", async () => {
    await mount()
    expect(q("design-links-holes-total")!.textContent).toBe("4")
    expect(document.querySelector<HTMLElement>('[data-key="endpoint:GET /api/reports"]')!.dataset.status).toBe("attention")
    await act(async () => q("design-links-holes-button")!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, ctrlKey: false })))
    await act(async () => q("design-links-holes-button")!.click())
    const item = (kind: string) => all("design-links-holes-item").find((i) => i.dataset.hole === kind)!
    expect(all("design-links-holes-item").map((i) => `${i.dataset.hole} ${i.textContent}`)).toEqual([
      "any Все дыры4", "action-unbound Действие без привязки1", "request-unused Запрос без экрана2", "request-unknown Запроса нет ни в плане, ни в коде1",
    ])
    await act(async () => item("request-unknown").click())
    expect(keys()).toEqual(["endpoint:GET /api/reports", "screen:web/billing"])
    expect(q("design-links-holes-chip")!.textContent).toContain("нет ни в плане, ни в коде")
    expect(all("design-links-count").map((c) => c.textContent)).toEqual(["Экраны1", "Запросы1", "Данные0"])
    await act(async () => q("design-links-holes-clear")!.click())
    expect(keys()).toHaveLength(31)
    expect(q("design-links-holes-chip")).toBeNull()
  })

  it("says when no scan has been read and the unknown requests are judged by the server alone", async () => {
    h.wire = shopWire()
    await mount()
    await act(async () => q("design-links-holes-button")!.click())
    await act(async () => all("design-links-holes-item").find((i) => i.dataset.hole === "request-unknown")!.click())
    expect(q("design-links-caption")!.textContent).toContain("Код клиента ещё не разобран")
  })

  it("narrows the cards with the search", async () => {
    await mount()
    await act(async () => q("structure-search-open")!.click())
    const input = q("structure-search") as HTMLInputElement
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      set.call(input, "cancel")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    expect(keys()).toEqual(["endpoint:POST /api/orders/{}/cancel", "screen:web/orders.detail", "screen:web/orders.list"])
    await act(async () => q("structure-search-clear")!.click())
    expect(keys()).toHaveLength(31)
  })

  it("says so when the search finds nothing, and offers to show everything", async () => {
    await mount()
    await act(async () => q("structure-search-open")!.click())
    const input = q("structure-search") as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "zzzz")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    expect(keys()).toEqual([])
    expect(q("design-links-caption")!.textContent).toBe("Ничего не найдено")
    await act(async () => q("design-links-reset")!.click())
    expect(keys()).toHaveLength(31)
  })

  it("walks the cards with the arrow keys and puts the pick down with Escape", async () => {
    const { props, render } = await mount()
    const frame = q("design-links")!
    const press = async (key: string) => act(async () => { frame.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })) })
    await press("ArrowDown")
    expect(props.onSelectKey).toHaveBeenLastCalledWith("screen:web/billing")
    await render({ selectedKey: "screen:web/orders.list" })
    await press("ArrowRight")
    expect(props.onSelectKey).toHaveBeenLastCalledWith("endpoint:GET /api/orders")
    await press("ArrowDown")
    expect(props.onSelectKey).toHaveBeenLastCalledWith("screen:web/orders.new")
    await press("Escape")
    expect(props.onSelectKey).toHaveBeenLastCalledWith(null)
    // keys typed into the search box are the box's
    props.onSelectKey.mockClear()
    await act(async () => q("structure-search-open")!.click())
    await act(async () => { q("structure-search")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })) })
    expect(props.onSelectKey).not.toHaveBeenCalled()
    expect(frame.getAttribute("tabindex")).toBe("0")
    expect(frame.getAttribute("aria-keyshortcuts")).toContain("ArrowDown")
  })
})

describe("frames", () => {
  it("fold in a big layer, open on a click, and open by themselves around a card that is picked", async () => {
    h.wire = buildDesignLinks(bigInput())
    const { props, render } = await mount()
    // 25 sections of screens, 60 resources of requests, 80 tables: folded cards, not a thousand
    expect(all("structure-map-group")).toHaveLength(85)
    expect(all("structure-map-group-open")).toHaveLength(0)
    expect(keys().filter((k) => k.startsWith("screen:"))).toHaveLength(0)
    expect(all("structure-map-group-count").some((c) => c.textContent === "16 экранов")).toBe(true)
    await act(async () => all("structure-map-group")[0]!.click())
    expect(all("structure-map-group-open")).toHaveLength(1)
    expect(keys().length).toBeGreaterThan(0)
    // a card inside a folded frame is picked from the keyboard or the panel: its frame opens
    const key = (h.wire as DesignLinksWire).screens[100]!.key
    await render({ selectedKey: key })
    expect(keys()).toContain(key)
    expect(props.onSelectKey).not.toHaveBeenCalled()
  })
})

describe("states", () => {
  it("waits for the first answer, says an error, and says when there is nothing to draw", async () => {
    h.wire = undefined
    h.loading = true
    await mount()
    expect(q("design-links-loading")).not.toBeNull()
    await act(async () => root?.unmount())
    h.loading = false
    h.error = true
    await mount()
    expect(q("design-links-error")!.textContent).toBe("Не удалось прочитать связи")
    await act(async () => root?.unmount())
    h.error = false
    h.wire = emptyLinks()
    await mount()
    expect(q("design-links-empty")!.textContent).toContain("Экранов и запросов пока нет")
    expect(q("design-links")).toBeNull()
  })

  it("says the server has not been read when it has not, and does not mark its requests", async () => {
    h.wire = buildDesignLinks({ screens: shopWire().screens.map((s) => ({ key: s.key, route: s.route, name: s.name, actions: [], data: s.reads.map((d) => ({ id: d.id, reads: d.request })) })) as never, requests: [], tables: [], tableLinks: [], serverRead: false })
    await mount()
    expect(q("design-links-caption")!.textContent).toContain("Сервер ещё не разобран")
    expect(document.querySelector<HTMLElement>('[data-key="endpoint:GET /api/orders"]')!.dataset.status).toBe("ok")
  })
})
