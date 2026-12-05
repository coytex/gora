import { beforeEach, expect, it, vi } from "vitest"
import type { UIMessage } from "ai"
const mocks = vi.hoisted(() => ({ start: vi.fn(), active: vi.fn(), latest: vi.fn(), transcript: vi.fn(), attach: vi.fn() }))
vi.mock("../../lib/trpc", () => ({ trpcClient: {
  runs: { start: { mutate: mocks.start }, attach: { subscribe: mocks.attach }, cancel: { mutate: vi.fn() }, listActive: { query: mocks.active }, latestForSubChat: { query: mocks.latest } },
  chats: { getSubChat: { query: mocks.transcript } },
} }))
vi.mock("../agents/lib/sub-chat-provider-overrides", () => ({ pinSubChatProvider: vi.fn() }))
import { DocumentChatSessions } from "./document-chat-session"
import { OpenAICompatibleChatTransport } from "../agents/lib/transports/openai-compatible-chat-transport"
import { agentChatStore } from "../agents/stores/agent-chat-store"
const history: UIMessage[] = [{ id: "old-user", role: "user", parts: [{ type: "text", text: "Old request" }] },
  { id: "old-answer", role: "assistant", parts: [{ type: "text", text: "Old answer" }] }]
const currentUser: UIMessage = { id: "server-user", role: "user", parts: [{ type: "text", text: "Request from another viewer" }] }
beforeEach(() => {
  vi.clearAllMocks(); agentChatStore.clear()
  mocks.active.mockResolvedValue([{ id: "server-run", subChatId: "doc-sub", target: "document", provider: "openai:fixture", status: "running", lastSeq: 3 }])
  mocks.transcript.mockResolvedValue({ messages: JSON.stringify([...history, currentUser]) })
  mocks.attach.mockImplementation((_input, handlers) => {
    queueMicrotask(() => {
      const chunks = [{ type: "start", messageId: "new-answer" }, { type: "text-start", id: "t" },
        { type: "text-delta", id: "t", delta: "Recovered answer" }, { type: "text-end", id: "t" }, { type: "finish" }]
      chunks.forEach((event, index) => handlers.onData({ type: "event", seq: index + 1, event }))
    })
    return { unsubscribe: vi.fn() }
  })
})
it("hydrates the actual cold document session before replay without a second prompt or changing draft/context", async () => {
  const session = new DocumentChatSessions().get("fixture:doc-sub", "doc-sub", structuredClone(history))
  session.lastDraft = { text: "Owner draft", mentions: [] }
  session.context = { requestId: "bound", spaceId: "space", entryId: "entry", title: "Original", path: "", revision: 1, markdown: "Snapshot", selection: null }
  const config = { chatId: "document", subChatId: "doc-sub", cwd: "/synthetic", mode: "agent" as const, providerId: "openai:fixture" as const, getChat: () => session.chat }
  session.transport = new OpenAICompatibleChatTransport(config)
  await session.chat.resumeStream()
  expect(mocks.start).not.toHaveBeenCalled()
  expect(session.chat.messages.map(message => message.id)).toEqual(["old-user", "old-answer", "server-user", "new-answer"])
  expect(session.chat.messages.at(-1)?.parts).toContainEqual(expect.objectContaining({ text: "Recovered answer" }))
  expect(session.lastDraft.text).toBe("Owner draft")
  expect(session.context.entryId).toBe("entry")
})
