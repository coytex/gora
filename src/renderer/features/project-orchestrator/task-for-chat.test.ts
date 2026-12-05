import { afterEach, describe, expect, it, vi } from "vitest"
import { createTaskForChatBatcher } from "./task-for-chat-batcher"

afterEach(() => { vi.useRealTimers() })

describe("taskForChat batching", () => {
  it("answers every composer asking within the window with one call", async () => {
    vi.useFakeTimers()
    const fetchMany = vi.fn(async (chatIds: string[]) => Object.fromEntries(chatIds.map((id) => [id, id === "b" ? null : ({ id: `task-${id}` } as any)])))
    const batcher = createTaskForChatBatcher(fetchMany, 16)
    const answers = Promise.all(["a", "b", "c", "a"].map((id) => batcher.load(id)))
    await vi.advanceTimersByTimeAsync(20)
    expect(await answers).toEqual([{ id: "task-a" }, null, { id: "task-c" }, { id: "task-a" }])
    expect(fetchMany).toHaveBeenCalledTimes(1)
    expect(fetchMany).toHaveBeenCalledWith(["a", "b", "c"])
  })

  it("measurement: 12 mounted composers refreshed by one event are 1 call, not 12", async () => {
    vi.useFakeTimers()
    const fetchMany = vi.fn(async () => ({}))
    const batcher = createTaskForChatBatcher(fetchMany, 16)
    const all = Promise.all(Array.from({ length: 12 }, (_, i) => batcher.load(`chat-${i}`)))
    await vi.advanceTimersByTimeAsync(20)
    await all
    expect(fetchMany).toHaveBeenCalledTimes(1)
  })

  it("rejects every waiter when the call fails and starts a new batch afterwards", async () => {
    vi.useFakeTimers()
    const fetchMany = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ a: null })
    const batcher = createTaskForChatBatcher(fetchMany, 16)
    const settled = Promise.allSettled([batcher.load("a"), batcher.load("b")])
    await vi.advanceTimersByTimeAsync(20)
    expect((await settled).map((r) => r.status)).toEqual(["rejected", "rejected"])
    const again = batcher.load("a")
    await vi.advanceTimersByTimeAsync(20)
    expect(await again).toBeNull()
  })
})
