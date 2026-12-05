// @vitest-environment jsdom
import { Provider, createStore } from "jotai"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TooltipProvider } from "../../components/ui/tooltip"
import type { BackgroundItem, BackgroundTasks } from "./model"
import { backgroundTasksHiddenBeforeAtomFamily } from "./atoms"

const cancelAll = vi.fn().mockResolvedValue({ cancelled: 2 })
let role: string | undefined
vi.mock("../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ subagents: { backgroundRuns: { invalidate: vi.fn() } } }),
    projectOrchestrator: {
      chatRole: { useQuery: () => ({ data: role }) },
      cancelAll: { useMutation: () => ({ mutateAsync: cancelAll }) },
      cancelTask: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      taskLiveSteps: { useQuery: () => ({ data: null, isLoading: false }) },
    },
    subagents: { cancel: { useMutation: () => ({ mutateAsync: vi.fn() }) } },
    runs: { cancel: { useMutation: () => ({ mutateAsync: vi.fn() }) }, stopBackgroundTask: { useMutation: () => ({ mutateAsync: vi.fn() }) } },
  },
}))
vi.mock("../agents/context/chat-view-visibility", () => ({ useChatViewVisible: () => true }))
vi.mock("../agents/ui/agent-tool-registry", () => ({ AgentToolRegistry: {}, parseMcpToolType: () => null }))
vi.mock("../project-orchestrator/hooks", () => ({ useOpenLocalChat: () => vi.fn() }))
vi.mock("../project-orchestrator/task-actions", () => ({ TaskAttentionActions: () => null, useRefreshTasks: () => vi.fn() }))
vi.mock("./use-background-tasks", () => ({ useBackgroundTasks: vi.fn() }))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))

import { BackgroundTasksActions, BackgroundTasksBody, findSelectedItem, isSelectedItem } from "./background-tasks-body"
import { useBackgroundTasks } from "./use-background-tasks"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
beforeEach(() => {
  role = undefined
  cancelAll.mockClear()
  localStorage.clear()
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

const item = (over: Partial<BackgroundItem>): BackgroundItem =>
  ({
    id: "i",
    kind: "task",
    title: "Задача",
    status: "running",
    provider: "claude-code",
    startedAt: Date.now() - 5_000,
    children: [],
    ...over,
  }) as BackgroundItem

async function render(tasks: Partial<BackgroundTasks>, store = createStore(), selectedTaskId: string | null = null, onOpen?: (item: BackgroundItem) => void) {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () =>
    root!.render(
      <Provider store={store}>
        <TooltipProvider>
          <BackgroundTasksBody chatId="chat-1" tasks={{ running: [], finished: [], ...tasks } as BackgroundTasks} selectedTaskId={selectedTaskId} onOpen={onOpen} />
        </TooltipProvider>
      </Provider>,
    ),
  )
  return store
}
const text = () => document.body.textContent ?? ""
const labelled = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)

describe("BackgroundTasksBody", () => {
  it("a row that knows its model names it; a model-less row in a one-provider list stays bare", async () => {
    await render({ running: [item({ id: "a", title: "Задача", model: null }), item({ id: "b", title: "Помощник", kind: "run", model: "opus" })] })
    const labels = Array.from(document.body.querySelectorAll("span[title]")).map((el) => el.getAttribute("title")).filter((title) => title?.includes("Claude"))
    expect(labels).toHaveLength(1)
  })

  it("says there is nothing running", async () => {
    await render({})
    expect(text()).toContain("Фоновых задач нет")
  })

  it("lists running and finished items under their headings", async () => {
    await render({
      running: [item({ id: "a", title: "npm test --watch" })],
      finished: [item({ id: "b", title: "Ревью диффа", status: "done" })],
    })
    expect(text()).toContain("Выполняется")
    expect(text()).toContain("npm test --watch")
    expect(text()).toContain("Завершено")
    expect(text()).toContain("Ревью диффа")
  })

  it("has no title bar, expand or close button: the dock header and the strip own those", async () => {
    await render({ running: [item({ id: "a" })] })
    expect(text()).not.toContain("Фоновые задачи")
    for (const label of ["Закрыть", "Развернуть", "Свернуть"]) expect(labelled(label)).toBeNull()
  })

  it("has no toolbar when there is nothing to stop or clear", async () => {
    await render({ running: [item({ id: "a" })] })
    expect(labelled("Очистить завершённые")).toBeNull()
    expect(labelled("Остановить все задачи")).toBeNull()
  })

  it("«Очистить завершённые» hides what is finished until now, per chat", async () => {
    const store = await render({ finished: [item({ id: "b", status: "done", finishedAt: Date.now() + 60_000 })] })
    const finishedAt = Date.now() + 60_000
    await act(async () => labelled("Очистить завершённые")!.click())
    const hidden = store.get(backgroundTasksHiddenBeforeAtomFamily("chat-1"))
    expect(hidden).toBeGreaterThanOrEqual(finishedAt - 1000)
  })

  it("has no toolbar row of its own: «Остановить все» lives in the section header, «Очистить» beside «Завершено»", async () => {
    role = "orchestrator"
    await render({ running: [item({ id: "a", kind: "task" })], finished: [item({ id: "b", status: "done" })] })
    expect(labelled("Остановить все задачи")).toBeNull()
    const clear = labelled("Очистить завершённые")!
    expect(clear.textContent).toBe("Очистить")
    expect(clear.closest("section")!.textContent).toContain("Завершено")
  })

  it("«Остановить все задачи» in the header appears only for an orchestrator chat with a running task", async () => {
    const tasks = { running: [item({ id: "a", kind: "task" })], finished: [] } as BackgroundTasks
    vi.mocked(useBackgroundTasks).mockReturnValue(tasks)
    const mountActions = async () => {
      root = createRoot(document.body.appendChild(document.createElement("div")))
      await act(async () =>
        root!.render(
          <Provider store={createStore()}>
            <TooltipProvider>
              <BackgroundTasksActions chatId="chat-1" />
            </TooltipProvider>
          </Provider>,
        ),
      )
    }
    await mountActions()
    expect(labelled("Остановить все задачи")).toBeNull()
    await act(async () => root?.unmount())
    root = null
    document.body.innerHTML = ""
    role = "orchestrator"
    await mountActions()
    await act(async () => labelled("Остановить все задачи")!.click())
    expect(cancelAll).toHaveBeenCalledWith({ chatId: "chat-1" })
    vi.mocked(useBackgroundTasks).mockReturnValue({ running: [], finished: [] })
    await act(async () => root?.unmount())
    root = null
    document.body.innerHTML = ""
    await mountActions()
    expect(labelled("Остановить все задачи")).toBeNull()
  })
})

describe("a task card in the chat opens the tab with that task", () => {
  const task = (id: string, title: string, extra: Partial<BackgroundItem> = {}) =>
    item({ id: `task:${id}`, title, task: { id } as never, output: `Вывод ${title}`, ...extra })

  it("highlights the task and opens its details", async () => {
    await render({ running: [task("t1", "Первая"), task("t2", "Вторая")] }, createStore(), "t2")
    const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-selected]"))
    expect(rows).toHaveLength(1)
    expect(rows[0]!.textContent).toContain("Вторая")
    expect(text()).toContain("Вывод Вторая")
    expect(text()).not.toContain("Вывод Первая")
  })

  it("finds it among the finished ones too", async () => {
    await render({ finished: [task("t3", "Старая", { status: "done" })] }, createStore(), "t3")
    expect(document.querySelector("[data-selected]")?.textContent).toContain("Старая")
    expect(text()).toContain("Вывод Старая")
  })

  it("brings the row into view", async () => {
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    await render({ running: [task("t1", "Первая")] }, createStore(), "t1")
    expect(scroll).toHaveBeenCalled()
    // @ts-expect-error restore jsdom's lack of the method
    delete Element.prototype.scrollIntoView
  })

  it("selects nothing without an id, or for an id that is not listed", async () => {
    await render({ running: [task("t1", "Первая")] }, createStore(), null)
    expect(document.querySelector("[data-selected]")).toBeNull()
    await act(async () => root?.unmount())
    root = null
    document.body.innerHTML = ""
    await render({ running: [task("t1", "Первая")] }, createStore(), "nope")
    expect(document.querySelector("[data-selected]")).toBeNull()
  })

  it("isSelectedItem knows the three spellings of a task id", () => {
    expect(isSelectedItem({ id: "task:7", task: null }, "7")).toBe(true)
    expect(isSelectedItem({ id: "x", task: { id: "7" } as never }, "7")).toBe(true)
    expect(isSelectedItem({ id: "7", task: null }, "7")).toBe(true)
    expect(isSelectedItem({ id: "task:8", task: null }, "7")).toBe(false)
    expect(isSelectedItem({ id: "task:7", task: null }, null)).toBe(false)
  })
})

describe("opening a row in the panel", () => {
  it("a click on the title opens the helper instead of the task chat", async () => {
    const onOpen = vi.fn()
    await render({ running: [item({ id: "task:t1", title: "Верстка", openChatId: "chat-7" })] }, createStore(), null, onOpen)
    await act(async () => document.querySelector<HTMLButtonElement>("button.min-w-0")!.click())
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "task:t1" }))
  })

  it("finds the selected row among the children too", () => {
    const child = item({ id: "run:r9" })
    const tasks = { running: [item({ id: "task:t1", children: [child] })], finished: [] } as BackgroundTasks
    expect(findSelectedItem(tasks, "run:r9")).toBe(child)
    expect(findSelectedItem(tasks, "run:none")).toBeNull()
    expect(findSelectedItem(tasks, null)).toBeNull()
  })
})
