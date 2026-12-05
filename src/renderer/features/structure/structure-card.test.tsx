// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it } from "vitest"
import { cardTitle, StructureCard } from "./structure-card"
import { item } from "./structure-fixtures"
import type { StructureItemView } from "../../../shared/structure"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})
async function mount(it: StructureItemView) {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<StructureCard item={it} />))
  return document.querySelector<HTMLElement>('[data-testid="structure-card"]')!
}
const order = (over: Partial<StructureItemView> = {}) => item("endpoint:POST /api/v1/orders", { method: "POST", path: "/api/v1/orders", name: "POST /api/v1/orders", status: "live", planned: true, inCode: true, planState: "approved", evidence: [{ file: "src/routes/orders.ts", line: 12 }], ...over })

describe("StructureCard", () => {
  it("shows the summary as the title and the technical label small beneath it", async () => {
    const card = await mount(order({ summary: "Принять заказ" }))
    expect(card.textContent).toContain("Принять заказ")
    expect(card.textContent).toContain("POST /api/v1/orders")
    expect(card.querySelector(".font-mono")!.textContent).toBe("POST /api/v1/orders")
  })

  it("without a summary the name is the title and nothing repeats", async () => {
    const card = await mount(order())
    expect(card.textContent!.match(/POST \/api\/v1\/orders/g)).toHaveLength(1)
    expect(cardTitle(order())).toMatchObject({ title: "POST /api/v1/orders", tech: null, mono: true })
    expect(cardTitle(item("table:orders", { name: "orders", summary: "Заказы" }))).toMatchObject({ title: "Заказы", tech: "orders" })
  })

  it("has no file:line and no plan state", async () => {
    const card = await mount(order({ summary: "Принять заказ" }))
    expect(card.textContent).not.toMatch(/orders\.ts|:12/)
    expect(card.textContent).not.toMatch(/план|утвержд|разниц/i)
  })

  it("a card that simply works carries no mark: no dot, no chip, no status word", async () => {
    for (const status of ["live", "found"] as const) {
      const card = await mount(order({ status }))
      expect(card.dataset.deviation).toBe("none")
      expect(card.querySelector('[data-testid="structure-deviation-chip"]')).toBeNull()
      expect(card.querySelector('[data-testid="structure-status-dot"]')).toBeNull()
      expect(card.textContent).not.toMatch(/Работает|Найдено/)
      await act(async () => root?.unmount())
    }
  })

  it("a deviation is said in words with its reason", async () => {
    const planned = await mount(order({ status: "draft" }))
    expect(planned.dataset.deviation).toBe("planned")
    expect(planned.className).toContain("border-dashed")
    // one chip per row: a planned card says its approval state, not the deviation as well
    expect(planned.querySelector('[data-testid="structure-deviation-chip"]')).toBeNull()
    expect(planned.querySelector('[data-testid="card-plan-state"]')!.textContent).toBe("утверждено, не в коде")
    await act(async () => root?.unmount())
    expect((await mount(order({ status: "in_work" }))).querySelector('[data-testid="structure-deviation-chip"]')!.textContent).toBe("агент меняет сейчас")
    await act(async () => root?.unmount())
    expect((await mount(order({ status: "diverged" }))).querySelector('[data-testid="structure-deviation-chip"]')!.textContent).toBe("не сходится с планом")
    await act(async () => root?.unmount())
    // a live card that differs from its plan says so too
    expect((await mount(order({ diff: [{ field: "x", kind: "missing_in_code" }] }))).querySelector<HTMLElement>('[data-testid="structure-deviation-chip"]')!.dataset.deviation).toBe("diverged")
  })
})
