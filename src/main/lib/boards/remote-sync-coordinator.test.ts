import { describe, expect, it } from "vitest"
import {
  BOARD_SYNC_INTERVAL_MS,
  BoardSyncCoordinator,
  type CoordinatedBoardSyncResult,
} from "./remote-sync-coordinator"

function fakeInterval() {
  let callback: (() => void) | undefined
  let intervalMs = 0
  let cleared = false
  return {
    setInterval: ((next: () => void, milliseconds?: number) => {
      callback = next
      intervalMs = milliseconds ?? 0
      return { unref() {} }
    }) as unknown as typeof setInterval,
    clearInterval: (() => {
      cleared = true
    }) as unknown as typeof clearInterval,
    tick: () => callback?.(),
    get intervalMs() {
      return intervalMs
    },
    get cleared() {
      return cleared
    },
  }
}

const synced = (): CoordinatedBoardSyncResult => ({
  status: "synced",
  retryable: false,
})

describe("BoardSyncCoordinator", () => {
  it("recovers every remote board at startup and runs a 15-second tick", async () => {
    const timer = fakeInterval()
    const calls: string[] = []
    const coordinator = new BoardSyncCoordinator({
      listBoardIds: () => ["board-a", "board-b"],
      syncBoard: async (boardId, reason) => {
        calls.push(`${boardId}:${reason}`)
        return synced()
      },
      emit: () => undefined,
      setInterval: timer.setInterval,
      clearInterval: timer.clearInterval,
    })

    coordinator.start()
    await coordinator.waitForIdle()
    expect(timer.intervalMs).toBe(BOARD_SYNC_INTERVAL_MS)
    expect(calls).toEqual(["board-a:startup", "board-b:startup"])

    timer.tick()
    await coordinator.waitForIdle()
    expect(calls.slice(2)).toEqual(["board-a:periodic", "board-b:periodic"])

    await coordinator.stop()
    expect(timer.cleared).toBe(true)
  })

  it("wakes a board immediately after a local mutation", async () => {
    const timer = fakeInterval()
    const calls: string[] = []
    const coordinator = new BoardSyncCoordinator({
      listBoardIds: () => [],
      syncBoard: async (boardId, reason) => {
        calls.push(`${boardId}:${reason}`)
        return synced()
      },
      emit: () => undefined,
      setInterval: timer.setInterval,
      clearInterval: timer.clearInterval,
    })

    coordinator.start()
    await coordinator.waitForIdle()
    coordinator.wake("board-a", "local-mutation")
    await coordinator.waitForIdle()

    expect(calls).toEqual(["board-a:local-mutation"])
    await coordinator.stop()
  })

  it("rediscovers all remote boards immediately after app resume", async () => {
    const timer = fakeInterval()
    const boardIds: string[] = []
    const calls: string[] = []
    const coordinator = new BoardSyncCoordinator({
      listBoardIds: () => boardIds,
      syncBoard: async (boardId, reason) => {
        calls.push(`${boardId}:${reason}`)
        return synced()
      },
      emit: () => undefined,
      setInterval: timer.setInterval,
      clearInterval: timer.clearInterval,
    })

    coordinator.start()
    await coordinator.waitForIdle()
    boardIds.push("board-a")
    coordinator.wakeAll("app-resume")
    await coordinator.waitForIdle()

    expect(calls).toEqual(["board-a:app-resume"])
    await coordinator.stop()
  })

  it("waits while offline, then retries with bounded backoff", async () => {
    const timer = fakeInterval()
    let now = 0
    let online = false
    let attempts = 0
    const emitted: string[] = []
    const coordinator = new BoardSyncCoordinator({
      listBoardIds: () => ["board-a"],
      syncBoard: async () => {
        attempts += 1
        return attempts === 1
          ? { status: "offline", retryable: true, error: "network failed" }
          : synced()
      },
      emit: (event) => emitted.push(`${event.reason}:${event.syncStatus}`),
      now: () => now,
      random: () => 0.5,
      isOnline: () => online,
      setInterval: timer.setInterval,
      clearInterval: timer.clearInterval,
    })

    coordinator.start()
    await coordinator.waitForIdle()
    expect(attempts).toBe(0)
    expect(emitted).toContain("sync-failed:offline")

    online = true
    coordinator.wakeAll("network-online")
    await coordinator.waitForIdle()
    expect(attempts).toBe(1)

    now = BOARD_SYNC_INTERVAL_MS - 1
    timer.tick()
    await coordinator.waitForIdle()
    expect(attempts).toBe(1)

    now = BOARD_SYNC_INTERVAL_MS
    timer.tick()
    await coordinator.waitForIdle()
    expect(attempts).toBe(2)
    await coordinator.stop()
  })

  it("never overlaps one board and coalesces wakes into one rerun", async () => {
    const timer = fakeInterval()
    let active = 0
    let maxActive = 0
    let calls = 0
    let resolveFirst: ((value: CoordinatedBoardSyncResult) => void) | undefined
    const coordinator = new BoardSyncCoordinator({
      listBoardIds: () => ["board-a"],
      syncBoard: () => {
        calls += 1
        active += 1
        maxActive = Math.max(maxActive, active)
        if (calls === 1) {
          return new Promise((resolve) => {
            resolveFirst = (value) => {
              active -= 1
              resolve(value)
            }
          })
        }
        active -= 1
        return Promise.resolve(synced())
      },
      emit: () => undefined,
      setInterval: timer.setInterval,
      clearInterval: timer.clearInterval,
    })

    coordinator.start()
    await Promise.resolve()
    coordinator.wake("board-a")
    coordinator.wake("board-a")
    timer.tick()
    expect(calls).toBe(1)

    resolveFirst?.(synced())
    await coordinator.waitForIdle()
    expect(calls).toBe(2)
    expect(maxActive).toBe(1)
    await coordinator.stop()
  })

  it("does not let a periodic wake bypass failure backoff", async () => {
    const timer = fakeInterval()
    let calls = 0
    let resolveFailure: ((value: CoordinatedBoardSyncResult) => void) | undefined
    const coordinator = new BoardSyncCoordinator({
      listBoardIds: () => ["board-a"],
      syncBoard: () => {
        calls += 1
        return new Promise((resolve) => {
          resolveFailure = resolve
        })
      },
      emit: () => undefined,
      now: () => 0,
      random: () => 0.5,
      setInterval: timer.setInterval,
      clearInterval: timer.clearInterval,
    })

    coordinator.start()
    await Promise.resolve()
    timer.tick()
    resolveFailure?.({ status: "offline", retryable: true })
    await coordinator.waitForIdle()

    expect(calls).toBe(1)
    await coordinator.stop()
  })

  it("starts other boards without waiting for a slow board", async () => {
    const timer = fakeInterval()
    const calls: string[] = []
    let resolveSlow: ((value: CoordinatedBoardSyncResult) => void) | undefined
    const coordinator = new BoardSyncCoordinator({
      listBoardIds: () => ["slow", "fast"],
      syncBoard: (boardId) => {
        calls.push(boardId)
        if (boardId === "slow") {
          return new Promise((resolve) => {
            resolveSlow = resolve
          })
        }
        return Promise.resolve(synced())
      },
      emit: () => undefined,
      setInterval: timer.setInterval,
      clearInterval: timer.clearInterval,
    })

    coordinator.start()
    await Promise.resolve()
    expect(calls).toEqual(["slow", "fast"])

    resolveSlow?.(synced())
    await coordinator.waitForIdle()
    await coordinator.stop()
  })

  it("contains transient board discovery and event observer failures", async () => {
    const timer = fakeInterval()
    let discoveries = 0
    let syncs = 0
    const coordinator = new BoardSyncCoordinator({
      listBoardIds: () => {
        discoveries += 1
        if (discoveries === 1) throw new Error("database temporarily unavailable")
        return ["board-a"]
      },
      syncBoard: async () => {
        syncs += 1
        return synced()
      },
      emit: () => {
        throw new Error("window closed")
      },
      setInterval: timer.setInterval,
      clearInterval: timer.clearInterval,
    })

    coordinator.start()
    await coordinator.waitForIdle()
    timer.tick()
    await coordinator.waitForIdle()

    expect(discoveries).toBe(2)
    expect(syncs).toBe(1)
    await coordinator.stop()
  })
})

describe("BoardSyncCoordinator traffic controls", () => {
  it("honors Retry-After even for forced wakes", async () => {
    const timer = fakeInterval()
    let now = 0
    let calls = 0
    const coordinator = new BoardSyncCoordinator({
      listBoardIds: () => ["board-a"],
      syncBoard: async () => {
        calls += 1
        return calls === 1
          ? { status: "rateLimited", retryable: true, retryAfterMs: 60_000 }
          : { status: "synced", retryable: false, changed: false }
      },
      emit: () => undefined,
      now: () => now,
      random: () => 0.5,
      setInterval: timer.setInterval,
      clearInterval: timer.clearInterval,
    })
    coordinator.start()
    await coordinator.waitForIdle()
    expect(calls).toBe(1)

    coordinator.wake("board-a")
    await expect(coordinator.syncNow("board-a")).resolves.toMatchObject({
      status: "rateLimited",
    })
    await coordinator.waitForIdle()
    expect(calls).toBe(1)

    now = 60_001
    await coordinator.syncNow("board-a")
    expect(calls).toBe(2)
    await coordinator.stop()
  })

  it("stays silent for unchanged background polls", async () => {
    const timer = fakeInterval()
    const emitted: string[] = []
    const coordinator = new BoardSyncCoordinator({
      listBoardIds: () => ["board-a"],
      syncBoard: async () => ({ status: "synced", retryable: false, changed: false }),
      emit: (event) => emitted.push(`${event.reason}:${event.syncStatus}`),
      setInterval: timer.setInterval,
      clearInterval: timer.clearInterval,
    })
    coordinator.start()
    await coordinator.waitForIdle()
    expect(emitted).toEqual(["sync-started:syncing", "sync-finished:synced"])

    timer.tick()
    await coordinator.waitForIdle()
    timer.tick()
    await coordinator.waitForIdle()
    expect(emitted).toHaveLength(2)
    await coordinator.stop()
  })
})
