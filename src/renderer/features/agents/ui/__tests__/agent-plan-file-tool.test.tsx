// @vitest-environment jsdom
/**
 * The plan card component: an Edit card reads the plan file (files.readFile, as the «План» tab does), reads it
 * again after every completed plan Edit, and an older card keeps the plan of its own turn.
 */
import { Provider, createStore } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const readFile = vi.hoisted(() => ({
  calls: [] as { input: { filePath: string }; enabled: boolean }[],
  result: { data: undefined as string | undefined, isError: false },
  refetch: vi.fn(),
}))

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    files: {
      readFile: {
        useQuery: (input: { filePath: string }, options: { enabled: boolean }) => {
          readFile.calls.push({ input, enabled: options.enabled })
          return { ...readFile.result, refetch: readFile.refetch }
        },
      },
    },
  },
}))
vi.mock("../../../../components/chat-markdown-renderer", () => ({
  ChatMarkdownRenderer: ({ content }: { content: string }) => <div data-testid="plan">{content}</div>,
}))
vi.mock("../../lib/sub-chat-state", () => ({ useSubChatMode: () => ["plan", vi.fn()] }))
vi.mock("../../stores/sub-chat-store", () => ({ useAgentSubChatStore: { getState: () => ({ activeSubChatId: "sub-1" }) } }))
vi.mock("../../../dock/dock-atoms", async () => {
  const { atom } = await import("jotai")
  return { dockDispatchAtom: atom(null, () => {}), dockScopeAtom: atom({ projectKey: "p", ctx: {} }) }
})

import { TooltipProvider } from "../../../../components/ui/tooltip"
import { planEditRefetchTriggerAtomFamily } from "../../atoms"
import { syncMessagesWithStatusAtom } from "../../stores/message-store"
import { AgentPlanFileTool } from "../agent-plan-file-tool"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PATH = "/profile/claude-sessions/sub-1/plans/plan.md"
const V1 = "# Plan\n\n| T1 | Ingest |\n| T2 | Eval |"
const V2 = V1.replace("| T2 | Eval |", "| T2 | Eval harness |")
const V3 = `${V2}\n| T3 | Report |`
const EDIT_2 = { file_path: PATH, old_string: "| T2 | Eval |", new_string: "| T2 | Eval harness |" }
const EDIT_3 = { file_path: PATH, old_string: "| T2 | Eval harness |", new_string: "| T2 | Eval harness |\n| T3 | Report |" }

const messages = [
  { id: "a1", role: "assistant" as const, parts: [{ type: "tool-Write", toolCallId: "w1", state: "output-available", input: { file_path: PATH, content: V1 } }] },
  { id: "a2", role: "assistant" as const, parts: [{ type: "tool-Edit", toolCallId: "e2", state: "output-available", input: EDIT_2 }] },
  { id: "a3", role: "assistant" as const, parts: [{ type: "tool-Edit", toolCallId: "e3", state: "output-available", input: EDIT_3 }] },
]

let root: Root | null = null
beforeEach(() => {
  readFile.calls.length = 0
  readFile.result = { data: undefined, isError: false }
  readFile.refetch.mockReset()
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

async function renderCard(
  part: { type: string; toolCallId: string; state: string; input: Record<string, string> },
  store = createStore(),
) {
  store.set(syncMessagesWithStatusAtom, { messages, status: "ready", subChatId: "sub-1", updateGlobal: false })
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(
    <Provider store={store}>
      <TooltipProvider>
        <AgentPlanFileTool part={part} chatStatus="ready" subChatId="sub-1" isEdit={part.type === "tool-Edit"} />
      </TooltipProvider>
    </Provider>,
  ))
  return store
}

const shown = () => document.querySelector("[data-testid='plan']")?.textContent ?? null

describe("AgentPlanFileTool", () => {
  it("the latest Edit card reads the plan file and shows the whole plan", async () => {
    readFile.result = { data: V3, isError: false }
    await renderCard({ type: "tool-Edit", toolCallId: "e3", state: "output-available", input: EDIT_3 })
    expect(readFile.calls.at(-1)).toEqual({ input: { filePath: PATH }, enabled: true })
    expect(shown()).toBe(V3)
  })

  it("reads the plan file again after a completed plan Edit", async () => {
    readFile.result = { data: V3, isError: false }
    const store = await renderCard({ type: "tool-Edit", toolCallId: "e3", state: "output-available", input: EDIT_3 })
    expect(readFile.refetch).not.toHaveBeenCalled()
    await act(async () => store.set(planEditRefetchTriggerAtomFamily("sub-1")))
    expect(readFile.refetch).toHaveBeenCalledTimes(1)
  })

  it("an older Edit card keeps the plan of its own turn, not the current file", async () => {
    readFile.result = { data: V3, isError: false }
    await renderCard({ type: "tool-Edit", toolCallId: "e2", state: "output-available", input: EDIT_2 })
    expect(shown()).toBe(V2)
  })

  it("a Write card shows its own content and does not read the file", async () => {
    readFile.result = { data: V3, isError: false }
    await renderCard({ type: "tool-Write", toolCallId: "w1", state: "output-available", input: { file_path: PATH, content: V1 } })
    expect(readFile.calls.every((call) => !call.enabled)).toBe(true)
    expect(shown()).toBe(V1)
  })

  it("the latest Edit card still shows the plan rebuilt from the chat when the file cannot be read", async () => {
    readFile.result = { data: undefined, isError: true }
    await renderCard({ type: "tool-Edit", toolCallId: "e3", state: "output-available", input: EDIT_3 })
    expect(shown()).toBe(V3)
  })
})
