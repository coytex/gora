// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { BackgroundItem } from "./model"

const openChat = vi.fn()
let liveSteps: unknown = null
let activity: { data: unknown; isLoading: boolean; isSuccess: boolean } = { data: null, isLoading: false, isSuccess: true }
vi.mock("../../lib/trpc", () => ({
  trpc: {
    projectOrchestrator: { taskLiveSteps: { useQuery: () => ({ data: liveSteps, isLoading: false }) } },
    subagents: { runActivity: { useQuery: () => activity } },
    goraAgents: { list: { useQuery: () => ({ data: [] }) } },
    chats: {
      getMeta: { useQuery: () => ({ data: undefined, isLoading: false }) },
      getSubChatMessagesPage: { useQuery: () => ({ data: undefined, isLoading: false }) },
    },
  },
}))
vi.mock("../project-orchestrator/hooks", () => ({ useOpenLocalChat: () => openChat }))
vi.mock("../agents/ui/agent-tool-row", () => ({ ToolRow: ({ part }: { part: { type: string } }) => <div data-row>{part.type}</div> }))
vi.mock("../agents/ui/agent-thinking-tool", () => ({ AgentThinkingTool: () => <div data-thinking /> }))
vi.mock("../../components/chat-markdown-renderer", () => ({ ChatMarkdownRenderer: ({ content }: { content: string }) => <p>{content}</p> }))
vi.mock("../../components/ui/icon-action", () => ({
  IconAction: ({ label, onClick, children }: { label: string; onClick?: () => void; children: React.ReactNode }) => <button aria-label={label} onClick={onClick}>{children}</button>,
}))

import { HelperDetail } from "./helper-detail"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

const item = (over: Partial<BackgroundItem>): BackgroundItem =>
  ({ id: "run:r1", kind: "run", title: "Найти фото", status: "running", provider: "kimi", startedAt: 0, finishedAt: null, reason: null, children: [], openChatId: null, output: null, ...over }) as BackgroundItem

async function render(it: BackgroundItem, onBack = vi.fn()) {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<HelperDetail item={it} now={5_000} onBack={onBack} />))
  return onBack
}

describe("HelperDetail", () => {
  it("shows the task, the live dot and the steps of a running run, and goes back", async () => {
    activity = {
      isLoading: false,
      isSuccess: true,
      data: { agentName: "Galli", events: [
        { seq: 1, at: 1, type: "tool-start", toolCallId: "a", toolName: "Bash", input: {} },
        { seq: 2, at: 2, type: "text-delta", text: "привет" },
      ] },
    }
    const onBack = await render(item({}))
    const text = document.body.textContent ?? ""
    expect(text).toContain("Galli")
    expect(text).toContain("Задача: Найти фото")
    expect(text).toContain("Шагов: 1")
    expect(text).toContain("привет")
    expect(document.querySelector("[data-helper-live]")).not.toBeNull()
    expect(document.querySelectorAll("[data-row]")).toHaveLength(1)
    expect(document.body.textContent).not.toContain("Открыть отдельно")
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="К списку задач"]')!.click())
    expect(onBack).toHaveBeenCalled()
  })

  it("has no live dot when finished, falls back to the row output, and a task opens its own chat", async () => {
    activity = { data: null, isLoading: false, isSuccess: true }
    await render(item({ status: "done", output: "итог", openChatId: "chat-9" }))
    expect(document.querySelector("[data-helper-live]")).toBeNull()
    expect(document.body.textContent).toContain("итог")
    await act(async () => Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.includes("Открыть отдельно"))!.click())
    expect(openChat).toHaveBeenCalledWith("chat-9")
  })

  it("names the engine after the agent: the live record's model and level, else the row's, never an empty separator", async () => {
    activity = { isLoading: false, isSuccess: true, data: { agentName: "general", provider: "claude-code", model: "opus", effort: "high", events: [] } }
    await render(item({ provider: "claude-code" }))
    const title = document.querySelector("[data-helper-detail] span.truncate")!
    expect(title.textContent).toBe("general · Claude Opus · Глубоко")
    await act(async () => root?.unmount())
    document.body.innerHTML = ""

    activity = { data: null, isLoading: false, isSuccess: true }
    await render(item({ status: "done", provider: "kimi", model: "kimi-k2" }))
    expect(document.querySelector("[data-helper-detail] span.truncate")!.textContent).toBe("Kimi K2")
    await act(async () => root?.unmount())
    document.body.innerHTML = ""

    // An older record: no model, no agent name: the provider alone
    await render(item({ status: "done", provider: "kimi" }))
    expect(document.querySelector("[data-helper-detail] span.truncate")!.textContent).toBe("Kimi")
  })
  describe("a running project task (its saved messages hold only finished turns)", () => {
    const task = { id: "t1", status: "running" }
    const step = (id: string, tool: string, done: boolean) => ({ id, tool, label: null, at: 1_000, done, isError: false, input: {} })
    const taskItem = (over: Partial<BackgroundItem> = {}) =>
      item({ id: "task:t1", kind: "task", openChatId: "chat-1", task: task as BackgroundItem["task"], ...over })

    it("shows the steps of the current run and what it is doing now, not an empty list", async () => {
      activity = { data: null, isLoading: false, isSuccess: true }
      liveSteps = {
        runId: "r", live: true, startedAt: 0, eventCount: 400, lastEventAt: 4_000, stepCount: 2,
        steps: [step("a", "Read", true), step("b", "Bash", false)],
        current: { tool: "Bash", label: "npm test", since: 1_000 }, textTail: null,
      }
      await render(taskItem())
      expect(document.querySelectorAll("[data-row]")).toHaveLength(2)
      expect(document.body.textContent).toContain("Шагов: 2")
      const line = document.querySelector("[data-helper-activity]")!
      expect(line.getAttribute("data-helper-activity")).toBe("working")
      expect(line.textContent).toContain("Сейчас:")
      expect(document.body.textContent).not.toContain("Шагов пока нет")
    })

    it("says «possibly hung» only after real silence: a quiet task with a call in flight is not flagged", async () => {
      activity = { data: null, isLoading: false, isSuccess: true }
      const base = { runId: "r", live: true, startedAt: 0, eventCount: 10, stepCount: 1, steps: [step("a", "Bash", false)], textTail: null }
      // The newest event is 10 minutes old, nothing is running: hung.
      liveSteps = { ...base, steps: [step("a", "Bash", true)], current: null, lastEventAt: 5_000 - 10 * 60_000 }
      await render(taskItem())
      expect(document.querySelector("[data-helper-activity]")!.getAttribute("data-helper-activity")).toBe("hung")
      await act(async () => root?.unmount())
      document.body.innerHTML = ""
      // The same silence, but a build has been running for 8 minutes: working.
      liveSteps = { ...base, current: { tool: "Bash", label: "npm run build", since: 5_000 - 8 * 60_000 }, lastEventAt: 5_000 - 10 * 60_000 }
      await render(taskItem())
      expect(document.querySelector("[data-helper-activity]")!.getAttribute("data-helper-activity")).toBe("working")
      await act(async () => root?.unmount())
      document.body.innerHTML = ""
      // And a task that said it waits is waiting, however long it is silent.
      liveSteps = { ...base, steps: [], current: null, lastEventAt: 5_000 - 30 * 60_000 }
      await render(taskItem({ waiting: { reason: "замок деплоя", until: 5_000 + 600_000 } }))
      const line = document.querySelector("[data-helper-activity]")!
      expect(line.getAttribute("data-helper-activity")).toBe("waiting")
      expect(line.textContent).toContain("замок деплоя")
    })
  })

})

