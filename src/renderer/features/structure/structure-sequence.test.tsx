// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import processes from "../../../main/lib/structure/__fixtures__/logic-golden/processes.json"

vi.mock("../../lib/trpc", () => ({ trpc: {} }))
vi.mock("../dock/use-dock", () => ({ useDock: () => ({ openPanel: vi.fn() }) }))

import { StructureSequence } from "./structure-sequence"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})
const all = (id: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`))

describe("StructureSequence", () => {
  const base: any = (processes as any[])[0]
  const withExit = () => ({ ...base, items: [base.items[0], { t: "frag", id: "fx", kind: "alt", cond: "товара нет", items: [{ t: "msg", id: "ex", from: "api", to: base.actors[0].id, kind: "return", label: "409 товар недоступен", dashed: true, confidence: "exact", status: "ok" }] }, ...base.items.slice(1)] })
  async function mount(p: any, onSelect = vi.fn()) {
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root!.render(<StructureSequence process={p} onSelectEndpoint={onSelect} />))
    return onSelect
  }

  it("draws one lane per actor and a transaction fragment", async () => {
    await mount(base)
    expect(all("seq-lane").map((l) => l.textContent)).toEqual(["@shop/web", "API", "БД", "api.payments.example"])
    expect(all("seq-frag").map((f) => f.dataset.kind)).toContain("tx")
  })
  it("shows the AI sentence under the arrow and keeps dashed replies", async () => {
    await mount(base)
    expect(all("seq-note").map((n) => n.textContent)).toContain("Создаём заказ")
    expect(all("seq-msg").some((m) => m.dataset.dashed === "true")).toBe(true)
  })
  it("draws an error answer inside an alt as a side exit pill", async () => {
    await mount(withExit())
    expect(all("seq-exit").map((e) => e.textContent)).toEqual(["409 товар недоступен"])
    expect(all("seq-frag").map((f) => f.dataset.kind)).toContain("alt")
  })
  it("selects the endpoint of a clicked message", async () => {
    const onSelect = await mount(base)
    await act(async () => void all("seq-msg").find((m) => m.title.startsWith("POST"))!.click())
    expect(onSelect).toHaveBeenCalledWith("endpoint:POST /api/v1/orders")
  })
  it("says so when a process has no steps", async () => {
    await mount({ ...base, items: [] })
    expect(all("seq-empty")).toHaveLength(1)
  })
})
