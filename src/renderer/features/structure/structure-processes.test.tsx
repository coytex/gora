// @vitest-environment jsdom
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import processes from "../../../main/lib/structure/__fixtures__/logic-golden/processes.json"
import autoProcesses from "../../../main/lib/structure/__fixtures__/logic-golden/processes-auto.json"
import { sampleItems } from "./structure-fixtures"

const h = vi.hoisted(() => ({
  data: [] as unknown[],
  rename: vi.fn(async () => ({ ok: true })),
  hide: vi.fn(async () => ({ ok: true })),
  send: vi.fn(async (_c: string, _m: string) => true),
  invalidate: vi.fn(),
  jobStart: vi.fn(async (request: { kind: string; title: string; prompt: string }): Promise<{ ok: true; runId: string; chatId: string; kind: string; already: boolean } | { ok: false; reason: string; message: string }> => ({ ok: true, runId: "run-1", chatId: "main", kind: request.kind, already: false })),
  openHelper: vi.fn(),
  problem: null as string | null,
  hookTarget: null as unknown,
  onFinished: undefined as undefined | ((run: unknown) => void),
}))
vi.mock("../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ structure: { invalidate: h.invalidate, processes: { invalidate: h.invalidate } } }),
    structure: {
      processes: { useQuery: () => ({ data: h.data, isLoading: false, isError: false }) },
      renameProcess: { useMutation: () => ({ mutateAsync: h.rename, isPending: false }) },
      hideProcess: { useMutation: () => ({ mutateAsync: h.hide, isPending: false }) },
    },
  },
}))
vi.mock("../results/use-result-actions", () => ({ sendMessageToChat: h.send }))
vi.mock("../service-jobs/use-service-jobs", async () => {
  const React = await import("react")
  return {
    // A stateful stand-in for the hook: a started job shows as running, a refusal keeps the button
    useServiceJobs: (target: unknown, options: { onFinished?: (run: unknown) => void } = {}) => {
      h.hookTarget = target
      h.onFinished = options.onFinished
      const [running, setRunning] = React.useState<Record<string, string>>({})
      const test = (m: string | ((k: string) => boolean)) => (typeof m === "string" ? (k: string) => k === m : m)
      return {
        start: async (request: { kind: string; title: string; prompt: string }) => {
          const result = await h.jobStart(request as never)
          if (result.ok) setRunning((prev) => ({ ...prev, [request.kind]: result.runId }))
          return result
        },
        running: (m: string | ((k: string) => boolean)) => {
          const kind = Object.keys(running).find(test(m))
          return kind ? { runId: running[kind], serviceJobKind: kind } : null
        },
        problem: () => h.problem,
        open: h.openHelper,
      }
    },
  }
})
vi.mock("../dock/use-dock", () => ({ useDock: () => ({ openPanel: vi.fn() }) }))

import { StructureProcesses } from "./structure-processes"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const P = processes as any[]
const AUTO = autoProcesses as any[]
// one described process plus two real auto ones (the golden holds one «Не вошло в процессы» bucket when a described process exists)
const DATA = [P[0], AUTO.find((p) => p.id === "auto-products"), AUTO.find((p) => p.id === "auto-settings")]
let root: Root | null = null
async function mount(over: Record<string, unknown> = {}) {
  const props = { projectId: "p1", items: sampleItems(), selectedProcessId: null, onSelectProcess: vi.fn(), onSelectEndpoint: vi.fn(), onOpenMap: vi.fn(), showHidden: false, ...over }
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<StructureProcesses {...(props as any)} />))
  return props as any
}
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const all = (id: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`))

beforeEach(() => {
  h.data = DATA
  for (const f of [h.rename, h.hide, h.jobStart, h.openHelper, h.send, h.invalidate]) f.mockClear()
  h.problem = null
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
  vi.useRealTimers()
})

describe("StructureProcesses list", () => {
  it("shows plain cards: the name, how many steps and only what deviates, in words; no «авто» tag, no technical data", async () => {
    await mount()
    const cards = all("process-card")
    expect(cards.map((c) => c.dataset.process)).toEqual(["order-checkout", "auto-products", "auto-settings"])
    expect(cards[0]!.textContent).toContain("Оформление заказа")
    expect(all("process-headline")[0]!.textContent).toMatch(/^17 шагов/)
    expect(all("process-tag")).toHaveLength(0)
    expect(all("process-dot")).toHaveLength(0)
    expect(q("structure-processes")!.textContent).not.toMatch(/авто|описано ИИ|требу|всё работает/)
    expect(cards[0]!.textContent).not.toMatch(/\.ts|POST|GET/)
  })
  it("a process says only its deviations, by reason and with a count", async () => {
    const endpoints = [{ key: "a", label: "a", status: "diverged", resolved: true }, { key: "b", label: "b", status: "draft", resolved: true }, { key: "c", label: "c", status: "found", resolved: true }, { key: "d", label: "d", status: "live", resolved: true }]
    h.data = [{ ...DATA[1], endpoints }]
    await mount()
    const chips = Array.from(q("process-card")!.querySelectorAll<HTMLElement>('[data-testid="structure-deviation-chip"]'))
    expect(chips.map((c) => c.textContent)).toEqual(["не сходится с планом1", "в плане, ещё не в коде1"])
  })
  it("the search narrows the processes by name", async () => {
    await mount({ search: "оформ" })
    expect(all("process-card").map((c) => c.dataset.process)).toEqual(["order-checkout"])
  })
  it("puts auto processes under a «Не вошло в процессы» line when AI ones exist, without the ask block", async () => {
    await mount()
    expect(q("processes-others")).not.toBeNull()
    expect(q("processes-ask")).toBeNull()
  })
  it("with only auto processes shows the ask line and hands the prompt to a background job", async () => {
    h.data = P.filter((p) => p.source === "auto")
    await mount()
    expect(q("processes-ask")!.textContent).toContain("ИИ опишет их простыми словами")
    expect(q("processes-ask-button")!.textContent).toBe("Описать простыми словами (ИИ, ~1 мин)")
    await act(async () => void q("processes-ask-button")!.click())
    expect(h.send).not.toHaveBeenCalled()
    expect(h.jobStart).toHaveBeenCalledTimes(1)
    expect(h.jobStart.mock.calls[0]![0]).toMatchObject({ kind: "structure.processes", title: "Описание процессов" })
    expect(String((h.jobStart.mock.calls[0]![0] as { prompt: string }).prompt)).toContain("describe_process")
    expect(h.hookTarget).toEqual({ projectId: "p1" })
    expect(q("processes-waiting")).not.toBeNull()
    expect(q("processes-ask-button")).toBeNull()
    await act(async () => void q("processes-job-open")!.click())
    expect(h.openHelper).toHaveBeenCalledWith("run-1")
  })
  it("a refused or failed job says why in the ask line and keeps the button", async () => {
    h.data = P.filter((p) => p.source === "auto")
    h.problem = "Нет доступного ИИ для фоновой задачи."
    await mount()
    expect(q("processes-ask")!.textContent).toContain("Нет доступного ИИ")
    expect(q("processes-ask-button")).not.toBeNull()
    expect(q("processes-waiting")).toBeNull()
  })
  it("shows the empty state when there is nothing yet", async () => {
    h.data = []
    await mount({ items: [] })
    expect(q("processes-empty")!.textContent).toContain("Процессы появятся, когда будет код или план")
  })
  it("hides a process from its card, and lists hidden ones only when asked", async () => {
    await mount()
    await act(async () => void all("process-toggle-hidden")[0]!.click())
    expect(h.hide).toHaveBeenCalledWith({ projectId: "p1", id: "order-checkout", hidden: true })
    h.data = [{ ...DATA[0], hidden: true }, ...DATA.slice(1)]
    await act(async () => root!.unmount())
    await mount()
    expect(all("process-card").map((c) => c.dataset.process)).not.toContain("order-checkout")
    await act(async () => root!.unmount())
    await mount({ showHidden: true })
    expect(all("process-card").map((c) => c.dataset.process)).toContain("order-checkout")
  })
  it("opens a process on click", async () => {
    const props = await mount()
    await act(async () => void all("process-card")[1]!.click())
    expect(props.onSelectProcess).toHaveBeenCalledWith("auto-products")
  })
})

describe("StructureProcesses open process", () => {
  it("shows the sequence, renames inline and goes back", async () => {
    const props = await mount({ selectedProcessId: "order-checkout" })
    expect(q("process-title")!.textContent).toBe("Оформление заказа")
    expect(q("structure-sequence")).not.toBeNull()
    await act(async () => void q("process-rename")!.click())
    const input = q("process-rename-input") as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Покупка")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () => void q("process-rename-save")!.click())
    expect(h.rename).toHaveBeenCalledWith({ projectId: "p1", id: "order-checkout", name: "Покупка" })
    await act(async () => void q("process-back")!.click())
    expect(props.onSelectProcess).toHaveBeenCalledWith(null)
  })
  it("hands the back control to the tab's header slot instead of drawing it inline", async () => {
    const slot = vi.fn<(n: ReactNode) => void>()
    await mount({ selectedProcessId: "order-checkout", headerSlot: slot })
    expect(q("process-back")).toBeNull()
    expect(slot).toHaveBeenCalled()
    expect(slot.mock.calls[0]![0]).not.toBeNull()
  })
  it("shows an unresolved endpoint dimmed with «нет такого пути»", async () => {
    h.data = [{ ...P[0], endpoints: [{ key: "x", label: "POST /ghost", status: "draft", resolved: false }] }]
    await mount({ selectedProcessId: "order-checkout" })
    expect(q("process-endpoints")!.textContent).toContain("нет такого пути")
  })

  it("with services picked shows only the processes that touch an endpoint of those services", async () => {
    const first = (DATA[0] as { endpoints: { key: string }[] }).endpoints[0]!.key
    await mount({ endpointScope: new Set([first]) })
    expect(all("process-card")).toHaveLength(1)
    await act(async () => root?.unmount())
    await mount({ endpointScope: new Set(["endpoint:GET /nowhere"]) })
    expect(q("processes-empty")).not.toBeNull()
    await act(async () => root?.unmount())
    await mount({ endpointScope: null })
    expect(all("process-card")).toHaveLength(DATA.length)
  })
})
