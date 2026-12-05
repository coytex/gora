import { describe, expect, it, vi } from "vitest"
import type { CommandEnvelope } from "../../../../shared/executor-protocol"
import { IosCapability } from "../capabilities/ios"

const UDID = "A1B2C3D4-0000-4000-8000-000000000001"
const grant = (patch: Record<string, unknown> = {}) => ({ grantId: "grt-1", taskId: "task", runId: "run", lineageRoot: ["run"], approvalKind: "in-app", endsWithTask: true, scopes: ["ios.simulator"], chatId: "chat-1", serverId: "srv", deviceId: "mac", profileId: "p", ownerId: "o", ...patch })
const command = (args: Record<string, unknown> = { action: "status" }, patch: Record<string, unknown> = {}) => ({
  version: 1, kind: "cmd", commandId: "cmd-1", sessionId: "s1", sequence: 1, issuedAt: 1, expiresAt: 2, grantId: "grt-1", agentPath: ["run", "agent"],
  taskId: "task", runId: "run", scope: "ios.simulator", op: "ios.exec", args, ...patch,
}) as unknown as CommandEnvelope
const scope = { scopes: ["ios.simulator"] } as never

function setup(options: { grant?: Record<string, unknown>; paused?: boolean; outcome?: unknown } = {}) {
  const service = { exec: vi.fn(async () => (options.outcome ?? { ok: true as const, data: { devices: [] } }) as never) }
  const audit = { record: vi.fn(async (_input: unknown) => ({}) as never) }
  const g = grant(options.grant)
  const grants = { getStatus: () => ({ ok: true as const, grant: { grant: g, sessionId: "s1" } as never }) }
  return { capability: new IosCapability({ grants, service, isPaused: () => options.paused === true, audit: audit as never }), service, audit }
}

describe("IosCapability (ios.simulator)", () => {
  it("runs the typed action on the Simulator and answers its data, audited without the payload", async () => {
    const { capability, service, audit } = setup()
    expect(await capability.execute(command(), scope)).toEqual({ ok: true, data: { devices: [] } })
    // the grant id scopes the uploaded builds on the Mac
    expect(service.exec).toHaveBeenCalledWith({ action: "status" }, undefined, "grt-1")
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ event: "cmd.completed", commandClass: "ios.exec", outcome: "success" }))
    expect(audit.record.mock.calls[0]![0]).not.toHaveProperty("args")
  })
  it("passes the Mac's failure code and message on", async () => {
    const { capability } = setup({ outcome: { ok: false, code: "NO_XCODE", message: "nope" } })
    expect(await capability.execute(command(), scope)).toEqual({ ok: false, code: "NO_XCODE", message: "nope" })
  })
  it("keeps the run binding, the session and the scope of the grant", async () => {
    const { capability, service } = setup()
    expect(await capability.execute(command(undefined, { runId: "other" }), scope)).toEqual({ ok: false, code: "WRONG_TASK" })
    expect(await capability.execute(command(undefined, { agentPath: ["intruder"] }), scope)).toEqual({ ok: false, code: "LINEAGE_DENIED" })
    expect(await capability.execute(command(undefined, { sessionId: "old" }), scope)).toEqual({ ok: false, code: "STALE_SESSION" })
    expect(await capability.execute(command(), { scopes: ["ui.preview"] } as never)).toEqual({ ok: false, code: "SCOPE_DENIED" })
    expect(service.exec).not.toHaveBeenCalled()
  })
  it("a grant of another scope never reaches the Simulator", async () => {
    const { capability, service } = setup({ grant: { scopes: ["ui.preview"] } })
    expect((await capability.execute(command(), scope)).ok).toBe(false)
    expect(service.exec).not.toHaveBeenCalled()
  })
  it("refuses another operation or args that are not an iOS action", async () => {
    const { capability, service } = setup()
    expect(await capability.execute(command(undefined, { op: "preview.exec", args: {} }), scope)).toEqual({ ok: false, code: "SCOPE_DENIED" })
    expect(await capability.execute(command({ action: "shell", cmd: "ls" }), scope)).toEqual({ ok: false, code: "SCOPE_DENIED" })
    expect(service.exec).not.toHaveBeenCalled()
  })
  it("stops while the owner has taken over the Mac, and when the call is cancelled", async () => {
    const paused = setup({ paused: true })
    expect(await paused.capability.execute(command(), scope)).toEqual({ ok: false, code: "OWNER_HANDOFF" })
    const cancelled = setup()
    const controller = new AbortController()
    controller.abort()
    expect(await cancelled.capability.execute(command(), scope, { signal: controller.signal } as never)).toEqual({ ok: false, code: "ABORTED" })
    expect(cancelled.service.exec).not.toHaveBeenCalled()
  })
})
