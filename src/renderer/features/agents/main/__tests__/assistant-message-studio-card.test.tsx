// @vitest-environment jsdom
/**
 * A paid generation that waits for the owner shows «Разрешить / Отклонить» in the message flow, whatever engine made
 * the call and even when the call is folded into «N шагов»: the agent waits on that answer.
 */
import { Provider, createStore } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ requests: {} as Record<string, unknown> }))

vi.mock("../../mentions", () => ({ useFileOpen: () => vi.fn() }))
vi.mock("../../ui/git-activity-badges", () => ({ GitActivityBadges: () => null }))
vi.mock("../../../dock/use-dock", () => ({ useDock: () => ({ isShown: () => false, openPanel: vi.fn() }) }))
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock("../../../../lib/trpc", () => ({
  trpcUntypedClient: { mutation: vi.fn(), query: vi.fn() },
  trpc: {
    useUtils: () => ({ studio: { agentRequest: { setData: vi.fn(), invalidate: vi.fn() } } }),
    agentToolsets: { overview: { useQuery: () => ({ data: undefined }) } },
    studio: {
      agentRequest: { useQuery: (input: { id: string }) => ({ data: state.requests[input.id], isLoading: false, isFetching: false, refetch: vi.fn() }) },
      get: { useQuery: () => ({ data: undefined }) },
      approveAgentRequest: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }) },
      declineAgentRequest: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }) },
    },
  },
}))

import { TooltipProvider } from "../../../../components/ui/tooltip"
import { AssistantMessageItem } from "../assistant-message-item"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const request = (id: string, patch: Record<string, unknown> = {}) => ({
  id, chatId: "c1", subChatId: "sc-studio", status: "awaiting", kind: "video", provider: "fal", model: "fal-ai/veo3", modelLabel: "Veo 3",
  prompt: "a red fox runs through fresh snow", params: { aspectRatio: "16:9", resolution: "1080p", duration: 8, count: 1, audio: true },
  estimateUsd: 1.6, generationId: null, createdAt: 1, decidedAt: null, ...patch,
})
const pendingText = (requestId: string) => JSON.stringify({ ok: true, pendingApproval: true, requestId, note: "The owner has to approve." }, null, 2)
/** The part an OpenAI-compatible model leaves in the stored message: MCP content with the answer as JSON text. */
const videoCall = (toolCallId: string, requestId: string) => ({
  type: "tool-generate_video", toolCallId, state: "result", input: { prompt: "a red fox" },
  output: { content: [{ type: "text", text: pendingText(requestId) }] },
})

let root: Root | null = null
let host: HTMLDivElement
const store = createStore()
beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); state.requests = {} })
afterEach(async () => { await act(async () => root?.unmount()); root = null; document.body.innerHTML = "" })

async function paint(message: any, live = false) {
  if (!root) root = createRoot(host)
  await act(async () => {
    root!.render(
      <Provider store={store}>
        <TooltipProvider>
          <AssistantMessageItem message={message} isLastMessage isStreaming={live} status={live ? "streaming" : "ready"} subChatId="sc-studio" chatId="c1" />
        </TooltipProvider>
      </Provider>,
    )
  })
}

const all = (id: string) => Array.from(host.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`))
const steps = () => host.querySelector<HTMLElement>("[data-collapsible-steps]")
const openSteps = () => act(async () => { (steps()!.firstElementChild as HTMLElement).click() })

it("shows the card of a folded MCP-style generate_video call without opening the steps", async () => {
  state.requests = { "req-1": request("req-1") }
  await paint({
    id: "studio-1", role: "assistant",
    parts: [
      { type: "step-start" },
      { type: "tool-Bash", toolCallId: "t0", state: "output-available", input: { command: "ls" }, output: "a.txt" },
      videoCall("t1", "req-1"),
      { type: "text", text: "Жду вашего разрешения на видео." },
    ],
  })
  // The turn is folded: its two calls are behind «2 шага»
  expect(steps()).not.toBeNull()
  expect(steps()!.textContent).not.toContain("ls")
  const cards = all("studio-agent-request")
  expect(cards).toHaveLength(1)
  expect(cards[0].dataset.phase).toBe("awaiting")
  expect(steps()!.contains(cards[0])).toBe(false)
  expect(all("studio-agent-request-approve")).toHaveLength(1)
  expect(all("studio-agent-request-decline")).toHaveLength(1)
  // After the steps line, before the answer
  const answer = Array.from(host.querySelectorAll("*")).find((node) => node.children.length === 0 && node.textContent?.includes("Жду вашего разрешения"))!
  expect(steps()!.compareDocumentPosition(cards[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(cards[0].compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

  // Opened steps carry a reference, never a second pair of buttons
  await openSteps()
  expect(all("studio-agent-request-approve")).toHaveLength(1)
  expect(all("studio-agent-request")).toHaveLength(1)
  expect(all("studio-agent-request-ref")).toHaveLength(1)
  expect(steps()!.contains(all("studio-agent-request-ref")[0])).toBe(true)
})

it("draws one card per request when the call was repeated", async () => {
  state.requests = { "req-1": request("req-1"), "req-2": request("req-2", { kind: "image" }) }
  await paint({
    id: "studio-2", role: "assistant",
    parts: [
      videoCall("t1", "req-1"),
      videoCall("t2", "req-1"),
      { type: "tool-generate_image", toolCallId: "t3", state: "output-available", input: {}, output: pendingText("req-2") },
      { type: "text", text: "Жду." },
    ],
  })
  expect(all("studio-agent-request")).toHaveLength(2)
  expect(all("studio-agent-request-approve")).toHaveLength(2)
  await openSteps()
  expect(all("studio-agent-request-approve")).toHaveLength(2)
  expect(all("studio-agent-request-ref")).toHaveLength(2)
})

it("moves a settled request out of the flow: the steps keep its outcome", async () => {
  state.requests = { "req-1": request("req-1", { status: "declined", decidedAt: 2 }) }
  await paint({ id: "studio-3", role: "assistant", parts: [{ type: "tool-Bash", toolCallId: "t0", state: "output-available", input: { command: "ls" }, output: "" }, videoCall("t1", "req-1"), { type: "text", text: "Понял." }] })
  expect(all("studio-agent-request")).toHaveLength(0)
  await openSteps()
  expect(all("studio-agent-request")).toHaveLength(1)
  expect(all("studio-agent-request")[0].dataset.phase).toBe("declined")
  expect(all("studio-agent-request-ref")).toHaveLength(0)
})

it("keeps the card under its row while the call is not folded", async () => {
  state.requests = { "req-1": request("req-1") }
  // A live turn whose newest part is the call: nothing is folded yet
  const message: any = { id: "studio-4", role: "assistant", parts: [{ type: "step-start" }, { type: "tool-generate_video", toolCallId: "t1", state: "input-available", input: { prompt: "a red fox" } }] }
  await paint(message, true)
  expect(all("studio-agent-request")).toHaveLength(0)
  message.parts[1].state = "output-available"
  message.parts[1].output = { content: [{ type: "text", text: pendingText("req-1") }] }
  await paint(message, true)
  expect(steps()).toBeNull()
  expect(all("studio-agent-request")).toHaveLength(1)
  expect(all("studio-agent-request-approve")).toHaveLength(1)
  expect(all("studio-agent-request-ref")).toHaveLength(0)

  // The answer arrives and the turn ends: the call folds, the card stays on screen
  message.parts.push({ type: "text", text: "Жду разрешения.", state: "done" })
  await paint(message, false)
  expect(steps()).not.toBeNull()
  expect(all("studio-agent-request")).toHaveLength(1)
  expect(all("studio-agent-request-approve")).toHaveLength(1)
  expect(steps()!.contains(all("studio-agent-request")[0])).toBe(false)
})

it("shows the card for an MCP-named call of an ACP engine (JSON text result)", async () => {
  state.requests = { "req-1": request("req-1") }
  await paint({
    id: "studio-5", role: "assistant",
    parts: [
      { type: "tool-mcp__gora-studio__generate_video", toolCallId: "t1", state: "output-available", input: { prompt: "a red fox" }, output: pendingText("req-1") },
      { type: "tool-Bash", toolCallId: "t2", state: "output-available", input: { command: "ls" }, output: "" },
      { type: "text", text: "Жду." },
    ],
  })
  expect(all("studio-agent-request-approve")).toHaveLength(1)
  expect(steps()!.contains(all("studio-agent-request")[0])).toBe(false)
})
