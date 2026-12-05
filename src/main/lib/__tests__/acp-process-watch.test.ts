import { EventEmitter } from "node:events"
import { describe, expect, it, vi } from "vitest"
import { watchAcpAgentProcess } from "../acp-process-watch"

function fakeChild() {
  const child = new EventEmitter() as EventEmitter & { exitCode: number | null; signalCode: NodeJS.Signals | null }
  child.exitCode = null
  child.signalCode = null
  return child
}

describe("watchAcpAgentProcess", () => {
  it("waits for the lazily spawned process and reports its exit once", async () => {
    vi.useFakeTimers()
    try {
      const provider: { model?: { agentProcess?: unknown } } = {}
      const onExit = vi.fn()
      watchAcpAgentProcess(provider, onExit, 10)
      const child = fakeChild()
      provider.model = { agentProcess: child }
      await vi.advanceTimersByTimeAsync(20)
      child.emit("exit", null, "SIGTERM")
      child.emit("exit", null, "SIGTERM")
      expect(onExit).toHaveBeenCalledTimes(1)
      expect(onExit).toHaveBeenCalledWith({ code: null, signal: "SIGTERM" })
    } finally {
      vi.useRealTimers()
    }
  })

  it("reports an already-exited process and stays silent after dispose", () => {
    const dead = fakeChild()
    dead.exitCode = 137
    const onDead = vi.fn()
    watchAcpAgentProcess({ model: { agentProcess: dead } }, onDead)
    expect(onDead).toHaveBeenCalledWith({ code: 137, signal: null })

    const live = fakeChild()
    const onLive = vi.fn()
    const dispose = watchAcpAgentProcess({ model: { agentProcess: live } }, onLive)
    dispose()
    live.emit("exit", 0, null)
    expect(onLive).not.toHaveBeenCalled()
  })
})
