// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { appStore } from "../../../../../lib/jotai-store"
import type { WpProject } from "../../../../work-projects/work-projects-model"
import { initialSnapshot } from "../../phone-model"
import { phoneNavAtom, resetPhoneNav, startPhoneHistory } from "../../phone-nav"
import { AgentsSheet } from "./agents-sheet"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const cancelAll = vi.fn()
const stamp = (minutes: number) => new Date(Date.now() - minutes * 60_000)
const projects: WpProject[] = [{
  project: { id: "p1", name: "Gora Mobile" } as WpProject["project"],
  state: "wait", lastActivity: null,
  chats: [
    { id: "main", name: "Главный чат", branch: null, updatedAt: null, state: "work", isMain: true },
    { id: "c1", name: "Собрать токены", branch: null, updatedAt: stamp(14), state: "wait", isMain: false },
    { id: "c2", name: "Проверить миграции", branch: null, updatedAt: stamp(6), state: "work", isMain: false },
    { id: "c3", name: "Нижняя панель", branch: null, updatedAt: stamp(90), state: "idle", isMain: false },
  ],
}]
vi.mock("../../../../../lib/i18n", () => ({ useT: () => (key: string, vars?: Record<string, unknown>) => (vars ? `${key} ${JSON.stringify(vars)}` : key) }))
vi.mock("../../../../work-projects/use-work-projects-data", () => ({ useWorkProjectsData: () => ({ projects, isLoading: false, error: false, refetch: () => {}, chatsByProject: new Map() }) }))
vi.mock("../../use-phone-agents", () => ({ usePhoneAgents: () => ({ running: 0, waiting: 0, rows: [] }) }))
vi.mock("../../../../../lib/trpc", () => ({ trpcUntypedClient: { mutation: (path: string, input: unknown) => { cancelAll(path, input); return Promise.resolve({}) } } }))

let host: HTMLDivElement
let root: Root
let stop = () => {}
const close = vi.fn()
beforeEach(() => {
  close.mockClear(); cancelAll.mockClear()
  window.history.replaceState(null, "", "/")
  resetPhoneNav(initialSnapshot("home"))
  stop = startPhoneHistory()
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); stop() })
const render = () => act(async () => root.render(<AgentsSheet params={{}} close={close} />))
const rows = () => Array.from(host.querySelectorAll<HTMLButtonElement>(".gora-ag-row"))

describe("AgentsSheet", () => {
  it("shows waiting first with «Ответить», running with a spinner, and the finished block", async () => {
    await render()
    expect(host.querySelector(".gora-ag-title")?.textContent).toContain("3")
    const items = Array.from(host.querySelectorAll<HTMLElement>(".gora-ag-item"))
    expect(items.map((i) => i.dataset.state)).toEqual(["wait", "work", "work", "done"])
    expect(items[0]!.querySelector(".gora-ag-reply")).not.toBeNull()
    expect(items[1]!.querySelector(".gora-pill-spin")).not.toBeNull()
    expect(host.querySelector(".gora-ag-sub-title")).not.toBeNull()
  })

  it("a tap on a row opens that chat in its project (the sheet's own history entry is replaced) and closes the sheet", async () => {
    await render()
    await act(async () => { rows()[0]!.click() })
    const top = appStore.get(phoneNavAtom).stack.at(-1)
    expect(top).toMatchObject({ kind: "project", projectId: "p1", chatId: "c1", segment: "chat" })
    expect(close).toHaveBeenCalled()
  })

  it("«Все агенты и роли» opens the agents section", async () => {
    await render()
    await act(async () => { host.querySelector<HTMLButtonElement>(".gora-ag-all")!.click() })
    expect(appStore.get(phoneNavAtom).stack.at(-1)).toMatchObject({ kind: "section", section: "agents" })
  })

  it("stop is offered only for the main chat of a project, and stops its tasks", async () => {
    await render()
    const stops = host.querySelectorAll<HTMLButtonElement>(".gora-ag-stop")
    expect(stops).toHaveLength(1)
    await act(async () => { stops[0]!.click() })
    await act(async () => { await new Promise<void>((r) => setTimeout(r, 20)) })
    expect(cancelAll).toHaveBeenCalledWith("projectOrchestrator.cancelAll", { chatId: "main" })
  })

  it("the ✕ closes the sheet", async () => {
    await render()
    await act(async () => { host.querySelector<HTMLButtonElement>(".gora-ps-close")!.click() })
    expect(close).toHaveBeenCalled()
  })
})
