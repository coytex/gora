import { describe, expect, it, vi } from "vitest"
import type { CommandEnvelope } from "../../../../shared/executor-protocol"
import { PreviewCapability } from "../capabilities/preview"
import type { PreviewDriver } from "../../preview-tools/desktop-driver"

const grant = (patch: Record<string, unknown> = {}) => ({
  grantId: "grt-1", taskId: "task", runId: "run", lineageRoot: ["run"], approvalKind: "in-app", endsWithTask: true, scopes: ["ui.preview"], chatId: "chat-1",
  serverId: "srv", deviceId: "mac", profileId: "p", ownerId: "o", ...patch,
})
const command = (args: Record<string, unknown> = { action: "snapshot", chatId: "chat-1" }, patch: Record<string, unknown> = {}) => ({
  version: 1, kind: "cmd", commandId: "cmd-1", sessionId: "s1", sequence: 1, issuedAt: 1, expiresAt: 2, grantId: "grt-1", agentPath: ["run", "agent"],
  taskId: "task", runId: "run", scope: "ui.preview", op: "preview.exec", args, ...patch,
}) as unknown as CommandEnvelope
const scope = { scopes: ["ui.preview"] } as never

function setup(options: { grant?: Record<string, unknown>; paused?: boolean; driver?: PreviewDriver } = {}) {
  const driver: PreviewDriver = options.driver ?? { exec: vi.fn(async () => ({ ok: true as const, data: { nodes: 3 } })) }
  const audit = { record: vi.fn(async (_input: unknown) => ({}) as never) }
  const g = grant(options.grant)
  const grants = { getStatus: () => ({ ok: true as const, grant: { grant: g, sessionId: "s1" } as never }) }
  const capability = new PreviewCapability({ grants, driver, isPaused: () => options.paused === true, audit: audit as never })
  return { capability, driver, audit }
}

describe("PreviewCapability (ui.preview)", () => {
  it("runs the typed action in the window and answers its data", async () => {
    const { capability, driver, audit } = setup()
    expect(await capability.execute(command(), scope)).toEqual({ ok: true, data: { nodes: 3 } })
    expect(driver.exec).toHaveBeenCalledWith({ action: "snapshot", chatId: "chat-1" }, undefined)
    // audited without the payload
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ event: "cmd.completed", commandClass: "preview.exec", outcome: "success" }))
    expect(audit.record.mock.calls[0]![0]).not.toHaveProperty("args")
  })

  it("a per-run grant is bound to its chat: another chat's preview is refused and the window is never touched", async () => {
    const { capability, driver } = setup()
    expect(await capability.execute(command({ action: "snapshot", chatId: "chat-2" }), scope)).toEqual({ ok: false, code: "SCOPE_DENIED" })
    expect(driver.exec).not.toHaveBeenCalled()
  })

  it("a standing grant belongs to the owner, not to one chat", async () => {
    const { capability, driver } = setup({ grant: { approvalKind: "standing", endsWithTask: false } })
    expect(await capability.execute(command({ action: "snapshot", chatId: "chat-2" }), scope)).toMatchObject({ ok: true })
    expect(driver.exec).toHaveBeenCalled()
  })

  it("keeps the run binding, the session and the scope of the grant", async () => {
    const { capability, driver } = setup()
    expect(await capability.execute(command(undefined, { runId: "other" }), scope)).toEqual({ ok: false, code: "WRONG_TASK" })
    expect(await capability.execute(command(undefined, { agentPath: ["intruder"] }), scope)).toEqual({ ok: false, code: "LINEAGE_DENIED" })
    expect(await capability.execute(command(undefined, { sessionId: "old" }), scope)).toEqual({ ok: false, code: "STALE_SESSION" })
    expect(await capability.execute(command(), { scopes: ["ui.browser"] } as never)).toEqual({ ok: false, code: "SCOPE_DENIED" })
    expect(await capability.execute(command(undefined, { scope: "ui.browser" }), { scopes: ["ui.browser"] } as never)).toEqual({ ok: false, code: "SCOPE_DENIED" })
    expect(driver.exec).not.toHaveBeenCalled()
  })

  it("refuses another operation or args that are not a preview action", async () => {
    const { capability, driver } = setup()
    expect(await capability.execute(command(undefined, { op: "browser.screenshot", args: {} }), scope)).toEqual({ ok: false, code: "SCOPE_DENIED" })
    expect(await capability.execute(command({ action: "eval", chatId: "chat-1", code: "1" }), scope)).toEqual({ ok: false, code: "SCOPE_DENIED" })
    expect(driver.exec).not.toHaveBeenCalled()
  })

  it("stops while the owner has taken over the Mac, and when the call is cancelled", async () => {
    const paused = setup({ paused: true })
    expect(await paused.capability.execute(command(), scope)).toEqual({ ok: false, code: "OWNER_HANDOFF" })
    expect(paused.driver.exec).not.toHaveBeenCalled()
    const cancelled = setup()
    const controller = new AbortController()
    controller.abort()
    expect(await cancelled.capability.execute(command(), scope, { signal: controller.signal, emit: () => {} })).toEqual({ ok: false, code: "ABORTED" })
  })

  it("passes the driver's failure code and message through, and turns a throw into PREVIEW_FAILED", async () => {
    const failing = setup({ driver: { exec: async () => ({ ok: false, code: "PREVIEW_NOT_OPEN", message: "no tab" }) } })
    expect(await failing.capability.execute(command(), scope)).toEqual({ ok: false, code: "PREVIEW_NOT_OPEN", message: "no tab" })
    expect(failing.audit.record).toHaveBeenCalledWith(expect.objectContaining({ event: "cmd.failed" }))
    const throwing = setup({ driver: { exec: async () => { throw new Error("boom") } } })
    expect(await throwing.capability.execute(command(), scope)).toEqual({ ok: false, code: "PREVIEW_FAILED" })
  })

  it("discards what the driver found if access ended while it worked", async () => {
    let live = true
    const driver: PreviewDriver = { exec: async () => { live = false; return { ok: true as const, data: { secret: "page" } } } }
    const g = grant()
    const grants = { getStatus: () => (live ? { ok: true as const, grant: { grant: g, sessionId: "s1" } as never } : { ok: false as const, code: "GRANT_REVOKED" as never }) }
    const capability = new PreviewCapability({ grants, driver })
    expect(await capability.execute(command(), scope)).toEqual({ ok: false, code: "GRANT_REVOKED" })
  })
})
