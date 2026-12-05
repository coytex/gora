import { Chat } from "@ai-sdk/react"
import { afterEach, describe, expect, it } from "vitest"
import { agentChatStore } from "../../stores/agent-chat-store"
import { rememberCreatedInitialTurn, startInitialChatTurn } from "../initial-chat-turn"
import { attachRun, reconnectToRun, startRun, type RunRecord, type RunsClient } from "../run-replay"

const SUB = "synthetic-viewer"
const USER = { id: "external-user", role: "user" as const, parts: [{ type: "text" as const, text: "Public synthetic turn" }] }

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function harness(status: "running" | "completed" | "uncertain" = "running") {
  const active = deferred<RunRecord[]>()
  const starts: Array<{ clientMessageId: string; input: any }> = []
  const attaches: Array<{ runId: string; afterSeq: number }> = []
  const run: RunRecord = {
    id: "accepted-haiku-run", clientMessageId: USER.id, requestHash: "accepted-haiku-request",
    subChatId: SUB, chatId: "synthetic-chat", target: "workspace", provider: "claude-code",
    status, ownerEpoch: 1, lastSeq: 2, providerSessionId: null, errorText: null,
    uncertainty: status === "uncertain" ? "Synthetic restart" : null,
    acceptedAt: 1, startedAt: 1, finishedAt: status === "running" ? null : 2,
    createdAt: 1, updatedAt: 2, parentRunId: null,
  }
  const client: RunsClient = {
    runs: {
      start: { mutate: async (input) => { starts.push(input); return { runId: "new-opus-run", status: "accepted", lastSeq: 0, deduplicated: false } } },
      listActive: { query: () => active.promise },
      latestForSubChat: { query: async () => run },
      cancel: { mutate: async () => { throw new Error("Viewer must not cancel") } },
      attach: { subscribe: (input, handlers) => {
        attaches.push(input)
        queueMicrotask(() => {
          handlers.onData({ type: "snapshot", run })
          handlers.onData({ type: "event", runId: input.runId, seq: 1, event: { type: "start", messageId: "answer" } } as any)
          handlers.onData({ type: "event", runId: input.runId, seq: 2, event: { type: "finish" } } as any)
          handlers.onComplete()
        })
        return { unsubscribe() {} }
      } },
    },
    chats: { getSubChat: { query: async () => ({ messages: JSON.stringify([USER]) }) } },
  }
  const stream = (record: RunRecord, afterSeq: number) => new ReadableStream<any>({
    start(controller) { attachRun({ client, subChatId: SUB, runId: record.id, afterSeq, controller, transform: (chunk) => chunk }) },
  })
  const chat = new Chat<any>({ id: SUB, messages: [USER], transport: {
    async sendMessages({ messages }) {
      const last = messages.filter((message) => message.role === "user").at(-1)
      const { started } = await startRun({ client, subChatId: SUB, messageId: last?.id, provider: "claude-code", input: {
        subChatId: SUB, chatId: "synthetic-chat", prompt: "Public synthetic turn", mode: "agent", model: "opus-5-5", cwd: "/synthetic",
      } })
      return stream({ ...run, id: started.runId }, 0)
    },
    reconnectToStream: () => reconnectToRun({ client, subChatId: SUB, chat, acceptsProvider: (provider) => provider === "claude-code", buildStream: stream }),
  } })
  return { active, starts, attaches, chat, run }
}

afterEach(() => agentChatStore.detachAll())

describe("automatic initial-turn admission through the actual SDK", () => {
  it("does not treat a missing message identity as an absent local intent", async () => {
    const h = harness()
    h.chat.messages = [{ ...USER, id: undefined }]
    startInitialChatTurn(SUB, h.chat, null)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(h.starts).toEqual([])
  })

  it("starts a locally created initial message exactly once, including after completion", async () => {
    const h = harness()
    rememberCreatedInitialTurn({ id: SUB, messages: JSON.stringify([USER]) })
    expect(startInitialChatTurn(SUB, h.chat, null)).toBe(true)
    expect(startInitialChatTurn(SUB, h.chat, null)).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(h.chat.status).toBe("ready")
    expect(startInitialChatTurn(SUB, h.chat, null)).toBe(false)
    expect(h.starts.map((entry) => ({ id: entry.clientMessageId, model: entry.input.model }))).toEqual([{ id: "external-user", model: "opus-5-5" }])
    expect(h.attaches).toEqual([{ runId: "new-opus-run", afterSeq: 0 }])
  })

  it("does not transfer local intent to a different hydrated message", () => {
    const h = harness()
    rememberCreatedInitialTurn({ id: SUB, messages: [{ ...USER, id: "locally-created-user" }] })
    expect(startInitialChatTurn(SUB, h.chat, null)).toBe(false)
    expect(h.starts).toEqual([])
  })

  it("forgets unconsumed local intent on profile detach", () => {
    const h = harness()
    rememberCreatedInitialTurn({ id: SUB, messages: [USER] })
    agentChatStore.detachAll()
    expect(startInitialChatTurn(SUB, h.chat, null)).toBe(false)
    expect(h.starts).toEqual([])
  })

  it("consumes local intent without sending when a run pointer already exists", () => {
    const h = harness()
    rememberCreatedInitialTurn({ id: SUB, messages: [USER] })
    expect(startInitialChatTurn(SUB, h.chat, "existing-run")).toBe(false)
    expect(startInitialChatTurn(SUB, h.chat, null)).toBe(false)
    expect(h.starts).toEqual([])
  })

  it("does not submit an external user turn while its read-only resume query is pending", async () => {
    const h = harness()
    const resumed = h.chat.resumeStream()
    expect(h.chat.status).toBe("ready") // SDK awaits reconnect before becoming submitted.
    startInitialChatTurn(SUB, h.chat, null)
    const attemptedStarts = [...h.starts]
    h.active.resolve([h.run])
    await resumed
    expect(attemptedStarts).toEqual([])
    expect(h.starts).toEqual([])
    expect(h.attaches).toEqual([{ runId: "accepted-haiku-run", afterSeq: 0 }])
  })

  for (const status of ["completed", "uncertain"] as const) {
    it(`does not auto-submit reopened ${status} user-only history`, async () => {
      const h = harness(status)
      const resumed = h.chat.resumeStream()
      startInitialChatTurn(SUB, h.chat, null)
      const attemptedStarts = [...h.starts]
      h.active.resolve([])
      await resumed
      expect(attemptedStarts).toEqual([])
      expect(h.starts).toEqual([])
      expect(h.attaches.map((entry) => entry.runId)).toEqual(status === "uncertain" ? ["accepted-haiku-run"] : [])
    })
  }
})
