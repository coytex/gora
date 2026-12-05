import { describe, expect, it, vi } from "vitest"

vi.mock("../../../../lib/trpc", () => ({ trpc: {}, trpcClient: {} }))
vi.mock("../../stores/sub-chat-store", () => ({ readActiveSubChatId: () => null }))

import { createChatPrefetcher, HOVER_PREFETCH_DELAY_MS, PREFETCH_BUDGET, PREFETCH_COOLDOWN_MS, PREFETCH_MAX_BYTES, type ChatPrefetcherDeps } from "../chat-prefetch"

function harness(overrides: Partial<ChatPrefetcherDeps> = {}, meta: Record<string, unknown> = {}) {
  let clock = 1_000
  const timers: Array<{ at: number; fn: () => void; handle: number; live: boolean }> = []
  const loadMeta = vi.fn(async (chatId: string) => ({
    id: chatId,
    subChats: [{ id: `${chatId}-s1`, messageRevision: 3, messagesBytes: 50_000, updatedAt: new Date(1) }],
    ...meta,
  }) as never)
  const loadTranscript = vi.fn(async () => ({}))
  const prefetcher = createChatPrefetcher({
    now: () => clock,
    setTimer: (fn, ms) => {
      const timer = { at: clock + ms, fn, handle: timers.length, live: true }
      timers.push(timer)
      return timer.handle
    },
    clearTimer: (handle) => { timers[handle as number].live = false },
    isOpen: () => false,
    loadMeta,
    pickSubChat: (chatId) => `${chatId}-s1`,
    hasTranscript: () => false,
    loadTranscript,
    ...overrides,
  })
  const advance = async (ms: number) => {
    clock += ms
    for (const timer of timers) if (timer.live && timer.at <= clock) { timer.live = false; timer.fn() }
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return { prefetcher, loadMeta, loadTranscript, advance, setClock: (ms: number) => { clock += ms } }
}

describe("hover prefetch", () => {
  it("does nothing until the pointer has rested 150 ms", async () => {
    const h = harness()
    h.prefetcher.intent("c1")
    await h.advance(HOVER_PREFETCH_DELAY_MS - 1)
    expect(h.loadMeta).not.toHaveBeenCalled()
    await h.advance(1)
    expect(h.loadMeta).toHaveBeenCalledWith("c1")
    expect(h.loadTranscript).toHaveBeenCalledWith({ chatId: "c1", subChatId: "c1-s1", revision: 3, bytes: 50_000 })
  })

  it("leaving before the delay cancels it; moving to another row restarts the wait", async () => {
    const h = harness()
    h.prefetcher.intent("c1")
    await h.advance(100)
    h.prefetcher.cancel()
    await h.advance(500)
    expect(h.loadMeta).not.toHaveBeenCalled()
    h.prefetcher.intent("c1")
    await h.advance(100)
    h.prefetcher.intent("c2")
    await h.advance(100)
    expect(h.loadMeta).not.toHaveBeenCalled()
    await h.advance(60)
    expect(h.loadMeta).toHaveBeenCalledWith("c2")
    expect(h.loadMeta).toHaveBeenCalledTimes(1)
  })

  it("blur of another row does not cancel the pending one", async () => {
    const h = harness()
    h.prefetcher.intent("c1")
    h.prefetcher.cancel("c2")
    await h.advance(200)
    expect(h.loadMeta).toHaveBeenCalledWith("c1")
  })

  it("never fetches the open chat", async () => {
    const h = harness({ isOpen: (id) => id === "c1" })
    h.prefetcher.intent("c1")
    await h.advance(300)
    expect(h.loadMeta).not.toHaveBeenCalled()
  })

  it("fetches the row but not a big transcript (it would hold the link for seconds)", async () => {
    const h = harness({}, { subChats: [{ id: "c1-s1", messageRevision: 3, messagesBytes: PREFETCH_MAX_BYTES + 1, updatedAt: new Date(1) }] })
    h.prefetcher.intent("c1")
    await h.advance(300)
    expect(h.loadMeta).toHaveBeenCalled()
    expect(h.loadTranscript).not.toHaveBeenCalled()
  })

  it("skips a transcript that is already in memory at that revision", async () => {
    const h = harness({ hasTranscript: () => true })
    h.prefetcher.intent("c1")
    await h.advance(300)
    expect(h.loadTranscript).not.toHaveBeenCalled()
  })

  it("does not start a heavy fetch once the pointer left while the row was loading (cancellable)", async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const h = harness({
      loadMeta: async (chatId) => { await gate; return { id: chatId, subChats: [{ id: `${chatId}-s1`, messageRevision: 3, messagesBytes: 1000 }] } as never },
    })
    h.prefetcher.intent("c1")
    await h.advance(200)
    h.prefetcher.cancel()
    release()
    await h.advance(10)
    expect(h.loadTranscript).not.toHaveBeenCalled()
  })

  it("one prefetch at a time, a cooldown per chat, and a few per minute", async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const h = harness({ loadTranscript: vi.fn(async () => { await gate }) })
    h.prefetcher.intent("c1")
    await h.advance(200)
    h.prefetcher.intent("c2")
    await h.advance(200)
    expect(h.loadMeta).toHaveBeenCalledTimes(1) // c2 waited out: c1 still running
    release()
    await h.advance(10)
    h.prefetcher.intent("c1")
    await h.advance(200)
    expect(h.loadMeta).toHaveBeenCalledTimes(1) // c1 again inside the cooldown

    const many = harness()
    for (let i = 0; i < PREFETCH_BUDGET + 3; i++) {
      many.prefetcher.intent(`k${i}`)
      await many.advance(200)
    }
    expect(many.loadTranscript).toHaveBeenCalledTimes(PREFETCH_BUDGET)
    many.setClock(PREFETCH_COOLDOWN_MS + 70_000)
    many.prefetcher.intent("fresh")
    await many.advance(200)
    expect(many.loadTranscript).toHaveBeenCalledTimes(PREFETCH_BUDGET + 1)
  })

  it("a failing server is only a click that is not faster", async () => {
    const h = harness({ loadMeta: vi.fn().mockRejectedValue(new Error("offline")) })
    h.prefetcher.intent("c1")
    await expect(h.advance(300)).resolves.toBeUndefined()
    h.prefetcher.intent("c2")
    await h.advance(300)
  })
})
