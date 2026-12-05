/**
 * Renderer viewer of durable runs (server-runtime S13, plan §5.4 / §8 S13):
 * dedupe by seq, re-attach from the cursor, stable clientMessageId across a
 * retry, transcript hydration, "finished → final message without attach",
 * interrupted/uncertain notice. Everything runs against a fake `runs.*` client;
 * no main process, no provider.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { appStore } from "../../../../lib/jotai-store"
import { runNoticesAtom } from "../../atoms/run-notices"
import { agentChatStore } from "../../stores/agent-chat-store"
import {
  attachRun,
  hydrateFromTranscript,
  reconnectToRun,
  setFullTranscriptListener,
  startRun,
  type ResumableChat,
  type RunRecord,
  type RunViewerEvent,
  type RunsClient,
  type StartRunResult,
} from "../run-replay"

const SUB = "sub-chat-1"

function record(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: "run-1",
    clientMessageId: "user-1",
    requestHash: "h",
    subChatId: SUB,
    chatId: "chat-1",
    target: "workspace",
    provider: "claude-code",
    status: "running",
    ownerEpoch: 1,
    lastSeq: 0,
    providerSessionId: null,
    errorText: null,
    uncertainty: null,
    acceptedAt: 1,
    startedAt: 1,
    finishedAt: null,
    createdAt: 1,
    updatedAt: 1,
    parentRunId: null,
    ...overrides,
  }
}

type Handlers = Parameters<RunsClient["runs"]["attach"]["subscribe"]>[1]

/** A scripted `runs.attach`: every subscribe call gets its own handlers to drive. */
function fakeClient(options: {
  start?: (input: any) => Promise<StartRunResult> | StartRunResult
  listActive?: RunRecord[]
  latest?: RunRecord | null
  transcript?: unknown[]
} = {}) {
  const attaches: Array<{ input: { runId: string; afterSeq: number }; handlers: Handlers; unsubscribed: boolean }> = []
  const start = vi.fn(async (input: any) =>
    options.start ? options.start(input) : { runId: "run-1", status: "accepted" as const, lastSeq: 0, deduplicated: false },
  )
  const cancel = vi.fn(async () => ({ cancelled: true }))
  const getSubChat = vi.fn(async () => ({ messages: JSON.stringify(options.transcript ?? []) }))
  const client: RunsClient = {
    runs: {
      start: { mutate: start },
      attach: {
        subscribe: (input, handlers) => {
          const entry = { input, handlers, unsubscribed: false }
          attaches.push(entry)
          return {
            unsubscribe: () => {
              entry.unsubscribed = true
            },
          }
        },
      },
      cancel: { mutate: cancel },
      listActive: { query: vi.fn(async () => options.listActive ?? []) },
      latestForSubChat: { query: vi.fn(async () => options.latest ?? null) },
    },
    chats: { getSubChat: { query: getSubChat } },
  }
  return { client, attaches, start, cancel, getSubChat }
}

function event(seq: number, chunk: unknown): RunViewerEvent {
  return { type: "event", seq, event: chunk as any }
}

function collectStream(): {
  controller: ReadableStreamDefaultController<any>
  chunks: any[]
  done: Promise<{ chunks: any[]; error: unknown }>
} {
  let controller!: ReadableStreamDefaultController<any>
  const stream = new ReadableStream<any>({
    start: (c) => {
      controller = c
    },
  })
  const chunks: any[] = []
  const done = (async () => {
    const reader = stream.getReader()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) return { chunks, error: null }
        chunks.push(value)
      }
    } catch (error) {
      return { chunks, error }
    }
  })()
  return { controller, chunks, done }
}

function fakeChat(messages: any[], status = "ready"): ResumableChat {
  const chat = {
    status,
    messages,
    get lastMessage() {
      return chat.messages[chat.messages.length - 1]
    },
  }
  return chat
}

beforeEach(() => {
  agentChatStore.clear()
  appStore.set(runNoticesAtom, new Map())
})
afterEach(() => {
  vi.useRealTimers()
})

describe("attachRun", () => {
  it("applies every seq once: a replayed subscription is deduplicated", async () => {
    const { client, attaches } = fakeClient()
    const { controller, done } = collectStream()
    attachRun({
      client,
      subChatId: SUB,
      runId: "run-1",
      afterSeq: 0,
      controller,
      transform: (chunk) => chunk,
      messageId: "user-1",
    })
    agentChatStore.setPendingClientMessageId(SUB, "user-1", "user-1")
    const [first] = attaches
    expect(first.input).toEqual({ runId: "run-1", afterSeq: 0 })
    first.handlers.onData({ type: "snapshot", run: record(), messageRevision: 1 })
    first.handlers.onData(event(1, { type: "start" }))
    first.handlers.onData(event(2, { type: "text-start", id: "t" }))
    expect(agentChatStore.getRunCursor(SUB)).toEqual({ runId: "run-1", seq: 2 })

    // The WebSocket client re-sent the subscription: the server replays from 0.
    first.handlers.onData({ type: "snapshot", run: record({ lastSeq: 3 }), messageRevision: 1 })
    first.handlers.onData(event(1, { type: "start" }))
    first.handlers.onData(event(2, { type: "text-start", id: "t" }))
    first.handlers.onData(event(3, { type: "text-delta", id: "t", delta: "Hi" }))
    first.handlers.onData(event(4, { type: "text-end", id: "t" }))
    first.handlers.onData(event(5, { type: "finish" }))

    const result = await done
    expect(result.error).toBeNull()
    expect(result.chunks.map((c) => c.type)).toEqual(["start", "text-start", "text-delta", "text-end", "finish"])
    // Terminal event: the attempt is settled and the cursor is gone.
    expect(agentChatStore.getPendingClientMessageId(SUB, "user-1")).toBeUndefined()
    expect(agentChatStore.getRunCursor(SUB)).toBeUndefined()
    expect(first.unsubscribed).toBe(true)
  })

  it("re-attaches after a connection loss from its cursor and receives exactly the remaining events", async () => {
    vi.useFakeTimers()
    const { client, attaches } = fakeClient()
    const { controller, done } = collectStream()
    const attachment = attachRun({
      client,
      subChatId: SUB,
      runId: "run-1",
      afterSeq: 0,
      controller,
      transform: (chunk) => chunk,
      retryDelaysMs: [1_000],
    })
    const [first] = attaches
    first.handlers.onData({ type: "snapshot", run: record(), messageRevision: 1 })
    first.handlers.onData(event(1, { type: "start" }))
    first.handlers.onData(event(2, { type: "start-step" }))
    first.handlers.onError({ message: "The Gora server is unreachable", data: { cause: "SERVER_OFFLINE" } })
    expect(attachment.attempts).toBe(1)
    expect(attaches).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(1_000)
    expect(attaches).toHaveLength(2)
    const second = attaches[1]
    expect(second.input).toEqual({ runId: "run-1", afterSeq: 2 })
    second.handlers.onData({ type: "snapshot", run: record({ lastSeq: 4 }), messageRevision: 1 })
    second.handlers.onData(event(3, { type: "finish-step" }))
    second.handlers.onData(event(4, { type: "finish" }))

    vi.useRealTimers()
    const result = await done
    expect(result.error).toBeNull()
    expect(result.chunks.map((c) => c.type)).toEqual(["start", "start-step", "finish-step", "finish"])
    expect(attachment.attempts).toBe(0) // the snapshot reset the backoff
  })

  it("fails the stream on a non-recoverable error and never retries", async () => {
    const { client, attaches } = fakeClient()
    const { controller, done } = collectStream()
    const onFailure = vi.fn()
    attachRun({
      client,
      subChatId: SUB,
      runId: "run-1",
      afterSeq: 0,
      controller,
      transform: (chunk) => chunk,
      onFailure,
      retryDelaysMs: [0],
    })
    attaches[0].handlers.onError(new Error("Run not found: run-1"))
    const result = await done
    expect((result.error as Error).message).toBe("Run not found: run-1")
    expect(onFailure).toHaveBeenCalledTimes(1)
    expect(attaches).toHaveLength(1)
  })

  it("shows an interrupted/uncertain snapshot as a notice and swallows recovery's synthetic error", async () => {
    const { client, attaches } = fakeClient()
    const { controller, done } = collectStream()
    attachRun({ client, subChatId: SUB, runId: "run-1", afterSeq: 0, controller, transform: (chunk) => chunk })
    const uncertain = record({
      status: "uncertain",
      errorText: "Interrupted by runtime restart: tool Bash (toolCallId=abc) had no result",
      uncertainty: "tool Bash (toolCallId=abc) had no result before the runtime restarted",
      finishedAt: 42,
    })
    attaches[0].handlers.onData({ type: "snapshot", run: uncertain, messageRevision: 1 })
    attaches[0].handlers.onData(event(1, { type: "start" }))
    attaches[0].handlers.onData(event(2, { type: "tool-input-start", toolCallId: "abc", toolName: "Bash" }))
    attaches[0].handlers.onData(event(3, { type: "error", errorText: uncertain.errorText }))
    attaches[0].handlers.onData(event(4, { type: "finish" }))
    attaches[0].handlers.onComplete()

    const result = await done
    expect(result.error).toBeNull()
    expect(result.chunks.map((c) => c.type)).toEqual(["start", "tool-input-start", "finish"])
    expect(appStore.get(runNoticesAtom).get(SUB)).toEqual({
      runId: "run-1",
      status: "uncertain",
      reason: "tool Bash (toolCallId=abc) had no result before the runtime restarted",
      at: 42,
    })
  })

  it("lets the transport drop or fail on a chunk (auth-error) without enqueueing it", async () => {
    const { client, attaches } = fakeClient()
    const { controller, done } = collectStream()
    attachRun({
      client,
      subChatId: SUB,
      runId: "run-1",
      afterSeq: 0,
      controller,
      transform: (chunk, viewer) => {
        if (chunk.type === "retry-notification") return null
        if (chunk.type === "auth-error") {
          viewer.fail(new Error("Authentication required"))
          return null
        }
        return chunk
      },
    })
    attaches[0].handlers.onData({ type: "snapshot", run: record(), messageRevision: 1 })
    attaches[0].handlers.onData(event(1, { type: "start" }))
    attaches[0].handlers.onData(event(2, { type: "retry-notification", message: "again" }))
    attaches[0].handlers.onData(event(3, { type: "auth-error", errorText: "login" }))
    const result = await done
    expect(result.chunks.map((c) => c.type)).toEqual(["start"])
    expect((result.error as Error).message).toBe("Authentication required")
    expect(attaches[0].unsubscribed).toBe(true)
  })
})

describe("startRun", () => {
  const input = { subChatId: SUB, chatId: "chat-1", prompt: "hi", cwd: "/p", mode: "agent" }

  it("uses the user message id and reuses it for a retry whose outcome is still unknown", async () => {
    const { client, start } = fakeClient({
      start: (payload) => ({
        runId: "run-1",
        status: start.mock.calls.length > 1 ? "running" : "accepted",
        lastSeq: 0,
        deduplicated: start.mock.calls.length > 1,
        ...(payload.clientMessageId === "user-1" ? {} : {}),
      }),
    })
    const first = await startRun({ client, subChatId: SUB, messageId: "user-1", provider: "claude-code", input })
    expect(first.clientMessageId).toBe("user-1")
    expect(start).toHaveBeenLastCalledWith({ provider: "claude-code", clientMessageId: "user-1", input })
    expect(agentChatStore.getPendingClientMessageId(SUB, "user-1")).toBe("user-1")

    // The ack was lost (no finish seen): the same id goes out again → same run, no second execution.
    const retry = await startRun({ client, subChatId: SUB, messageId: "user-1", provider: "claude-code", input })
    expect(retry.clientMessageId).toBe("user-1")
    expect(retry.started).toMatchObject({ runId: "run-1", deduplicated: true })
    expect(start.mock.calls.map((call) => call[0].clientMessageId)).toEqual(["user-1", "user-1"])
  })

  it("starts a new run for an explicit resend of a message whose run already ended", async () => {
    const seen: string[] = []
    const { client } = fakeClient({
      start: (payload) => {
        seen.push(payload.clientMessageId)
        return payload.clientMessageId === "user-1"
          ? { runId: "run-old", status: "failed", lastSeq: 9, deduplicated: true }
          : { runId: "run-new", status: "accepted", lastSeq: 0, deduplicated: false }
      },
    })
    // No pending attempt in this window (e.g. after a reload).
    const result = await startRun({ client, subChatId: SUB, messageId: "user-1", provider: "claude-code", input })
    expect(result.started.runId).toBe("run-new")
    expect(seen).toHaveLength(2)
    expect(seen[0]).toBe("user-1")
    expect(seen[1]).toMatch(/^user-1:/)
    expect(agentChatStore.getPendingClientMessageId(SUB, "user-1")).toBe(seen[1])
  })

  it("retries once with a fresh id when the same id was submitted with a different payload (CONFLICT)", async () => {
    const seen: string[] = []
    const { client } = fakeClient({
      start: (payload) => {
        seen.push(payload.clientMessageId)
        if (payload.clientMessageId === "user-1") {
          throw Object.assign(new Error("already submitted with a different payload"), { data: { code: "CONFLICT" } })
        }
        return { runId: "run-2", status: "accepted", lastSeq: 0, deduplicated: false }
      },
    })
    const result = await startRun({ client, subChatId: SUB, messageId: "user-1", provider: "claude-code", input })
    expect(result.started.runId).toBe("run-2")
    expect(seen).toHaveLength(2)
    expect(seen[1]).toMatch(/^user-1:/)
  })

  it("propagates other start failures (nothing was accepted)", async () => {
    const { client } = fakeClient({
      start: () => {
        throw new Error("Claude Code is unavailable")
      },
    })
    await expect(
      startRun({ client, subChatId: SUB, messageId: "user-1", provider: "claude-code", input }),
    ).rejects.toThrow("Claude Code is unavailable")
    expect(agentChatStore.getPendingClientMessageId(SUB, "user-1")).toBeUndefined()
  })
})

describe("reconnectToRun", () => {
  const user = { id: "user-1", role: "user", parts: [{ type: "text", text: "hi" }] }
  const partial = { id: "assistant-partial", role: "assistant", parts: [{ type: "text", text: "He" }] }
  const answer = { id: "assistant-final", role: "assistant", parts: [{ type: "text", text: "Hello" }] }

  it("active run: hydrates from the authoritative transcript and attaches from the first event", async () => {
    const { client } = fakeClient({ listActive: [record({ lastSeq: 7 })], transcript: [user] })
    const chat = fakeChat([user, partial])
    const buildStream = vi.fn((run: RunRecord, afterSeq: number) => {
      const { controller } = collectStream()
      return attachRun({ client, subChatId: SUB, runId: run.id, afterSeq, controller, transform: (c) => c }) && new ReadableStream()
    })
    const stream = await reconnectToRun({ client, subChatId: SUB, chat, acceptsProvider: () => true, buildStream })
    expect(stream).not.toBeNull()
    expect(buildStream).toHaveBeenCalledWith(expect.objectContaining({ id: "run-1" }), 0)
    // The half-built assistant message is gone; the run's events rebuild it.
    expect(chat.messages).toEqual([user])
  })

  it("does nothing while this window is already streaming", async () => {
    const { client } = fakeClient({ listActive: [record()] })
    const buildStream = vi.fn()
    const stream = await reconnectToRun({
      client,
      subChatId: SUB,
      chat: fakeChat([user], "streaming"),
      acceptsProvider: () => true,
      buildStream,
    })
    expect(stream).toBeNull()
    expect(buildStream).not.toHaveBeenCalled()
    expect(client.runs.listActive.query).not.toHaveBeenCalled()
  })

  it("leaves a run of another provider to its own transport", async () => {
    const { client } = fakeClient({ listActive: [record({ provider: "codex" })], transcript: [user] })
    const buildStream = vi.fn()
    const stream = await reconnectToRun({
      client,
      subChatId: SUB,
      chat: fakeChat([user]),
      acceptsProvider: (provider) => provider === "claude-code",
      buildStream,
    })
    expect(stream).toBeNull()
    expect(buildStream).not.toHaveBeenCalled()
  })

  it("finished run: shows the persisted final message without attaching", async () => {
    const { client, getSubChat } = fakeClient({
      listActive: [],
      latest: record({ status: "completed", lastSeq: 5, finishedAt: 9 }),
      transcript: [user, answer],
    })
    agentChatStore.setStreamId(SUB, "run-1")
    const chat = fakeChat([user])
    const buildStream = vi.fn()
    const stream = await reconnectToRun({ client, subChatId: SUB, chat, acceptsProvider: () => true, buildStream })
    expect(stream).toBeNull()
    expect(buildStream).not.toHaveBeenCalled()
    expect(getSubChat).toHaveBeenCalledWith({ id: SUB })
    expect(chat.messages).toEqual([user, answer])
    expect(agentChatStore.getStreamId(SUB)).toBeNull()
    expect(appStore.get(runNoticesAtom).get(SUB)).toBeUndefined()
  })

  it("interrupted run: publishes the notice and replays its persisted partial output once", async () => {
    const interrupted = record({
      status: "interrupted",
      errorText: "Interrupted by runtime restart",
      lastSeq: 4,
      finishedAt: 50,
    })
    const { client } = fakeClient({ listActive: [], latest: interrupted, transcript: [user] })
    const chat = fakeChat([user])
    const buildStream = vi.fn(() => new ReadableStream())
    const stream = await reconnectToRun({ client, subChatId: SUB, chat, acceptsProvider: () => true, buildStream })
    expect(stream).not.toBeNull()
    expect(buildStream).toHaveBeenCalledWith(expect.objectContaining({ id: "run-1", status: "interrupted" }), 0)
    expect(appStore.get(runNoticesAtom).get(SUB)).toEqual({
      runId: "run-1",
      status: "interrupted",
      reason: "Interrupted by runtime restart",
      at: 50,
    })
    // A replay is not a completion (no sound / notification).
    expect(agentChatStore.wasManuallyAborted(SUB)).toBe(true)

    // Looking again (remount) keeps the notice and does not replay a second time.
    const again = await reconnectToRun({ client, subChatId: SUB, chat, acceptsProvider: () => true, buildStream })
    expect(again).toBeNull()
    expect(buildStream).toHaveBeenCalledTimes(1)
  })

  it("uncertain run whose message was answered later is only a notice", async () => {
    const uncertain = record({
      id: "run-old",
      clientMessageId: "user-0",
      status: "uncertain",
      uncertainty: "tool Write (toolCallId=w1) had no result before the runtime restarted",
      errorText: "Interrupted by runtime restart: tool Write…",
    })
    const { client } = fakeClient({ listActive: [], latest: uncertain, transcript: [user, answer] })
    const chat = fakeChat([user, answer])
    const buildStream = vi.fn()
    const stream = await reconnectToRun({ client, subChatId: SUB, chat, acceptsProvider: () => true, buildStream })
    expect(stream).toBeNull()
    expect(buildStream).not.toHaveBeenCalled()
    expect(appStore.get(runNoticesAtom).get(SUB)).toMatchObject({
      runId: "run-old",
      status: "uncertain",
      reason: "tool Write (toolCallId=w1) had no result before the runtime restarted",
    })
  })

  it("collapses concurrent reconnects of one sub-chat into the first", async () => {
    const { client } = fakeClient({ listActive: [record()], transcript: [user] })
    const buildStream = vi.fn(() => new ReadableStream())
    const chat = fakeChat([user])
    const [first, second] = await Promise.all([
      reconnectToRun({ client, subChatId: SUB, chat, acceptsProvider: () => true, buildStream }),
      reconnectToRun({ client, subChatId: SUB, chat, acceptsProvider: () => true, buildStream }),
    ])
    expect(first).not.toBeNull()
    expect(second).toBeNull()
    expect(buildStream).toHaveBeenCalledTimes(1)
  })

  it("survives a runtime that cannot be reached", async () => {
    const { client } = fakeClient()
    ;(client.runs.listActive.query as any).mockRejectedValueOnce(new Error("The Gora server is unreachable"))
    const stream = await reconnectToRun({
      client,
      subChatId: SUB,
      chat: fakeChat([user]),
      acceptsProvider: () => true,
      buildStream: vi.fn(),
    })
    expect(stream).toBeNull()
  })
})

describe("hydrateFromTranscript", () => {
  it("replaces the Chat's messages only when the transcript differs", async () => {
    const user = { id: "u", role: "user", parts: [] }
    const answer = { id: "a", role: "assistant", parts: [] }
    const { client } = fakeClient({ transcript: [user, answer] })
    const same = fakeChat([user, answer])
    expect(await hydrateFromTranscript(client, SUB, same)).toBe(false)
    const behind = fakeChat([user])
    expect(await hydrateFromTranscript(client, SUB, behind)).toBe(true)
    expect(behind.messages).toEqual([user, answer])
    expect(await hydrateFromTranscript(client, SUB, undefined)).toBe(false)
  })

  it("tells the transcript store the Chat now holds the whole transcript", async () => {
    const user = { id: "u", role: "user", parts: [] }
    const answer = { id: "a", role: "assistant", parts: [] }
    const { client } = fakeClient({ transcript: [user, answer] })
    const listener = vi.fn()
    setFullTranscriptListener(listener)
    try {
      expect(await hydrateFromTranscript(client, SUB, fakeChat([answer]))).toBe(true)
      expect(listener).toHaveBeenCalledWith(SUB, [user, answer], null)
      listener.mockClear()
      expect(await hydrateFromTranscript(client, SUB, fakeChat([user, answer]))).toBe(false)
      expect(listener).not.toHaveBeenCalled()
    } finally {
      setFullTranscriptListener(null)
    }
  })
})
