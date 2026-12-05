import { describe, expect, it } from "vitest"
import { buildProjectRows, compareSidebarChats, mainChatSignals, orderedChatIds, projectTaskSignals, splitProjectRows, taskStripCounts, taskStripSummary, type OverviewProject } from "../project-rows"
import type { SidebarChat } from "../project-chat-row"

const task = (id: string, title: string, status: string) =>
  ({ id, title, status, taskChatId: `chat-${id}`, provider: "claude-code" }) as OverviewProject["tasks"][number]

const project = (id: string, name: string, tasks: OverviewProject["tasks"]) =>
  ({ id, name, path: `/p/${id}`, projectChatId: `main-${id}`, tasks }) as unknown as OverviewProject

const chat = (id: string, projectId: string): SidebarChat => ({ id, name: id, branch: null, updatedAt: new Date(0), projectId })

describe("project rows", () => {
  const overview = [
    project("orders", "orders", [task("a", "Acme: TON", "running"), task("b", "Acme: lobby", "done")]),
    project("home", "Home", []),
  ]
  // chats.list returns the task chats too (named after their task): they live in «Фоновые задачи», not under the project.
  const chats = new Map([["orders", [
    chat("side", "orders"), chat("main-orders", "orders"), chat("chat-a", "orders"),
    { ...chat("chat-b", "orders"), name: "Acme: lobby" },
  ]]])

  it("puts the main chat first and lists neither it nor the task chats as plain chats", () => {
    const rows = buildProjectRows(overview, chats, "")
    expect(rows[0]?.chats.map(c => c.id)).toEqual(["side"])
    expect(orderedChatIds(rows)).toEqual(["main-orders", "side", "main-home"])
  })

  it("shows the main chat only for projects whose name matches the search", () => {
    const rows = buildProjectRows(overview, chats, "side")
    expect(rows).toHaveLength(1)
    expect(rows[0]?.showMainChat).toBe(false)
    expect(orderedChatIds(rows)).toEqual(["side"])
    expect(orderedChatIds(buildProjectRows(overview, chats, "home"))).toEqual(["main-home"])
    // A search still finds a task chat by its task title.
    expect(orderedChatIds(buildProjectRows(overview, chats, "lobby"))).toEqual(["chat-b"])
    expect(orderedChatIds(buildProjectRows(overview, chats, "ton"))).toEqual(["chat-a"])
  })

  describe("failed and dismissed tasks", () => {
    const failed = { ...task("f", "Model task", "failed"), attention: { kind: "failed", reason: "ошибка: модель недоступна", since: 1, error: "Model \"gpt-6.1-sol[xhigh]\" is not available", modelUnavailable: true }, dismissed: false } as OverviewProject["tasks"][number]
    const dismissed = { ...task("d", "Dismissed", "cancelled"), attention: null, dismissed: true } as OverviewProject["tasks"][number]
    const waiting = { ...task("w", "Waiting", "needs_input"), attention: { kind: "needs_input", reason: "ждёт ответа владельца", since: 1, error: null, modelUnavailable: false } } as OverviewProject["tasks"][number]

    it("never counts a failed task as active nor lights the dot, but keeps its reason for the tooltip", () => {
      const signals = projectTaskSignals([failed, dismissed])
      expect(signals).toMatchObject({ activeCount: 0, needsInput: false, running: false, failed: 1 })
      expect(signals.reasons).toEqual(["Model task: ошибка: модель недоступна"])
    })

    it("counts the Tasks strip without failed tasks among active or needs input", () => {
      const counts = taskStripCounts([failed, dismissed, waiting])
      expect(counts).toEqual({ running: 0, needsInput: 1, waiting: 0, failed: 1, finished: 1 })
      expect(taskStripSummary(counts)).toBe("1 ждёт ответа · 1 с ошибкой · 1 завершена")
      expect(taskStripSummary(taskStripCounts([failed]))).toBe("1 с ошибкой")
      expect(taskStripSummary({ running: 2, needsInput: 1, waiting: 3, failed: 1, finished: 21 }))
        .toBe("2 выполняются · 1 ждёт ответа · 3 в очереди · 1 с ошибкой · 21 завершена")
      expect(taskStripSummary({ running: 1, needsInput: 2, waiting: 0, failed: 0, finished: 0 })).toBe("1 выполняется · 2 ждут ответа")
      expect(taskStripSummary({ running: 0, needsInput: 0, waiting: 0, failed: 0, finished: 22 })).toBe("22 завершены")
      expect(taskStripSummary({ running: 0, needsInput: 0, waiting: 0, failed: 0, finished: 25 })).toBe("25 завершено")
      expect(projectTaskSignals([waiting])).toMatchObject({ activeCount: 1, needsInput: true, reasons: ["Waiting: ждёт ответа владельца"] })
    })
  })
})

describe("sidebar chat order", () => {
  const at = (id: string, created: number | null, updated: number) =>
    ({ id, name: id, branch: null, projectId: "p", createdAt: created === null ? null : new Date(created), updatedAt: new Date(updated) }) satisfies SidebarChat

  it("orders by creation, so an agent finishing work does not move its row", () => {
    const older = at("older", 1_000, 1_000)
    const newer = at("newer", 2_000, 2_000)
    expect([older, newer].sort(compareSidebarChats).map((c) => c.id)).toEqual(["newer", "older"])
    // the older chat just got a reply: it is still below the newer one
    const touched = { ...older, updatedAt: new Date(9_000) }
    expect([touched, newer].sort(compareSidebarChats).map((c) => c.id)).toEqual(["newer", "older"])
  })

  it("falls back to the last activity without a creation time, and is stable for equal times", () => {
    expect([at("a", null, 1), at("b", null, 5)].sort(compareSidebarChats).map((c) => c.id)).toEqual(["b", "a"])
    expect([at("y", 5, 5), at("x", 5, 5)].sort(compareSidebarChats).map((c) => c.id)).toEqual(["x", "y"])
  })
})

describe("the dot on «Главный чат»", () => {
  const p = { projectChatId: "main", tasks: [task("t1", "Task", "running")] } as unknown as Pick<OverviewProject, "projectChatId" | "tasks">
  const none = { loading: new Set<string>(), waiting: () => false }

  it("is not lit by the work or the questions of the project's other chats (they are rows with their own dots)", () => {
    const idle = { projectChatId: "main", tasks: [] } as unknown as Pick<OverviewProject, "projectChatId" | "tasks">
    const s = mainChatSignals(idle, ["c1", "c2"], { loading: new Set(["c1"]), waiting: (id) => id === "c2" })
    expect(s.running).toBe(false)
    expect(s.needsYou).toBe(false)
    // the folded heading still says that something in the project is going on
    expect(s.anyRunning).toBe(true)
    expect(s.anyNeedsYou).toBe(true)
  })

  it("is lit by its own chat and by its task chats", () => {
    expect(mainChatSignals(p, [], none).running).toBe(true)
    expect(mainChatSignals(p, [], { loading: new Set(["chat-t1"]), waiting: () => false }).running).toBe(true)
    const waiting = mainChatSignals({ projectChatId: "main", tasks: [] } as never, [], { loading: new Set(), waiting: (id) => id === "main" })
    expect(waiting.needsYou).toBe(true)
    expect(waiting.waitingCount).toBe(1)
    expect(mainChatSignals({ projectChatId: "main", tasks: [] } as never, [], { loading: new Set(["main"]), waiting: () => false }).running).toBe(true)
  })

  it("stays dark with nothing going on", () => {
    const s = mainChatSignals({ projectChatId: "main", tasks: [] } as never, ["c1"], none)
    expect(s).toEqual({ needsYou: false, running: false, waitingCount: 0, anyNeedsYou: false, anyRunning: false })
  })
})

describe("splitProjectRows", () => {
  it("keeps private projects out of the normal list and in their own group, in the same order", () => {
    const priv = (id: string) => ({ ...project(id, id, []), visibility: "private" }) as unknown as OverviewProject
    const overview = [project("a", "a", []), priv("p1"), project("b", "b", []), priv("p2")]
    const rows = buildProjectRows(overview, new Map(), "")
    const { normal, private: hidden } = splitProjectRows(rows)
    expect(normal.map(row => row.project.id)).toEqual(["a", "b"])
    expect(hidden.map(row => row.project.id)).toEqual(["p1", "p2"])
    // the keyboard order is normal first, then private
    expect(orderedChatIds([...normal, ...hidden])).toEqual(["main-a", "main-b", "main-p1", "main-p2"])
  })

  it("search still finds a private project, inside the private group", () => {
    const overview = [project("a", "alpha", []), { ...project("p1", "alpha-secret", []), visibility: "private" } as unknown as OverviewProject]
    const { normal, private: hidden } = splitProjectRows(buildProjectRows(overview, new Map(), "alpha"))
    expect(normal).toHaveLength(1)
    expect(hidden).toHaveLength(1)
  })
})
