// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import { item, link } from "./structure-fixtures"

vi.mock("../../lib/trpc", () => ({
  trpc: { structure: { flow: { useQuery: () => ({ data: { key: "k", hasCode: true, truncated: false, stale: false, stats: {}, outcomes: [], steps: [{ id: "s1", kind: "db", label: "x", op: "select", tables: ["table:orders"], evidence: [{ file: "a.ts", line: 1 }], confidence: "exact" }] }, isLoading: false }) } } },
}))
vi.mock("../dock/use-dock", () => ({ useDock: () => ({ openPanel: vi.fn() }) }))

import { StructureDetail } from "./structure-detail"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

const ep = item("endpoint:POST /orders", {
  method: "POST", path: "/orders", name: "POST /orders", status: "diverged", summary: "Принять заказ", inCode: true,
  evidence: [{ file: "src/routes/orders.ts", line: 12 }],
  diff: [{ field: "email", kind: "missing_in_code", plan: "string" }],
  details: { inputs: [{ in: "body", schemaRef: "OrderSchema" }], outputs: [{ status: 201 }] },
})
const other = item("endpoint:GET /wallet", { method: "GET", path: "/wallet", name: "GET /wallet", status: "live", resource: "wallet" })
const users = item("table:users", { name: "users", summary: "Клиенты", status: "live", details: { columns: [{ name: "id", type: "uuid", primaryKey: true }, { name: "email", type: "text" }] } })
const stripe = item("service:stripe", { name: "stripe", status: "found", likely: true })
const all = () => [
  { ...ep, resource: "orders" },
  item("table:orders", { name: "orders", status: "live" }),
  users,
  other,
  stripe,
  link(ep.key, "table:orders", "live", "writes"),
  link(ep.key, "table:users", "live", "reads"),
  link(other.key, "table:users", "live", "reads"),
  link(ep.key, "service:stripe", "live", "calls" as never),
]
const resources = [{ key: "orders", label: "Заказы" }, { key: "wallet", label: "Кошельки и платежи" }]
async function mount(extra: Record<string, unknown> = {}) {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  const items = all()
  await act(async () => root!.render(<StructureDetail item={items[0]!} items={items} resources={resources} onSelect={vi.fn()} onClose={vi.fn()} projectId="p1" onExpandFlow={vi.fn()} {...extra} />))
}
const q = (sel: string) => document.querySelector<HTMLElement>(sel)
const sections = () => Array.from(document.querySelectorAll<HTMLElement>("[data-testid=structure-detail-section]")).map((s) => s.dataset.section)
const headings = () => Array.from(document.querySelectorAll<HTMLElement>("[data-testid=structure-detail-heading]")).map((s) => s.textContent)
const chips = (row: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid=${row}] [data-testid$=-chip]`)).map((c) => c.textContent)

describe("StructureDetail", () => {
  it("answers three questions in plain words, always in the same order", async () => {
    await mount()
    expect(sections()).toEqual(["what", "data", "linked"])
    expect(headings()).toEqual(["Что делает", "Какие данные трогает", "С чем связано"])
    expect(q("[data-testid=detail-title]")!.textContent).toBe("Принять заказ")
    expect(q("[data-testid=detail-kind]")!.textContent).toBe("Действие")
    expect(q("[data-section=what] [data-testid=flow-list]")).not.toBeNull()
  })

  it("what data it touches: читает / меняет, tables as chips that open the table", async () => {
    const onSelect = vi.fn()
    await mount({ onSelect })
    expect(q("[data-testid=detail-reads]")!.textContent).toContain("читает")
    expect(chips("detail-reads")).toEqual(["Клиенты"])
    expect(q("[data-testid=detail-writes]")!.textContent).toContain("меняет")
    expect(chips("detail-writes")).toEqual(["orders"])
    await act(async () => void q("[data-testid=detail-reads] [data-testid=detail-item-chip]")!.click())
    expect(onSelect).toHaveBeenCalledWith("table:users")
  })

  it("what it is connected with: its own part, the parts that use the same data, and what it talks to", async () => {
    const onPickPart = vi.fn()
    await mount({ onPickPart })
    expect(chips("detail-own-part")).toEqual(["Заказы"])
    expect(q("[data-testid=detail-parts]")!.textContent).toContain("те же данные используют")
    expect(chips("detail-parts")).toEqual(["Кошельки и платежи"])
    expect(chips("detail-direct")).toEqual(["stripe"])
    await act(async () => void q("[data-testid=detail-parts] [data-testid=detail-part-chip]")!.click())
    expect(onPickPart).toHaveBeenCalledWith("Кошельки и платежи")
  })

  it("a table: what it stores (fields) and which parts use it", async () => {
    await mount({ item: users })
    expect(headings()).toEqual(["Что делает", "Что хранит", "С чем связано"])
    expect(q("[data-testid=detail-fields]")!.textContent).toBe("2 поляidemail")
    expect(q("[data-testid=detail-parts]")!.textContent).toContain("этим пользуются")
    expect(chips("detail-parts").sort()).toEqual(["Заказы", "Кошельки и платежи"])
  })

  it("the three sections stay even when there is nothing to tell, with a plain line instead", async () => {
    const lone = item("queue:mail", { name: "mail", status: "live" })
    await mount({ item: lone, items: [lone] })
    expect(sections()).toEqual(["what", "data", "linked"])
    expect(q("[data-section=what]")!.textContent).toContain("Описания пока нет")
    expect(q("[data-testid=detail-no-data]")!.textContent).toBe("Данные не трогает")
    expect(q("[data-testid=detail-no-links]")!.textContent).toBe("Ни с чем не связано")
  })

  it("says only a deviation, with its reason; a working card says nothing about its state", async () => {
    await mount()
    expect(q("[data-testid=detail-deviation]")!.textContent).toContain("не сходится с планом")
    expect(document.querySelectorAll("[data-testid=structure-diff-entry]")).toHaveLength(1)
    await act(async () => root?.unmount())
    await mount({ item: stripe })
    expect(q("[data-testid=detail-deviation]")).toBeNull()
    expect(q("[data-testid=structure-detail]")!.textContent).not.toMatch(/Работает|Найдено в коде|вероятно|Состояние/)
    expect(q("[data-testid=detail-by-ai]")!.textContent).toBe("описано ИИ, сканер это место не прочитал")
  })

  it("the code location and the technical label are a quiet footer; field-level details are folded for a developer", async () => {
    await mount()
    const footer = q("[data-testid=detail-footer]")!
    expect(footer.querySelector("[data-testid=detail-tech]")!.textContent).toBe("POST /orders")
    expect(footer.querySelector("[data-testid=detail-code]")!.textContent).toContain("Код:src/routes/orders.ts:12")
    const fold = q("[data-testid=structure-detail-fold]")!
    expect(fold.dataset.open).toBe("false")
    expect(fold.textContent).toBe("Подробности для разработчика")
    await act(async () => void q("[data-testid=fold-tech]")!.click())
    expect(fold.textContent).toContain("OrderSchema")
  })

  it("the primary action hands the place to an agent with the owner's words", async () => {
    const onAssign = vi.fn(async (_message: string) => undefined)
    await mount({ onAssign })
    expect(q("[data-testid=detail-assign]")!.textContent).toBe("Поручить агенту")
    await act(async () => void q("[data-testid=detail-assign]")!.click())
    const input = q("[data-testid=detail-assign-input]") as HTMLTextAreaElement
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!
    await act(async () => {
      set.call(input, "добавь скидку")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () => void q("[data-testid=detail-assign-send]")!.click())
    const message = String(onAssign.mock.calls[0]![0])
    expect(message).toContain("Принять заказ")
    expect(message).toContain("POST /orders")
    expect(message).toContain("Заказы")
    expect(message).toContain("src/routes/orders.ts:12")
    expect(message).toContain("добавь скидку")
    await act(async () => root?.unmount())
    await mount()
    expect(q("[data-testid=detail-assign]")).toBeNull()
  })

  it("offers the wide diagram through an icon in the section header", async () => {
    const onExpandFlow = vi.fn()
    await mount({ onExpandFlow })
    await act(async () => void q("[data-testid=detail-open-diagram]")!.click())
    expect(onExpandFlow).toHaveBeenCalledWith("endpoint:POST /orders")
  })

  it("does not repeat the technical label when there is no summary", async () => {
    await mount({ item: { ...ep, summary: "" } })
    expect(q("[data-testid=detail-tech]")).toBeNull()
    expect(q("[data-testid=detail-title]")!.textContent).toBe("POST /orders")
  })
})
