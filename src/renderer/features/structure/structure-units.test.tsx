// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { sampleUnits } from "./structure-fixtures"
import { ServiceSwitch } from "./structure-units"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
const onSelect = vi.fn()
const onDescribe = vi.fn()
async function mount(selected: string[] = [], units = sampleUnits()) {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<ServiceSwitch units={units} selected={selected} onSelect={onSelect} onDescribe={onDescribe} />))
}
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const row = (key: string) => document.querySelector<HTMLElement>(`[data-testid="structure-service"][data-unit="${key}"]`)!
const click = async (el: Element | null) => { expect(el).not.toBeNull(); await act(async () => void (el as HTMLElement).click()) }

beforeEach(() => {
  onSelect.mockClear()
  onDescribe.mockClear()
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

describe("ServiceSwitch", () => {
  it("is nothing at all for a project of one backend", async () => {
    await mount([], sampleUnits().slice(0, 1))
    expect(q("structure-services-switch")).toBeNull()
    await act(async () => root?.unmount())
    await mount([], [])
    expect(q("structure-services-switch")).toBeNull()
  })

  it("closed it is one compact control that names what is shown", async () => {
    await mount()
    expect(q("structure-services-switch")!.textContent).toBe("Все сервисы (4)")
    expect(q("structure-services-list")).toBeNull()
    await act(async () => root?.unmount())
    await mount(["billing"])
    expect(q("structure-services-switch")!.textContent).toBe("billing")
  })

  it("open it lists the services with what each holds, in plain words", async () => {
    await mount()
    await click(q("structure-services-switch"))
    expect(row("api").textContent).toContain("3 действия · 2 таблицы")
    expect(row("billing").textContent).toContain("2 действия · 1 таблица")
    expect(row("reports").textContent).toContain("код этого сервиса не читается сам")
    expect(q("structure-services-list")!.textContent).not.toMatch(/эндпоинт|стек|hono|services\//i)
  })

  it("a service whose catch-all routes could not be read says why and offers the AI description", async () => {
    const units = sampleUnits().map((u) => (u.key === "billing" ? { ...u, dynamicRoutes: true } : u)).map((u) => (u.key === "reports" ? { ...u, recognised: true } : u))
    await mount([], units)
    await click(q("structure-services-switch"))
    expect(row("billing").textContent).toContain("маршруты собираются во время работы — можно описать через ИИ")
    expect(row("api").querySelector('[data-testid="structure-service-dynamic"]')).toBeNull()
    await click(q("structure-service-describe"))
    expect(onDescribe).toHaveBeenCalledTimes(1)
  })

  it("a service known from the plan only says so", async () => {
    const units = sampleUnits().map((u) => (u.key === "worker" ? { ...u, source: "plan" as const } : u))
    await mount([], units)
    await click(q("structure-services-switch"))
    expect(row("worker").textContent).toContain("в плане, ещё не в коде")
  })

  it("a click picks the service, a click on the picked one or «Все сервисы» clears", async () => {
    await mount()
    await click(q("structure-services-switch"))
    await click(row("billing"))
    expect(onSelect).toHaveBeenLastCalledWith(["billing"])
    await act(async () => root?.unmount())
    await mount(["billing"])
    await click(q("structure-services-switch"))
    await click(row("billing"))
    expect(onSelect).toHaveBeenLastCalledWith([])
    await click(q("structure-services-switch"))
    await click(q("structure-services-all"))
    expect(onSelect).toHaveBeenLastCalledWith([])
  })

  it("offers to ask an agent only when some service is not read from code", async () => {
    await mount()
    await click(q("structure-services-switch"))
    await click(q("structure-service-describe"))
    expect(onDescribe).toHaveBeenCalledTimes(1)
    await act(async () => root?.unmount())
    await mount([], sampleUnits().filter((u) => u.recognised))
    await click(q("structure-services-switch"))
    expect(q("structure-service-describe")).toBeNull()
  })

  it("lists the copies in a collapsed group with their folders, never as services", async () => {
    const copies = [
      { name: "billing", dir: "audits/2026-09-15/billing-candidate", of: "billing" },
      { name: "billing", dir: "audits/2026-09-16/billing-candidate", of: "billing" },
    ]
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root!.render(<ServiceSwitch units={sampleUnits()} copies={copies} selected={[]} onSelect={onSelect} />))
    await click(q("structure-services-switch"))
    expect(q("structure-services-switch")!.textContent).toBe("Все сервисы (4)")
    expect(q("structure-copies-toggle")!.textContent).toContain("Копии (2)")
    expect(document.querySelectorAll('[data-testid="structure-copy"]')).toHaveLength(0)
    await click(q("structure-copies-toggle"))
    const shown = Array.from(document.querySelectorAll('[data-testid="structure-copy"]'))
    expect(shown.map((e) => e.getAttribute("title"))).toEqual(copies.map((c) => c.dir))
    expect(shown[0]!.textContent).toContain("audits/2026-09-15/billing-candidate")
    expect(document.querySelectorAll('[data-testid="structure-service"]')).toHaveLength(4)
  })

  it("tells two services with the same name apart by their folder", async () => {
    const units = sampleUnits().map((u) => (u.key === "worker" ? { ...u, name: "billing", dir: "tools/billing" } : u))
    await mount([], units)
    await click(q("structure-services-switch"))
    const labels = Array.from(document.querySelectorAll('[data-testid="structure-service"]')).map((e) => e.querySelector("span span")?.textContent)
    expect(new Set(labels).size).toBe(labels.length)
    expect(labels.some((l) => l?.includes("tools/billing"))).toBe(true)
  })
})
