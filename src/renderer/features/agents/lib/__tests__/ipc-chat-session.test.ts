import { beforeEach, describe, expect, it, vi } from "vitest"
import type { UIMessage } from "ai"

// Since S13 the transport starts a durable run (`runs.start`) and views it
// (`runs.attach`); the turn payload is the `input` of the start call.
const mocks = vi.hoisted(() => ({ start: vi.fn(), attach: vi.fn(), cancel: vi.fn(), pinProvider: vi.fn() }))

vi.mock("sonner", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }))
vi.mock("../../../../lib/trpc", () => ({
  trpcClient: {
    runs: {
      start: { mutate: mocks.start },
      attach: { subscribe: mocks.attach },
      cancel: { mutate: mocks.cancel },
    },
  },
}))
vi.mock("../../atoms/run-notices", () => ({ runNoticesAtom: "runNotices" }))
vi.mock("../../../../lib/atoms", () => ({
  claudeLoginModalConfigAtom: "loginConfig",
  agentsLoginModalOpenAtom: "loginOpen",
  enableTasksAtom: "tasks",
  extendedThinkingEnabledAtom: "thinking",
  historyEnabledAtom: "history",
  sessionInfoAtom: "sessionInfo",
  defaultSubagentProviderAtom: "subagentProvider",
  defaultSubagentModelIdAtom: "subagentModel",
  defaultSubagentCodexModelIdAtom: "subagentCodexModel",
  defaultSubagentCodexThinkingAtom: "subagentCodexThinking",
  defaultSubagentCursorModelIdAtom: "subagentCursorModel",
}))
vi.mock("../../../../lib/jotai-store", () => ({
  appStore: {
    get: (atom: string) => (atom === "model" ? "opus" : atom === "runNotices" ? new Map() : false),
    set: vi.fn(),
  },
}))
vi.mock("../../atoms", () => ({
  askUserQuestionResultsAtom: "questionResults",
  compactingSubChatsAtom: "compacting",
  expiredUserQuestionsAtom: "expiredQuestions",
  pendingAuthRetryMessageAtom: "authRetry",
  pendingUserQuestionsAtom: "pendingQuestions",
  subChatModelIdAtomFamily: () => "model",
}))
vi.mock("../provider-status-cache", () => ({
  getProviderStatusCached: async () => ({
    providers: { "claude-code": { available: true } }, customModel: null,
  }),
}))
vi.mock("../sub-chat-provider-overrides", () => ({ pinSubChatProvider: mocks.pinProvider }))

import { forceFreshClaudeSession, IPCChatTransport } from "../transports/ipc-chat-transport"

const ownSession = "ee30dd7a-224b-44df-af55-116a799e890e"
const foreignSession = "b67224b7-f1af-484f-b44e-085835b065d2"

function assistant(metadata: Record<string, unknown>, id = "assistant"): UIMessage {
  return { id, role: "assistant", parts: [{ type: "text", text: "Earlier answer" }], metadata }
}

async function send(messages: UIMessage[], subChatId = "synthetic-subchat") {
  const before = structuredClone(messages)
  const transport = new IPCChatTransport({
    chatId: "synthetic-chat", subChatId, cwd: "/synthetic", mode: "agent",
  })
  const stream = await transport.sendMessages({ messages })
  expect(await stream.getReader().read()).toEqual({ done: true, value: undefined })
  expect(messages).toEqual(before)
  expect(mocks.start).toHaveBeenCalledTimes(1)
  const call = mocks.start.mock.calls[0]![0]
  expect(call.provider).toBe("claude-code")
  expect(call.clientMessageId).toBe("current-user") // the user message id is the run's dedupe key
  expect(mocks.attach).toHaveBeenCalledWith({ runId: "run-1", afterSeq: 0 }, expect.any(Object))
  const payload = call.input
  expect(payload.prompt).toBe("Current request")
  return payload
}

function transcript(...assistants: UIMessage[]): UIMessage[] {
  return [...assistants, { id: "current-user", role: "user", parts: [{ type: "text", text: "Current request" }] }]
}

describe("Claude IPC session ownership", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.start.mockResolvedValue({ runId: "run-1", status: "accepted", lastSeq: 0, deduplicated: false })
    mocks.attach.mockImplementation((_input, callbacks) => {
      callbacks.onComplete()
      return { unsubscribe: vi.fn() }
    })
  })

  it("does not send a Kimi session identifier as Claude resume", async () => {
    const payload = await send(transcript(assistant({ provider: "kimi", sessionId: `session_${ownSession}` })))
    expect(payload.sessionId).toBeUndefined()
  })

  it("rejects a Cursor-owned UUID even when its model is Claude", async () => {
    const payload = await send(transcript(assistant({ provider: "cursor", model: "claude-sonnet", sessionId: foreignSession })))
    expect(payload.sessionId).toBeUndefined()
  })

  it("preserves the latest Claude-owned UUID", async () => {
    const payload = await send(transcript(assistant({ provider: "claude-code", sessionId: ownSession })))
    expect(payload.sessionId).toBe(ownSession)
    expect(payload.forceNewSession).toBe(false)
  })

  it("does not resume an older Claude turn across a newer foreign turn", async () => {
    const payload = await send(transcript(
      assistant({ provider: "claude-code", sessionId: ownSession }, "old-claude"),
      assistant({ provider: "cursor", sessionId: foreignSession }, "latest-cursor"),
    ))
    expect(payload.sessionId).toBeUndefined()
  })

  it("retains verified legacy Claude metadata", async () => {
    const payload = await send(transcript(assistant({ model: "claude-opus-4-6", sessionId: ownSession })))
    expect(payload.sessionId).toBe(ownSession)
  })

  it("keeps an explicit fresh-session request fresh despite a valid Claude UUID", async () => {
    forceFreshClaudeSession("fresh-subchat")
    const payload = await send(transcript(assistant({ provider: "claude-code", sessionId: ownSession })), "fresh-subchat")
    expect(payload.sessionId).toBeUndefined()
    expect(payload.forceNewSession).toBe(true)
  })
})
