// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import flows from "../../../main/lib/structure/__fixtures__/logic-golden/flows.json"
import { item } from "./structure-fixtures"

const h = vi.hoisted(() => ({ data: undefined as unknown, loading: false, openPanel: vi.fn() }))
vi.mock("../../lib/trpc", () => ({ trpc: { structure: { flow: { useQuery: () => ({ data: h.data, isLoading: h.loading }) } } } }))
vi.mock("../dock/use-dock", () => ({ useDock: () => ({ openPanel: h.openPanel }) }))

import { FlowPanel } from "./structure-flow-panel"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const KEY = "endpoint:POST /api/v1/orders"
const ev = [{ file: "a.ts", line: 3 }]
const guarded = () => {
  const view = JSON.parse(JSON.stringify((flows as Record<string, any>)[KEY]))
  view.steps.splice(2, 0, { id: "g1", kind: "branch", label: "unavailable.length", cond: "unavailable.length", evidence: ev, confidence: "exact", then: [], exit: { status: 409, errorKind: "custom", code: "product_unavailable", message: "товар недоступен" }, note: { text: "Если товара нет в наличии", source: "ai" } })
  return view
}

let root: Root | null = null
async function mount(variant: "compact" | "wide", it_ = item(KEY, { method: "POST", path: "/api/v1/orders" }), onDescribeSteps?: (i: unknown) => Promise<void>) {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<FlowPanel projectId="p1" item={it_} variant={variant} onDescribeSteps={onDescribeSteps} />))
}
const all = (id: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`))

beforeEach(() => {
  h.data = guarded()
  h.loading = false
  h.openPanel.mockClear()
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

describe("FlowPanel compact", () => {
  it("is a numbered plain list, six steps at a time with a «show all» control", async () => {
    await mount("compact")
    const rows = all("flow-row")
    expect(rows).toHaveLength(6)
    expect(rows[0]!.textContent).toContain("1")
    expect(rows[0]!.textContent).toContain("Проверяем, что покупатель вошёл")
    expect(document.querySelector("[data-testid=flow-diagram]")).toBeNull()
    const more = document.querySelector<HTMLElement>("[data-testid=flow-show-all]")!
    expect(more.textContent).toContain("10")
    await act(async () => void more.click())
    expect(all("flow-row").length).toBeGreaterThan(6)
  })
  it("shows the exit of a guard as a small pill on its row and marks AI descriptions", async () => {
    await mount("compact")
    await act(async () => void document.querySelector<HTMLElement>("[data-testid=flow-show-all]")!.click())
    expect(all("flow-row-exit").map((e) => e.textContent)).toContain("409 · товар недоступен")
    expect(document.body.textContent).toContain("описано ИИ")
  })
  it("code exists but its steps are not read (Flask, FastAPI): says exactly that, never «Кода ещё нет», and offers the AI's description", async () => {
    const flask = item("endpoint:GET /api/p2p/ads", { method: "GET", path: "/api/p2p/ads", status: "found", inCode: true, planned: false, evidence: [{ file: "code/blueprints/p2p_market.py", line: 248 }] })
    h.data = { ...guarded(), hasCode: false, steps: [] }
    const onDescribeSteps = vi.fn(async () => undefined)
    await mount("compact", flask, onDescribeSteps)
    expect(all("flow-nocode")).toHaveLength(0)
    expect(document.body.textContent).not.toContain("Кода ещё нет")
    expect(all("flow-unread")[0]!.textContent).toContain("Шаги пока не прочитаны: для этого языка сканер видит только какие данные трогает")
    expect(all("flow-describe")[0]!.textContent).toBe("Описать шаги (ИИ)")
    await act(async () => void all("flow-describe")[0]!.click())
    expect(onDescribeSteps).toHaveBeenCalledWith(flask)
    expect(all("flow-describe")).toHaveLength(0)
    expect(all("flow-describing")[0]!.textContent).toContain("ИИ описывает шаги")
    // with no way to ask there is only the sentence
    await act(async () => root?.unmount())
    await mount("compact", flask)
    expect(all("flow-unread")).toHaveLength(1)
    expect(all("flow-describe")).toHaveLength(0)
    // once the AI described the steps, they show and the sentence is gone
    await act(async () => root?.unmount())
    h.data = { ...guarded(), hasCode: false, steps: [{ id: "x1", kind: "note", label: "x", text: "Отдаёт объявления", evidence: ev, confidence: "ai" }] }
    await mount("compact", flask)
    expect(all("flow-unread")).toHaveLength(0)
    expect(all("flow-row")[0]!.textContent).toContain("Отдаёт объявления")
  })
  it("says there is no code yet for a draft endpoint and still lists planned steps", async () => {
    h.data = { ...guarded(), hasCode: false, steps: [{ id: "p1", kind: "note", label: "x", text: "Проверим остатки", evidence: ev, confidence: "ai", planned: true }] }
    await mount("compact")
    expect(all("flow-nocode")).toHaveLength(1)
    const row = all("flow-row")[0]!
    expect(row.dataset.planned).toBe("true")
    expect(row.textContent).toContain("Проверим остатки")
  })
  it("shows a muted line when only part of the steps is shown", async () => {
    h.data = { ...guarded(), truncated: true }
    await mount("compact")
    expect(all("flow-truncated")).toHaveLength(1)
  })
})

describe("FlowPanel wide", () => {
  it("draws the guard as a diamond with a side pill, all nodes in one column", async () => {
    await mount("wide")
    const nodes = all("flow-node")
    expect(nodes.length).toBeGreaterThan(4)
    expect(new Set(nodes.map((n) => n.style.left.replace("px", "") + "|" + n.style.width)).size).toBeLessThanOrEqual(3)
    const pills = all("flow-exit")
    const pill = pills.filter((p) => p.textContent?.includes("409"))
    expect(pill).toHaveLength(1)
    expect(document.querySelector("svg polygon")).not.toBeNull()
    // the pill hangs off the right side of the column, it is not a node
    const maxRight = Math.max(...nodes.map((n) => parseFloat(n.style.left) + parseFloat(n.style.width)))
    expect(parseFloat(pill[0]!.style.left)).toBeGreaterThan(maxRight - 1)
  })
  it("shows the stats line and the legend with the AI marker", async () => {
    await mount("wide")
    expect(document.querySelector("[data-testid=flow-stats]")!.textContent).toContain("меняет 2")
    expect(document.querySelector("[data-testid=flow-legend]")!.textContent).toContain("описано ИИ")
  })
  it("keeps labels within five words and no file:line on nodes", async () => {
    await mount("wide")
    for (const n of all("flow-node")) {
      expect((n.querySelector("span")?.textContent ?? "").replace("…", "").trim().split(/\s+/).length).toBeLessThanOrEqual(5)
      expect(n.textContent).not.toMatch(/\.ts:\d+/)
    }
  })
  it("opens the evidence tooltip on a node click, with «Показать в коде»", async () => {
    await mount("wide")
    await act(async () => void all("flow-node")[0]!.click())
    const tip = document.querySelector("[data-testid=flow-tip]")!
    expect(tip.textContent).toContain("auth.ts:5")
    await act(async () => void tip.querySelector<HTMLElement>("[data-testid=flow-show-code]")!.click())
    expect(h.openPanel).toHaveBeenCalledWith("files", { reveal: { kind: "file", path: "apps/api/src/middleware/auth.ts", line: 5 } })
  })
  it("expands a collapsed call on demand", async () => {
    await mount("wide")
    const before = all("flow-node").length
    const toggle = all("flow-toggle").find((b) => b.getAttribute("aria-expanded") === "false")!
    await act(async () => void toggle.click())
    expect(all("flow-node").length).toBe(before + 1)
  })
})
