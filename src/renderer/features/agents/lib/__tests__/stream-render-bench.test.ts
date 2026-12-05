/**
 * Benchmark-style check of the streaming path on a synthetic 5 MB turn (perf plan #4 and #5).
 *
 * Per chunk that reaches the AI SDK Chat it deep-clones the whole streaming message, and per render tick the
 * message store and the tool comparators look at every part. Timing is noisy in CI, so the assertions count
 * the work (chunks that reach the Chat = clones; JSON.stringify calls and characters) and the timings are only
 * printed. `coalesceMs: 0` is the old behaviour (every chunk goes through at once).
 */
import { createStore } from "jotai"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { getPerChatMessageKey, messageAtomFamily, syncMessagesWithStatusAtom, type Message } from "../../stores/message-store"
import { areToolPropsEqual } from "../../ui/agent-tool-utils"
import { agentChatStore } from "../../stores/agent-chat-store"
import { attachRun, type RunRecord, type RunsClient } from "../run-replay"

const SUB = "sub-bench"
const TOOLS = 60
const OUTPUT_CHARS = 85_000 // 60 x 85 KB: a 5 MB turn

type Handlers = Parameters<RunsClient["runs"]["attach"]["subscribe"]>[1]

function bigTurn(): Message {
  const parts: any[] = []
  for (let i = 0; i < TOOLS; i++) {
    parts.push({
      type: "tool-Read",
      toolCallId: `t${i}`,
      state: "output-available",
      input: { file_path: `/srv/app/file-${i}.ts` },
      output: { content: "x".repeat(OUTPUT_CHARS) },
    })
  }
  parts.push({ type: "text", text: "Разбираю результат", state: "streaming" })
  return { id: "a1", role: "assistant", parts }
}

function runChunks(count: number): any[] {
  const out: any[] = [{ type: "start" }, { type: "text-start", id: "x" }]
  for (let i = 0; i < count; i++) out.push({ type: "text-delta", id: "x", delta: "слово " }, { type: "message-metadata", messageMetadata: { outputTokens: i } })
  return out
}

/** Feeds 150 deltas/s (plus metadata after each: 300 chunks/s) for `seconds` and counts what reaches the Chat. */
function feed(coalesceMs: number, seconds: number): { reached: number; sent: number } {
  const chunks: any[] = []
  let handlers!: Handlers
  const client = { runs: { attach: { subscribe: (_i: unknown, h: Handlers) => ((handlers = h), { unsubscribe: () => {} }) } } } as unknown as RunsClient
  const controller = { enqueue: (c: any) => chunks.push(c), close: () => {}, error: () => {} } as unknown as ReadableStreamDefaultController<any>
  attachRun({ client, subChatId: SUB, runId: "run-1", afterSeq: 0, controller, transform: (c) => c, coalesceMs })
  const events = runChunks(150 * seconds)
  const perTick = 3 // 150 deltas/s, ticks of 20 ms
  let seq = 0
  for (let i = 0; i < events.length; ) {
    for (let k = 0; k < perTick * 2 && i < events.length; k++, i++) handlers.onData({ type: "event", seq: ++seq, event: events[i] })
    vi.advanceTimersByTime(20)
  }
  vi.advanceTimersByTime(100)
  return { reached: chunks.length, sent: events.length }
}

beforeEach(() => {
  vi.useFakeTimers()
  agentChatStore.clear()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("5 MB streaming turn", () => {
  it("clones: chunks that reach the Chat are bounded per second", () => {
    const seconds = 4
    const before = feed(0, seconds)
    const after = feed(50, seconds)
    const message = bigTurn()
    vi.useRealTimers()
    const t0 = performance.now()
    structuredClone(message)
    const cloneMs = performance.now() - t0
    // eslint-disable-next-line no-console
    console.log(
      `[bench] clones/s before=${(before.reached / seconds).toFixed(0)} after=${(after.reached / seconds).toFixed(0)}; ` +
        `one 5 MB clone ${cloneMs.toFixed(1)} ms => main thread per second before≈${((before.reached / seconds) * cloneMs).toFixed(0)} ms after≈${((after.reached / seconds) * cloneMs).toFixed(0)} ms`,
    )
    expect(before.reached / seconds).toBeGreaterThan(100)
    expect(after.reached / seconds).toBeLessThanOrEqual(2 * (1000 / 50) + 2)
  })

  it("render ticks: finished tool parts cost no serialising and keep their identity", () => {
    const store = createStore()
    const tick = (message: Message) =>
      store.set(syncMessagesWithStatusAtom, {
        messages: [structuredClone(message)], // what the SDK hands over per chunk
        status: "streaming",
        subChatId: SUB,
        updateGlobal: false,
      })
    const message = bigTurn()
    tick(message)
    const read = () => store.get(messageAtomFamily(getPerChatMessageKey(SUB, "a1")))!.parts!
    let prev = read()
    // The first comparison of a part only records what it looks like (one re-render each, as before).
    for (const part of prev.slice(0, TOOLS)) areToolPropsEqual({ part, chatStatus: "streaming" }, { part, chatStatus: "streaming" })
    const stringify = vi.spyOn(JSON, "stringify")
    let rerendered = 0
    vi.useRealTimers()
    const t0 = performance.now()
    for (let i = 0; i < 20; i++) {
      message.parts![TOOLS]!.text += " ещё"
      tick(message)
      const next = read()
      for (let p = 0; p < TOOLS; p++) {
        // The memo comparator React runs for every tool part per tick.
        if (!areToolPropsEqual({ part: prev[p], chatStatus: "streaming" }, { part: next[p], chatStatus: "streaming" })) rerendered++
      }
      prev = next
    }
    const ms = performance.now() - t0
    // eslint-disable-next-line no-console
    console.log(`[bench] 20 ticks of a 5 MB turn (structuredClone included): ${ms.toFixed(0)} ms; JSON.stringify calls=${stringify.mock.calls.length}; tool re-renders=${rerendered}`)
    expect(stringify).not.toHaveBeenCalled()
    expect(rerendered).toBe(0)
  })
})
