// @vitest-environment jsdom
import { Provider, createStore } from "jotai"
import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import { TooltipProvider } from "../../components/ui/tooltip"
import type { BackgroundItem } from "./model"

vi.mock("../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({}),
    projectOrchestrator: { chatRole: { useQuery: () => ({ data: undefined }) }, cancelAll: { useMutation: () => ({}) }, cancelTask: { useMutation: () => ({}) }, taskLiveSteps: { useQuery: () => ({ data: null, isLoading: false }) } },
    subagents: { cancel: { useMutation: () => ({}) }, runActivity: { useQuery: () => ({ data: { agentName: "Linn", events: [] }, isLoading: false, isSuccess: true }) } },
    runs: { cancel: { useMutation: () => ({}) }, stopBackgroundTask: { useMutation: () => ({}) } },
    goraAgents: { list: { useQuery: () => ({ data: [] }) } },
    agentProcesses: { list: { useQuery: () => ({ data: undefined }) }, stop: { useMutation: () => ({}) }, stopPreview: { useMutation: () => ({}) } },
    chats: { getMeta: { useQuery: () => ({}) }, getSubChatMessagesPage: { useQuery: () => ({}) } },
  },
}))
vi.mock("../agents/context/chat-view-visibility", () => ({ useChatViewVisible: () => true }))
vi.mock("../agents/ui/agent-tool-registry", () => ({ AgentToolRegistry: {}, parseMcpToolType: () => null }))
vi.mock("../agents/ui/agent-tool-row", () => ({ ToolRow: () => null }))
vi.mock("../agents/ui/agent-thinking-tool", () => ({ AgentThinkingTool: () => null }))
vi.mock("../../components/chat-markdown-renderer", () => ({ ChatMarkdownRenderer: () => null }))
vi.mock("../project-orchestrator/hooks", () => ({ useOpenLocalChat: () => vi.fn() }))
vi.mock("../project-orchestrator/task-actions", () => ({ TaskAttentionActions: () => null, useRefreshTasks: () => vi.fn() }))
vi.mock("./use-background-tasks", () => ({
  useBackgroundTasks: () => ({
    running: [{ id: "run:r1", kind: "run", title: "Найти фото", status: "running", provider: "kimi", startedAt: Date.now(), finishedAt: null, reason: null, children: [], openChatId: null, output: null, stop: null, task: null } as unknown as BackgroundItem],
    finished: [],
  }),
}))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))

import { BackgroundTasksTab } from "./background-tasks-body"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

function Harness({ initial }: { initial: string | null }) {
  const [id, setId] = useState<string | null>(initial)
  return <BackgroundTasksTab chatId="c" selectedTaskId={id} onSelect={setId} />
}
async function render(initial: string | null) {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<Provider store={createStore()}><TooltipProvider><Harness initial={initial} /></TooltipProvider></Provider>))
}

describe("«Фоновые задачи»: list and helper view", () => {
  it("a click opens the helper in the same tab and the arrow brings the list back", async () => {
    await render(null)
    expect(document.querySelector("[data-helper-detail]")).toBeNull()
    await act(async () => document.querySelector<HTMLButtonElement>("button.min-w-0")!.click())
    expect(document.querySelector("[data-helper-detail]")).not.toBeNull()
    expect(document.body.textContent).toContain("Задача: Найти фото")
    // the list is still mounted under the detail, hidden
    expect(document.querySelector("[aria-hidden='true'].hidden")).not.toBeNull()
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="К списку задач"]')!.click())
    expect(document.querySelector("[data-helper-detail]")).toBeNull()
    expect(document.querySelector("[aria-hidden='true'].hidden")).toBeNull()
  })

  it("a card in the chat that names a run opens its helper at once", async () => {
    await render("run:r1")
    expect(document.querySelector("[data-helper-detail]")).not.toBeNull()
  })
})
