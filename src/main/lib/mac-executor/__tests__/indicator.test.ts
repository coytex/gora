/**
 * The lifecycle ticks once a second forever and pushes its state into the
 * menu-bar indicator. The native adapter rebuilds the tray menu and the Dock
 * menu on every update, so an unchanged state must not reach it.
 */
import { describe, expect, it, vi } from "vitest"
import type { ExecutorGrantView, ExecutorLocalState } from "../../../../shared/executor-protocol/local-api"
import { ExecutorIndicator } from "../indicator"

const idle: ExecutorLocalState = { enabled: false, connection: "stopped", grants: [], requests: [], handoffs: [] }
const grant = (grantId: string, remainingMs: number): ExecutorGrantView =>
  ({ grantId, taskId: "task", runId: "run", chatId: "chat", agentPath: ["agent"], scopes: ["ui.browser"], state: "active", remainingMs })

function indicator() {
  const update = vi.fn()
  const stop = vi.fn()
  return { update, stop, indicator: new ExecutorIndicator({ update, dispose() {} }, stop) }
}

describe("menu-bar indicator updates", () => {
  it("rebuilds the menus once for a state that does not change", () => {
    const h = indicator()
    for (let tick = 0; tick < 60; tick += 1) h.indicator.update(structuredClone(idle))
    expect(h.update).toHaveBeenCalledTimes(1)
  })

  it("rebuilds when what is shown changes, and only then", () => {
    const h = indicator()
    h.indicator.update(idle)
    h.indicator.update({ ...idle, enabled: true, connection: "connected", grants: [grant("grt-1", 10 * 60_000)] })
    expect(h.update).toHaveBeenCalledTimes(2)
    // Same minute on the label: nothing to redraw.
    h.indicator.update({ ...idle, enabled: true, connection: "connected", grants: [grant("grt-1", 10 * 60_000 - 1_000)] })
    expect(h.update).toHaveBeenCalledTimes(2)
    // The minute changed.
    h.indicator.update({ ...idle, enabled: true, connection: "connected", grants: [grant("grt-1", 9 * 60_000)] })
    expect(h.update).toHaveBeenCalledTimes(3)
    h.indicator.update(idle)
    expect(h.update).toHaveBeenCalledTimes(4)
  })

  it("rebuilds when the same labels would stop another grant", () => {
    const h = indicator()
    const state = (grantId: string): ExecutorLocalState => ({ ...idle, enabled: true, connection: "connected", grants: [grant(grantId, 10 * 60_000)] })
    h.indicator.update(state("grt-1"))
    h.indicator.update(state("grt-2"))
    expect(h.update).toHaveBeenCalledTimes(2)
    const entries = h.update.mock.calls[1]![1] as { label: string; click?(): void }[]
    entries.find(entry => entry.click && entry.label.includes("task"))!.click!()
    expect(h.stop).toHaveBeenCalledWith("grt-2")
  })
})
