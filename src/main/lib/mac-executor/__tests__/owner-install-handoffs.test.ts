import { describe, expect, it, vi } from "vitest"
import { OwnerInstallHandoffs } from "../owner-install-handoffs"

describe("owner install result reconciliation", () => {
  it("keeps the originating command pending until the owner native action completes", async () => {
    const owner: any = { runOwnerHandoff: vi.fn(async () => ({ ok: true, installed: true, persistsAfterGrant: true })), finishOwnerPauseFromOwner: async () => {}, releaseOwnerHandoff: async () => {} }, handoffs = new OwnerInstallHandoffs(() => {})
    let finished = false
    const pending = handoffs.wait({ id: "native", grantId: "grant", application: "Sample", owner, signal: new AbortController().signal }); void pending.then(() => { finished = true })
    await Promise.resolve(); expect(finished).toBe(false); expect(handoffs.views()).toHaveLength(1)
    await handoffs.run("native"); expect(await pending).toMatchObject({ ok: true }); expect(handoffs.views()).toHaveLength(0)
  })
  it("retains an unknown native effect across command abort until owner observes Done", async () => {
    let release!: () => void
    const native = new Promise<void>(resolve => { release = resolve }), owner: any = { runOwnerHandoff: async () => { await native; return { ok: false, code: "UNCANCELLABLE" } }, finishOwnerPauseFromOwner: async () => {}, releaseOwnerHandoff: vi.fn(async () => {}) }, handoffs = new OwnerInstallHandoffs(() => {}), abort = new AbortController()
    const pending = handoffs.wait({ id: "native", grantId: "grant", application: "Sample", owner, signal: abort.signal }), running = handoffs.run("native")
    abort.abort(); expect(await pending).toMatchObject({ ok: false, code: "GRANT_REVOKED" }); release(); await running
    expect(handoffs.views()).toHaveLength(1); await handoffs.dismiss("native"); expect(owner.releaseOwnerHandoff).toHaveBeenCalledOnce(); expect(handoffs.views()).toHaveLength(0)
  })
})
