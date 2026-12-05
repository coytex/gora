// @vitest-environment jsdom
import { Provider, createStore } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { AutomationView } from "../../../../shared/automations/types"

const state = vi.hoisted(() => ({
  list: [] as unknown[],
  listInput: null as unknown,
  setStatus: vi.fn(),
  create: vi.fn(async (input: unknown) => ({ id: "new", trigger: (input as { trigger: unknown }).trigger })),
}))

vi.mock("../../../lib/trpc", () => {
  const anything: unknown = new Proxy(function () {}, { get: () => anything, apply: () => Promise.resolve() })
  const idle = { useMutation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(async () => ({})), isPending: false }) }
  return {
    trpc: {
      useUtils: () => anything,
      automations: {
        list: { useQuery: (input: unknown) => { state.listInput = input; return { data: state.list, isLoading: false } } },
        get: { useQuery: () => ({ data: undefined }) },
        runs: { useQuery: () => ({ data: [] }) },
        setStatus: { useMutation: () => ({ mutate: state.setStatus, isPending: false }) },
        create: { useMutation: () => ({ mutateAsync: state.create, isPending: false }) },
        update: idle, delete: idle, runNow: idle, rotateWebhook: idle, revokeWebhook: idle,
      },
      projects: { list: { useQuery: () => ({ data: [{ id: "p1", name: "Shop" }] }) } },
      models: { catalog: { useQuery: () => ({ data: { providers: [] } }) } },
    },
  }
})
vi.mock("../../sidebar/unfold-sidebar-button", () => ({ UnfoldSidebarButton: () => null }))
vi.mock("../../sidebar/use-open-chat", () => ({ useOpenChat: () => async () => {} }))

import { AutomationsPage } from "../automations-page"
import { automationSheetAtom, automationsProjectFilterAtom } from "../automations-state"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }

const view = (extra: Partial<AutomationView> = {}): AutomationView => ({
  id: "a1", name: "Утренняя сводка", prompt: "Собери сводку", target: { kind: "hub" }, projectName: null,
  engine: { provider: null, model: null, effort: null }, trigger: { kind: "schedule", schedule: { kind: "weekdays", time: "07:18" } }, timeZone: "Europe/Moscow",
  delivery: { desktop: true, mobile: true }, status: "active", nextRunAt: Date.now() + 3_600_000, pausedReason: null, maxRunsPerDay: 24, lastRunAt: null, lastStatus: null, running: false,
  templateId: null, webhook: null, createdAt: 0, updatedAt: 0, ...extra,
})

let root: Root | null = null
let host: HTMLDivElement | null = null
let store = createStore()
function mount() {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  act(() => root!.render(<Provider store={store}><AutomationsPage /></Provider>))
}
const click = (el: Element | null | undefined) => act(async () => { el!.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
const text = (selector: string) => document.querySelector(selector)?.textContent ?? ""
const tab = (name: string) => Array.from(document.querySelectorAll('[role="tab"]')).find((el) => el.textContent?.startsWith(name))
const button = (name: string, scope: ParentNode = document) => Array.from(scope.querySelectorAll("button")).find((el) => el.textContent?.trim() === name)

beforeEach(() => { store = createStore(); state.list = []; state.setStatus.mockClear(); state.create.mockClear() })
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; document.body.innerHTML = "" })

describe("«Автоматизации»", () => {
  it("empty: a clear «Создать» button with the gallery under it", async () => {
    mount()
    expect(text("[data-automation-empty]")).toContain("Автоматизаций пока нет")
    expect(button("Создать", document.querySelector("[data-automation-empty]")!)).toBeTruthy()
    const gallery = document.querySelector("[data-automation-gallery]")!
    expect(gallery.textContent).toContain("Работа и проекты")
    expect(gallery.textContent).toContain("Жизнь")
    expect(gallery.querySelectorAll("[data-template]").length).toBeGreaterThanOrEqual(16)
    // Each card: an icon of the app's set (never an emoji), a title, one line and the default schedule.
    const card = gallery.querySelector('[data-template="morningBrief"]')!
    expect(card.querySelector("svg")).toBeTruthy()
    expect(card.textContent).toContain("Утренняя сводка")
    expect(card.textContent).toContain("Ежедневно в 7:30")
    expect(gallery.textContent).not.toMatch(/\p{Extended_Pictographic}/u)

    await click(button("Создать", document.querySelector("[data-automation-empty]")!))
    expect(store.get(automationSheetAtom)?.form).toMatchObject({ id: null, name: "", target: "hub" })
    expect(text("[data-automation-sheet]")).toContain("Новая автоматизация")
  })

  it("«Ваши»: name, where it runs, the schedule line, the next run, a dot and a switch that pauses", async () => {
    state.list = [
      view(),
      view({ id: "a2", name: "Заметки о выпуске", target: { kind: "project", projectId: "p1", chat: "new" }, projectName: "Shop", trigger: { kind: "commit" }, nextRunAt: null }),
      view({ id: "a3", name: "Проверка сайта", status: "paused", nextRunAt: null, trigger: { kind: "schedule", schedule: { kind: "weekly", time: "09:00", days: [1] } } }),
    ]
    mount()
    const rows = Array.from(document.querySelectorAll("[data-automation]"))
    expect(rows).toHaveLength(3)
    expect(rows[0]!.textContent).toContain("Утренняя сводка")
    expect(rows[0]!.textContent).toContain("Хаб · По будням в 7:18")
    expect(rows[0]!.textContent).toContain("Следующий запуск:")
    expect(rows[0]!.getAttribute("data-tone")).toBe("active")
    expect(rows[1]!.textContent).toContain("Shop · новый чат каждый раз · Когда коммит в main")
    expect(rows[1]!.textContent).toContain("Запускается по событию")
    expect(rows[2]!.textContent).toContain("Еженедельно: пн, в 9:00")
    expect(rows[2]!.textContent).toContain("Приостановлена")
    expect(rows[2]!.getAttribute("data-tone")).toBe("paused")
    expect(document.querySelector("[data-automation-empty]")).toBeNull()

    const switches = Array.from(document.querySelectorAll('[role="switch"]'))
    expect(switches.map((el) => el.getAttribute("aria-checked"))).toEqual(["true", "true", "false"])
    await click(switches[0])
    expect(state.setStatus).toHaveBeenCalledWith({ id: "a1", status: "paused" })
    await click(switches[2])
    expect(state.setStatus).toHaveBeenLastCalledWith({ id: "a3", status: "active" })

    // A click on the row opens its sheet with the fields filled and the run history.
    await click(rows[1]!.querySelector("button"))
    expect(store.get(automationSheetAtom)?.form).toMatchObject({ id: "a2", target: "project", projectId: "p1", mode: "event", event: "commit" })
    const sheet = document.querySelector("[data-automation-sheet]")!
    expect(sheet.textContent).toContain("Запустить сейчас")
    expect(sheet.querySelector("[data-automation-history]")!.textContent).toContain("Запусков ещё не было.")
  })

  it("«Шаблоны»: a card prefills «Новая автоматизация» for the owner to adjust and save", async () => {
    state.list = [view()]
    mount()
    await click(tab("Шаблоны"))
    expect(document.querySelectorAll("[data-automation]")).toHaveLength(0)
    await click(document.querySelector('[data-template="financeWeek"]'))
    expect(store.get(automationSheetAtom)?.form).toMatchObject({ id: null, name: "Сводка финансов за неделю", target: "hub", scheduleKind: "weekly", days: [0], time: "19:00", templateId: "financeWeek" })
    const sheet = document.querySelector("[data-automation-sheet]")!
    expect(sheet.querySelector<HTMLInputElement>("input")!.value).toBe("Сводка финансов за неделю")
    expect(sheet.querySelector("textarea")!.value).toContain("Финансы")
    expect(text("[data-automation-preview]")).toMatch(/^Еженедельно: вс, в 19:00 · следующий запуск: /)
    // Nothing is created until the owner presses «Создать».
    expect(state.create).not.toHaveBeenCalled()
    await click(button("Создать", sheet))
    expect(state.create).toHaveBeenCalledTimes(1)
    expect(state.create.mock.calls[0]![0]).toMatchObject({ name: "Сводка финансов за неделю", target: { kind: "hub" }, trigger: { kind: "schedule", schedule: { kind: "weekly", days: [0], time: "19:00" } }, templateId: "financeWeek" })
  })

  it("an automation that stopped itself on its daily cap says so in the list", () => {
    state.list = [view({ status: "paused", nextRunAt: null, pausedReason: { kind: "daily-cap", count: 24 } })]
    mount()
    const row = document.querySelector("[data-automation]")!
    expect(row.getAttribute("data-tone")).toBe("capped")
    expect(row.querySelector("[data-automation-next]")!.textContent).toBe("Остановлена: 24 запуска за сутки")
    expect(row.querySelector('[role="switch"]')!.getAttribute("aria-checked")).toBe("false")
  })

  it("opened for one project, lists only that project's automations", () => {
    store.set(automationsProjectFilterAtom, "p1")
    mount()
    expect(state.listInput).toEqual({ projectId: "p1" })
    expect(text("[data-automation-empty]")).toContain("В этом проекте автоматизаций пока нет.")
    // The gallery under the empty state is for the general page.
    expect(document.querySelector("[data-automation-gallery]")).toBeNull()
  })
})
