// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { buildDesignLinks } from "../../../../../shared/design-links"
import type { DesignModeDetailProps } from "../registry"
import { impactFixture } from "../build/impact-fixtures"
import { shopInput, shopWire } from "./links-fixtures"
import { LinksDetail } from "./links-detail"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ wire: undefined as unknown, impact: undefined as unknown, send: vi.fn(async (_chat: string, _text: string) => true), toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock("../../../../lib/trpc", () => ({ trpc: { design: { links: { useQuery: () => ({ data: h.wire, isLoading: false, isError: false }) }, impact: { useQuery: () => ({ data: h.impact, isLoading: false, isError: false, refetch: vi.fn() }) } } } }))
vi.mock("../../../results/use-result-actions", () => ({ sendMessageToChat: (chat: string, text: string) => h.send(chat, text) }))
vi.mock("sonner", () => ({ toast: h.toast }))

let root: Root | null = null
beforeEach(() => { h.wire = shopWire(); h.impact = impactFixture(); h.send.mockClear(); h.toast.success.mockClear(); h.toast.error.mockClear() })
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const all = (id: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`))
const section = (id: string) => document.querySelector<HTMLElement>(`[data-section="${id}"]`)

async function mount(selectedKey: string, over: Partial<DesignModeDetailProps> = {}) {
  const props = { projectId: "p1", selectedKey, chatId: "c1" as string | null, onClose: vi.fn(), onSelectKey: vi.fn(), onOpenServer: vi.fn(), ...over }
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<LinksDetail {...props} />))
  return props
}

describe("the panel of a screen", () => {
  it("lists its actions with what each is bound to, its data reads and the tables it reaches", async () => {
    const props = await mount("screen:web/orders.list")
    expect(q("canvas-detail-title")!.textContent).toBe("Orders")
    expect(q("canvas-detail-meta")!.textContent).toContain("/orders/list")
    const actions = all("design-links-action")
    expect(actions.map((a) => a.querySelector("[data-testid=design-links-action-row-pick]")!.textContent)).toEqual(["Cancel orderPOST /api/orders/{id}/cancel", "Refundзапланирован", "Openоткрывает Order"])
    expect(actions.map((a) => a.dataset.planned)).toEqual(["false", "true", "false"])
    expect(section("reads")!.textContent).toContain("GET /api/orders")
    expect(section("tables")!.textContent).toContain("audit_log")
    expect(section("tables")!.textContent).toContain("через POST /api/orders/{id}/cancel")
    // a neighbour of the panel is picked on a click
    await act(async () => section("reads")!.querySelector<HTMLElement>("[data-testid=design-links-row-pick]")!.click())
    expect(props.onSelectKey).toHaveBeenLastCalledWith("endpoint:GET /api/orders")
    await act(async () => actions[2]!.querySelector<HTMLElement>("[data-testid=design-links-action-row-pick]")!.click())
    expect(props.onSelectKey).toHaveBeenLastCalledWith("screen:web/orders.detail")
  })

  it("jumps from a planned binding to its proposed card in the server layer", async () => {
    const props = await mount("screen:web/orders.list")
    const refund = all("design-links-action")[1]!
    expect(refund.textContent).toContain("POST /api/orders/{id}/refund")
    await act(async () => refund.querySelector<HTMLElement>("[data-testid=design-links-action-row-jump]")!.click())
    expect(props.onOpenServer).toHaveBeenCalledWith("endpoint:POST /api/orders/{}/refund")
    // an action that is not planned has no jump
    expect(all("design-links-action")[0]!.querySelector("[data-testid=design-links-action-row-jump]")).toBeNull()
  })

  it("has a «Влияние» section whose hits jump to nodes of the layer and to the server card of a request", async () => {
    h.impact = impactFixture({
      key: "screen:web/orders.list",
      groups: {
        screens: [{ key: "screen:web/orders.detail", depth: 1, via: "screen:web/orders.list" }],
        requests: [{ key: "endpoint:POST /api/orders/{}/refund", depth: 1, via: "screen:web/orders.list" }],
        tables: [{ key: "table:audit_log", depth: 2, via: "endpoint:POST /api/orders/{}/cancel" }],
      } as never,
    })
    const props = await mount("screen:web/orders.list")
    const impact = section("impact")!
    expect(impact.textContent).toContain("Влияние")
    expect(Array.from(impact.querySelectorAll<HTMLElement>("[data-testid=impact-group]")).map((g) => g.dataset.group)).toEqual(["screens", "requests", "tables"])
    // the screen is named as this layer names it; a hit two steps away says through what
    expect(impact.querySelector("[data-testid=impact-hit][data-key='screen:web/orders.detail']")!.textContent).toContain("Order")
    expect(impact.querySelector("[data-testid=impact-hit][data-key='table:audit_log']")!.textContent).toContain("через")
    const jumps = Array.from(impact.querySelectorAll<HTMLElement>("[data-testid=impact-jump]"))
    await act(async () => jumps.find((j) => j.closest("[data-key]")!.getAttribute("data-key") === "screen:web/orders.detail")!.click())
    expect(props.onSelectKey).toHaveBeenLastCalledWith("screen:web/orders.detail")
    // a table of the layer is picked in the layer
    await act(async () => jumps.find((j) => j.closest("[data-key]")!.getAttribute("data-key") === "table:audit_log")!.click())
    expect(props.onSelectKey).toHaveBeenLastCalledWith("table:audit_log")
  })

  it("lists the holes on a screen first, with how to fix each, and asks the agent in the project chat", async () => {
    const props = await mount("screen:web/orders.new")
    const hole = q("design-links-hole")!
    expect(hole.dataset.kind).toBe("action-unbound")
    expect(hole.textContent).toContain("Действие «Add a note» ни к чему не привязано")
    expect(hole.textContent).toContain("Как исправить:")
    expect(hole.textContent).toContain("привяжите действие к запросу")
    expect(hole.textContent).toContain("planned: true")
    expect(section("holes")!.querySelector("h4")!.textContent).toBe("Дыра: 1")
    expect(document.querySelector("[data-section]")!.getAttribute("data-section")).toBe("holes")
    await act(async () => q("design-links-hole-ask")!.click())
    expect(h.send).toHaveBeenCalledTimes(1)
    expect(h.send.mock.calls[0]![0]).toBe("c1")
    expect(h.send.mock.calls[0]![1]).toContain("screen:web/orders.new@note")
    expect(h.toast.success).toHaveBeenCalled()
    props.onClose()
  })

  it("has no button to ask the agent when the tab has no chat, and says nothing of holes on a clean screen", async () => {
    await mount("screen:web/orders.new", { chatId: null })
    expect(q("design-links-hole-ask")).toBeNull()
    await act(async () => root?.unmount())
    await mount("screen:web/customers.list")
    expect(section("holes")).toBeNull()
  })

  it("says a failed send, and says a screen reaches no table", async () => {
    h.send.mockResolvedValueOnce(false)
    await mount("screen:web/orders.new")
    await act(async () => q("design-links-hole-ask")!.click())
    expect(h.toast.error).toHaveBeenCalled()
    await act(async () => root?.unmount())
    await mount("screen:web/settings")
    expect(section("tables")!.textContent).toContain("Через её запросы данные не затрагиваются")
    expect(section("actions")!.textContent).toContain("локальное: Only the look of this screen changes")
  })
})

describe("the panel of a request", () => {
  it("shows the screens that use it, its tables with reads and writes, and the way to its card in the server layer", async () => {
    const props = await mount("endpoint:POST /api/orders/{}/cancel")
    expect(q("canvas-detail-title")!.textContent).toBe("POST /api/orders/{id}/cancel")
    expect(section("screens")!.textContent).toContain("Orders")
    expect(section("screens")!.textContent).toContain("Cancel order")
    expect(section("tables")!.textContent).toContain("пишет")
    await act(async () => q("design-links-open-server")!.click())
    expect(props.onOpenServer).toHaveBeenCalledWith("endpoint:POST /api/orders/{}/cancel")
    expect(q("design-links-open-server")!.dataset.planned).toBe("false")
    expect(q("design-links-open-server")!.textContent).toBe("Открыть в слое «Сервер»")
  })

  it("for a planned request says it is proposed and opens the proposed card", async () => {
    const props = await mount("endpoint:POST /api/orders/{}/refund")
    expect(q("design-links-state")!.textContent).toBe("предложен в плане")
    expect(q("design-links-open-server")!.dataset.planned).toBe("true")
    expect(q("design-links-open-server")!.textContent).toBe("Открыть предложенную карточку")
    await act(async () => q("design-links-open-server")!.click())
    expect(props.onOpenServer).toHaveBeenCalledWith("endpoint:POST /api/orders/{}/refund")
    // the plan's own link is shown as planned
    expect(section("tables")!.textContent).toContain("запланирован")
    expect(section("screens")!.textContent).toContain("запланирован")
  })

  it("for an unknown request says it is nowhere, has no card to jump to, and lists the screens that bind it as the hole's buttons", async () => {
    const props = await mount("endpoint:GET /api/reports")
    expect(q("design-links-state")!.textContent).toBe("нет в плане и коде")
    expect(q("design-links-open-server")).toBeNull()
    expect(q("design-links-no-card")!.textContent).toContain("нет карточки")
    const hole = q("design-links-hole")!
    expect(hole.dataset.kind).toBe("request-unknown")
    expect(hole.textContent).toContain("предложите карточку запроса в план сервера")
    await act(async () => q("design-links-hole-screen")!.click())
    expect(props.onSelectKey).toHaveBeenLastCalledWith("screen:web/billing")
    await act(async () => q("design-links-hole-ask")!.click())
    expect(h.send.mock.calls[0]![1]).toContain("endpoint:GET /api/reports")
    expect(h.send.mock.calls[0]![1]).toContain("screen:web/billing")
  })

  it("for a request no screen uses explains how to fix it, and says that an internal one needs nothing", async () => {
    await mount("endpoint:POST /api/webhooks/stripe")
    expect(q("design-links-hole")!.dataset.kind).toBe("request-unused")
    expect(q("design-links-hole")!.textContent).toContain("Если он служебный")
    expect(section("screens")!.textContent).toContain("Ни один экран его не использует")
  })

  it("adds what the code scan knows only when there is a scan", async () => {
    await mount("endpoint:GET /api/orders")
    expect(section("code")).toBeNull()
    await act(async () => root?.unmount())
    h.wire = buildDesignLinks({
      ...shopInput(),
      scan: {
        present: true,
        bindings: [{ screen: "screen:web/orders.list", endpoint: "endpoint:GET /api/orders", matched: 2, unmatched: 0 }],
        drift: [{ status: "request-gone", subject: "endpoint:GET /api/orders" }],
      },
    })
    await mount("endpoint:GET /api/orders")
    expect(section("code")!.textContent).toContain("Код клиента вызывает его в 2 местах")
    expect(section("code")!.textContent).toContain("запроса больше нет в коде")
    await act(async () => root?.unmount())
    await mount("endpoint:GET /api/reports")
    // a scan that already sees the client calling an unknown request says so in the fix
    expect(q("design-links-hole")!.textContent).not.toContain("Код клиента его уже вызывает")
  })
})

describe("the panel of a table", () => {
  it("lists the requests that read and write it and the screens that reach it", async () => {
    const props = await mount("table:payments")
    expect(q("canvas-detail-meta")!.textContent).toContain("таблица")
    expect(section("requests")!.textContent).toContain("POST /api/payments")
    expect(section("requests")!.textContent).toContain("пишет")
    expect(section("screens")!.textContent).toContain("Order")
    expect(q("design-links-open-server")).not.toBeNull()
    await act(async () => section("requests")!.querySelector<HTMLElement>("[data-testid=design-links-row-pick]")!.click())
    expect(props.onSelectKey).toHaveBeenCalledWith(expect.stringMatching(/^endpoint:/))
  })

  it("says a table that no screen reaches", async () => {
    h.wire = buildDesignLinks({ ...shopInput(), screens: shopInput().screens.filter((s) => s.key === "screen:web/settings") })
    await mount("table:sessions")
    expect(section("screens")!.textContent).toContain("Ни один экран до этой таблицы не доходит")
  })
})

describe("a node that is gone", () => {
  it("shows an empty panel that closes", async () => {
    const props = await mount("screen:web/deleted")
    expect(q("canvas-detail-title")!.textContent).toBe("screen:web/deleted")
    await act(async () => q("canvas-detail-close")!.click())
    expect(props.onClose).toHaveBeenCalled()
  })
})
