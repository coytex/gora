import { describe, expect, it } from "vitest"
import { BoardSyncCoordinator } from "./remote-sync-coordinator"

describe("BoardSyncCoordinator while the boards module is off", () => {
  it("does not poll or wake while disabled, and resumes when enabled again", async () => {
    let enabled = false
    const calls: string[] = []
    let tick: (() => void) | undefined
    const coordinator = new BoardSyncCoordinator({
      listBoardIds: () => ["b1"],
      syncBoard: async (id, reason) => { calls.push(`${id}:${reason}`); return { status: "synced", retryable: false } },
      emit: () => undefined,
      isEnabled: () => enabled,
      setInterval: ((fn: () => void) => { tick = fn; return { unref() {} } }) as unknown as typeof setInterval,
      clearInterval: (() => undefined) as unknown as typeof clearInterval,
    })
    coordinator.start()
    await coordinator.waitForIdle()
    tick?.(); coordinator.wake("b1"); coordinator.wakeAll()
    expect(await coordinator.syncNow("b1")).toMatchObject({ status: "disabled" })
    await coordinator.waitForIdle()
    expect(calls).toEqual([])
    enabled = true
    tick?.()
    await coordinator.waitForIdle()
    expect(calls).toEqual(["b1:periodic"])
    await coordinator.stop()
  })
})
