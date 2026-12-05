/**
 * Coalescing of run stream chunks before they reach the AI SDK Chat (perf plan #4).
 *
 * The Chat deep-clones the streaming message once per chunk, so what matters
 * is (a) how many chunks leave the buffer per second and (b) that the message
 * the SDK builds from them is exactly the one it builds from the raw run.
 * (b) is checked with the SDK's own reducer (`readUIMessageStream`) on a
 * synthetic run with tool boundaries, interleaved ids, per-delta metadata (the
 * ACP shape), a replayed subscription, a re-attach from the cursor and Stop.
 */
import { readUIMessageStream } from "ai"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
const perf = vi.hoisted(() => ({ setStreamingContext: vi.fn() }))
vi.mock("../../../../lib/perf/perf-log", () => perf)

import { agentChatStore } from "../../stores/agent-chat-store"
import { createRunChunkBuffer, foldMessageMetadata } from "../run-chunk-buffer"
import { attachRun, type RunRecord, type RunsClient } from "../run-replay"

const SUB = "sub-buffer"

function record(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: "run-1", clientMessageId: "user-1", requestHash: "h", subChatId: SUB, chatId: "chat-1", target: "workspace",
    provider: "kimi", status: "running", ownerEpoch: 1, lastSeq: 0, providerSessionId: null, errorText: null,
    uncertainty: null, acceptedAt: 1, startedAt: 1, finishedAt: null, createdAt: 1, updatedAt: 1, parentRunId: null,
    ...overrides,
  } as RunRecord
}

type Handlers = Parameters<RunsClient["runs"]["attach"]["subscribe"]>[1]

function fakeClient() {
  const attaches: Array<{ input: { runId: string; afterSeq: number }; handlers: Handlers }> = []
  const client = {
    runs: {
      attach: {
        subscribe: (input: { runId: string; afterSeq: number }, handlers: Handlers) => {
          attaches.push({ input, handlers })
          return { unsubscribe: () => {} }
        },
      },
    },
  } as unknown as RunsClient
  return { client, attaches }
}

/** A stream whose enqueued chunks are recorded the moment they are enqueued. */
function recordingStream() {
  const chunks: any[] = []
  let closed = false
  const controller = {
    enqueue: (chunk: any) => {
      if (closed) throw new TypeError("stream is closed")
      chunks.push(chunk)
    },
    close: () => {
      closed = true
    },
    error: () => {
      closed = true
    },
  } as unknown as ReadableStreamDefaultController<any>
  return { controller, chunks, isClosed: () => closed }
}

function pieces(text: string, size: number): string[] {
  const out: string[] = []
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size))
  return out
}

/** Per-delta metadata, as an ACP run sends it. */
function usage(n: number): any {
  return { type: "message-metadata", messageMetadata: { outputTokens: n, usage: { output: n } } }
}

function tool(id: string, name: string, input: Record<string, unknown>, output: unknown): any[] {
  return [
    { type: "tool-input-start", toolCallId: id, toolName: name },
    ...pieces(JSON.stringify(input), 7).map((inputTextDelta) => ({ type: "tool-input-delta", toolCallId: id, inputTextDelta })),
    { type: "tool-input-available", toolCallId: id, toolName: name, input },
    { type: "tool-output-available", toolCallId: id, output },
  ]
}

/** Reasoning, text with metadata after every delta, two tools, two text parts open at once, a closing answer. */
function syntheticRun(): any[] {
  let tokens = 0
  const withUsage = (chunk: any) => [chunk, usage(++tokens)]
  return [
    { type: "start", messageId: "run-run-1", messageMetadata: { model: "kimi", usage: { input: 12 } } },
    { type: "start-step" },
    { type: "reasoning-start", id: "r1" },
    ...pieces("Сначала прочитаю файл, потом поправлю импорт.", 3).map((delta) => ({ type: "reasoning-delta", id: "r1", delta })),
    { type: "reasoning-end", id: "r1" },
    { type: "text-start", id: "x1" },
    ...pieces("Читаю конфигурацию и ищу место ошибки. ", 2).flatMap((delta) => withUsage({ type: "text-delta", id: "x1", delta })),
    { type: "text-end", id: "x1" },
    ...tool("t1", "Read", { file_path: "/srv/app/config.ts", limit: 200 }, { content: "export const a = 1\n".repeat(40) }),
    { type: "finish-step" },
    { type: "start-step" },
    ...tool("t2", "Bash", { command: "npm test -- config", description: "run the config tests" }, { stdout: "ok", exitCode: 0 }),
    // Two text parts open at once: their deltas interleave and must stay per part.
    { type: "text-start", id: "x2" },
    { type: "text-start", id: "x3" },
    ...pieces("abcdefghijklmnopqrstuvwxyz", 2).flatMap((delta, i) => [
      { type: "text-delta", id: i % 2 ? "x3" : "x2", delta },
      ...(i % 3 === 0 ? [usage(++tokens)] : []),
    ]),
    { type: "text-end", id: "x2" },
    { type: "text-end", id: "x3" },
    { type: "text-start", id: "x4" },
    ...pieces("Готово: импорт исправлен, тесты проходят.", 1).flatMap((delta) => withUsage({ type: "text-delta", id: "x4", delta })),
    { type: "text-end", id: "x4" },
    { type: "finish-step" },
    { type: "message-metadata", messageMetadata: { usage: { input: 12, output: tokens }, totalCostUsd: 0.01 } },
    { type: "finish" },
  ]
}

/** The message the AI SDK builds from a chunk sequence. */
async function sdkMessage(chunks: any[]): Promise<any> {
  const stream = new ReadableStream<any>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  })
  let last: any
  for await (const message of readUIMessageStream({ stream })) last = message
  return structuredClone(last)
}

beforeEach(() => {
  agentChatStore.clear()
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe("createRunChunkBuffer", () => {
  it("sends the first delta at once and merges the ones that follow within the window", () => {
    const out: any[] = []
    const buffer = createRunChunkBuffer((chunk) => out.push(chunk), 50)
    buffer.push({ type: "text-delta", id: "a", delta: "H" })
    expect(out).toEqual([{ type: "text-delta", id: "a", delta: "H" }])
    buffer.push({ type: "text-delta", id: "a", delta: "e" })
    buffer.push({ type: "text-delta", id: "a", delta: "l", providerMetadata: { p: 1 } })
    buffer.push({ type: "text-delta", id: "a", delta: "lo" })
    expect(out).toHaveLength(1)
    vi.advanceTimersByTime(49)
    expect(out).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(out.slice(1)).toEqual([{ type: "text-delta", id: "a", delta: "ello", providerMetadata: { p: 1 } }])
  })

  it("keeps arrival order: another id or type starts a new chunk, any other chunk releases what waited first", () => {
    const out: any[] = []
    const buffer = createRunChunkBuffer((chunk) => out.push(chunk), 50)
    buffer.push({ type: "text-start", id: "a" })
    buffer.push({ type: "text-delta", id: "a", delta: "1" }) // leaves at once
    buffer.push({ type: "text-delta", id: "a", delta: "2" })
    buffer.push({ type: "text-delta", id: "b", delta: "3" })
    buffer.push({ type: "text-delta", id: "a", delta: "4" })
    buffer.push({ type: "reasoning-delta", id: "a", delta: "5" })
    buffer.push({ type: "tool-input-delta", toolCallId: "t", inputTextDelta: '{"a"' })
    buffer.push({ type: "tool-input-delta", toolCallId: "t", inputTextDelta: ":1}" })
    buffer.push({ type: "tool-input-available", toolCallId: "t", toolName: "Bash", input: { a: 1 } })
    expect(out).toEqual([
      { type: "text-start", id: "a" },
      { type: "text-delta", id: "a", delta: "1" },
      { type: "text-delta", id: "a", delta: "2" },
      { type: "text-delta", id: "b", delta: "3" },
      { type: "text-delta", id: "a", delta: "4" },
      { type: "reasoning-delta", id: "a", delta: "5" },
      { type: "tool-input-delta", toolCallId: "t", inputTextDelta: '{"a":1}' },
      { type: "tool-input-available", toolCallId: "t", toolName: "Bash", input: { a: 1 } },
    ])
  })

  it("folds the metadata of a window into one chunk after its deltas, so deltas around it still merge", () => {
    const out: any[] = []
    const buffer = createRunChunkBuffer((chunk) => out.push(chunk), 50)
    buffer.push({ type: "text-delta", id: "a", delta: "0" })
    out.length = 0
    for (let i = 1; i <= 5; i++) {
      buffer.push({ type: "text-delta", id: "a", delta: String(i) })
      buffer.push({ type: "message-metadata", messageMetadata: { outputTokens: i, usage: { output: i }, model: i === 1 ? "kimi" : undefined } })
    }
    vi.advanceTimersByTime(50)
    expect(out).toEqual([
      { type: "text-delta", id: "a", delta: "12345" },
      { type: "message-metadata", messageMetadata: { outputTokens: 5, usage: { output: 5 }, model: "kimi" } },
    ])
  })

  it("sends a metadata chunk on its own when one merge could not stand for two", () => {
    // `usage` goes object → number → object: the second object replaces, it does not merge into the first.
    expect(foldMessageMetadata({ usage: 3 }, { usage: { output: 1 } })).toBeNull()
    expect(foldMessageMetadata({ usage: { input: 1 } }, { usage: { output: 2 }, done: true })).toEqual({
      usage: { input: 1, output: 2 },
      done: true,
    })
    const out: any[] = []
    const buffer = createRunChunkBuffer((chunk) => out.push(chunk), 50)
    buffer.push({ type: "text-delta", id: "a", delta: "0" })
    out.length = 0
    buffer.push({ type: "message-metadata", messageMetadata: { usage: 3 } })
    buffer.push({ type: "message-metadata", messageMetadata: { usage: { output: 1 } } })
    buffer.flush()
    expect(out).toEqual([
      { type: "message-metadata", messageMetadata: { usage: 3 } },
      { type: "message-metadata", messageMetadata: { usage: { output: 1 } } },
    ])
  })

  it("discard forgets what waits and its timer", () => {
    const out: any[] = []
    const buffer = createRunChunkBuffer((chunk) => out.push(chunk), 50)
    buffer.push({ type: "text-delta", id: "a", delta: "1" })
    buffer.push({ type: "text-delta", id: "a", delta: "2" })
    buffer.discard()
    vi.advanceTimersByTime(200)
    expect(out).toEqual([{ type: "text-delta", id: "a", delta: "1" }])
  })
})

describe("attachRun coalescing", () => {
  /** Deliver `events` (seq = index + 1) to `handlers`, `gapMs` of simulated time apart. */
  function deliver(handlers: Handlers, events: any[], from: number, to: number, gapMs: number): void {
    for (let i = from; i < to; i++) {
      handlers.onData({ type: "event", seq: i + 1, event: events[i] })
      if (gapMs > 0) vi.advanceTimersByTime(gapMs)
    }
  }

  it("builds the same message as the raw run, with far fewer chunks", async () => {
    const events = syntheticRun()
    const { client, attaches } = fakeClient()
    const { controller, chunks } = recordingStream()
    attachRun({ client, subChatId: SUB, runId: "run-1", afterSeq: 0, controller, transform: (chunk) => chunk })
    attaches[0].handlers.onData({ type: "snapshot", run: record(), messageRevision: 1 })
    deliver(attaches[0].handlers, events, 0, events.length, 4) // 250 chunks a second

    vi.useRealTimers()
    expect(await sdkMessage(chunks)).toEqual(await sdkMessage(events))
    // Nothing but appended text and metadata was merged, and nothing was reordered around another chunk.
    const structural = (list: any[]) =>
      list.filter((c) => !/-delta$|^message-metadata$/.test(c.type)).map((c) => `${c.type}:${c.id ?? c.toolCallId ?? ""}`)
    expect(structural(chunks)).toEqual(structural(events))
    const mergeable = (list: any[]) => list.filter((c) => /-delta$|^message-metadata$/.test(c.type)).length
    expect(mergeable(events)).toBeGreaterThan(150)
    expect(mergeable(chunks)).toBeLessThan(mergeable(events) / 2)
  })

  it("a replayed subscription and a re-attach from the cursor change nothing", async () => {
    const events = syntheticRun()
    const cut = events.findIndex((e) => e.type === "tool-input-delta" && e.toolCallId === "t2") + 2 // inside t2's input
    const { client, attaches } = fakeClient()
    const { controller, chunks } = recordingStream()
    attachRun({
      client, subChatId: SUB, runId: "run-1", afterSeq: 0, controller, transform: (chunk) => chunk, retryDelaysMs: [1_000],
    })
    const first = attaches[0].handlers
    first.onData({ type: "snapshot", run: record(), messageRevision: 1 })
    deliver(first, events, 0, 30, 4)
    // The WebSocket client re-sent the subscription: the server replays from the first event.
    first.onData({ type: "snapshot", run: record({ lastSeq: cut }), messageRevision: 1 })
    deliver(first, events, 0, cut, 0)
    // The connection drops with deltas still waiting; the viewer re-attaches from its cursor.
    first.onError({ message: "The Gora server is unreachable", data: { cause: "SERVER_OFFLINE" } })
    vi.advanceTimersByTime(1_000)
    expect(attaches[1].input).toEqual({ runId: "run-1", afterSeq: cut })
    attaches[1].handlers.onData({ type: "snapshot", run: record({ lastSeq: events.length }), messageRevision: 1 })
    deliver(attaches[1].handlers, events, cut, events.length, 4)

    vi.useRealTimers()
    expect(await sdkMessage(chunks)).toEqual(await sdkMessage(events))
  })

  it("finish releases what waited before the stream closes", () => {
    const { client, attaches } = fakeClient()
    const { controller, chunks, isClosed } = recordingStream()
    attachRun({ client, subChatId: SUB, runId: "run-1", afterSeq: 0, controller, transform: (chunk) => chunk })
    const events = [
      { type: "start" },
      { type: "text-start", id: "x" },
      { type: "text-delta", id: "x", delta: "a" },
      { type: "text-delta", id: "x", delta: "b" },
      { type: "text-delta", id: "x", delta: "c" },
      { type: "finish" },
    ]
    deliver(attaches[0].handlers, events, 0, events.length, 0)
    expect(chunks.map((c) => (c.type === "text-delta" ? c.delta : c.type))).toEqual(["start", "text-start", "a", "bc", "finish"])
    expect(isClosed()).toBe(true)
  })

  it("reports the size streamed so far to the perf log and clears it when the run ends", () => {
    perf.setStreamingContext.mockClear()
    const { client, attaches } = fakeClient()
    const { controller } = recordingStream()
    attachRun({ client, subChatId: SUB, runId: "run-1", afterSeq: 0, controller, transform: (chunk) => chunk })
    const events = [
      { type: "start" },
      { type: "text-start", id: "x" },
      { type: "text-delta", id: "x", delta: "hello" },
      { type: "text-delta", id: "x", delta: " world" },
      { type: "finish" },
    ]
    deliver(attaches[0].handlers, events, 0, events.length, 0)
    const calls = perf.setStreamingContext.mock.calls.map((c) => c[0])
    expect(calls).toContainEqual({ subChatId: SUB, messageBytes: 5 })
    expect(calls).toContainEqual({ subChatId: SUB, messageBytes: 11 })
    expect(calls.at(-1)).toBeNull()
  })

  it("Stop (flush, then detach) shows what arrived before it; a bare detach writes nothing more", () => {
    const run = (stop: (attachment: ReturnType<typeof attachRun>) => void) => {
      const { client, attaches } = fakeClient()
      const { controller, chunks } = recordingStream()
      const attachment = attachRun({ client, subChatId: SUB, runId: "run-1", afterSeq: 0, controller, transform: (chunk) => chunk })
      const events = [
        { type: "start" },
        { type: "text-start", id: "x" },
        { type: "text-delta", id: "x", delta: "a" },
        { type: "text-delta", id: "x", delta: "b" },
        { type: "text-delta", id: "x", delta: "c" },
      ]
      deliver(attaches[0].handlers, events, 0, events.length, 0)
      stop(attachment)
      vi.advanceTimersByTime(500)
      return chunks.filter((c) => c.type === "text-delta").map((c) => c.delta).join("")
    }
    expect(run((attachment) => { attachment.flush(); attachment.detach() })).toBe("abc")
    // A viewer released because a new turn owns the Chat must not write into it (run-replay-merge.test.ts).
    expect(run((attachment) => attachment.detach())).toBe("a")
  })

  it("bounds what reaches the Chat to about 20 flushes a second whatever the provider sends", () => {
    const { client, attaches } = fakeClient()
    const { controller, chunks } = recordingStream()
    attachRun({ client, subChatId: SUB, runId: "run-1", afterSeq: 0, controller, transform: (chunk) => chunk })
    const handlers = attaches[0].handlers
    handlers.onData({ type: "event", seq: 1, event: { type: "start" } })
    handlers.onData({ type: "event", seq: 2, event: { type: "text-start", id: "x" } })
    const before = chunks.length
    // 2 s of an ACP run: 400 chunks a second, a metadata chunk after every delta.
    let seq = 2
    for (let i = 0; i < 400; i++) {
      handlers.onData({ type: "event", seq: ++seq, event: { type: "text-delta", id: "x", delta: "ab" } })
      handlers.onData({ type: "event", seq: ++seq, event: usage(i) })
      vi.advanceTimersByTime(5)
    }
    vi.advanceTimersByTime(50)
    const sent = chunks.slice(before)
    expect(sent.filter((c) => c.type === "text-delta").map((c) => c.delta).join("")).toBe("ab".repeat(400))
    expect(sent[sent.length - 1]).toEqual(usage(399))
    // 800 chunks in: at most one delta and one metadata chunk per 50 ms window out.
    expect(sent.length).toBeLessThanOrEqual(2 * (2_000 / 50) + 2)
  })
})
