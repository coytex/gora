import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  generateEd25519KeyPair, signRecord, type CommandEnvelope, type Grant, type Scope,
} from "../../../../shared/executor-protocol"
import { admit, type AdmissionContext, type AdmissionSession } from "../admission"
import { LocalExecutorAuditLog, type ExecutorAuditInput } from "../audit"
import type { ExecutorClock } from "../clock"
import { LocalDelegationVerifier } from "../delegation"
import { GrantStore, type GrantTombstone } from "../grant-store"
import { DefaultVaultGate, type VaultState } from "../vault-gate"

const token = (byte: number) => Buffer.alloc(16, byte).toString("base64url")
const id = (prefix: string, byte = 1) => `${prefix}-${token(byte)}`
const session: AdmissionSession = {
  sessionId: token(1), serverId: "srv-test", deviceId: "macexec-test", profileId: "profile-test",
  homeDirectory: "/Users/owner",
}
const serverKeys = generateEd25519KeyPair()
const macKeys = generateEd25519KeyPair()
const temporaryDirectories: string[] = []
afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

function fixture(options: { approve?: boolean; scopes?: Scope[]; durationMs?: number } = {}) {
  let wall = 1_000_000
  let mono = 10_000_000_000n
  const clock: ExecutorClock = { wallNow: () => wall, monotonicNow: () => mono }
  const records: ExecutorAuditInput[] = []
  const audit = { record: vi.fn(async (input: ExecutorAuditInput) => { records.push(input); return {} as never }) }
  const scopes = options.scopes ?? ["ui.browser"]
  const durationMs = options.durationMs ?? (scopes.some((scope) => ["terminal", "ui.app", "computer.full"].includes(scope)) ? 900_000 : 600_000)
  const grant: Grant = signRecord({
    version: 1 as const, kind: "grant" as const, grantId: id("grt"), requestId: id("req"),
    requestHash: Buffer.alloc(32, 1).toString("base64url"), serverId: session.serverId,
    deviceId: session.deviceId, profileId: session.profileId, ownerId: "owner-test",
    taskId: "task-test", runId: "run-test", chatId: "chat-test", lineageRoot: ["run-test", "agent-test"],
    scopes, approvalId: id("apr"), approvalKind: durationMs === 900_000 ? "in-app+native" as const : "in-app" as const,
    issuedAt: wall, deadlineAt: wall + durationMs, durationMs, endsWithTask: true,
    nonce: token(4),
    ...(scopes.includes("files.rw") ? { fileRoots: [{ path: "/Users/owner/work", mode: "rw" as const }] } : {}),
    ...(scopes.includes("ui.app") ? { uiTargets: [{ bundleId: "com.example.Editor" }] } : {}),
    ...(scopes.includes("install.typed") ? { install: { kind: "brew-cask" as const, identifier: "example", displayName: "Example", source: "homebrew/cask" } } : {}),
  }, macKeys.privateKey, session.deviceId)
  const grantStore = new GrantStore({ clock, autoStartTimers: false })
  if (options.approve !== false) grantStore.approve(grant, session.sessionId)
  const delegations = new LocalDelegationVerifier({ clock, serverId: session.serverId, serverSigningPublicKey: serverKeys.publicKey, audit })
  const permissions = { check: vi.fn(() => true) }
  const context: AdmissionContext = { session, clock, grantStore, delegations, vaultGate: new DefaultVaultGate(), permissions, audit }
  const command = (overrides: Partial<CommandEnvelope> = {}): CommandEnvelope => ({
    version: 1, kind: "cmd", commandId: id("cmd"), sessionId: context.session.sessionId,
    sequence: 1, issuedAt: wall, expiresAt: wall + 10_000, grantId: grant.grantId,
    agentPath: [...grant.lineageRoot], taskId: grant.taskId, runId: grant.runId,
    scope: "ui.browser", op: "browser.navigate", args: { url: "https://example.test" }, ...overrides,
  } as CommandEnvelope)
  return {
    context, grant, grantStore, records, permissions, command, delegations, audit,
    advance(wallMs: number, monoMs = wallMs) { wall += wallMs; mono += BigInt(monoMs) * 1_000_000n },
    delegate(overrides: Record<string, unknown> = {}) {
      const record = signRecord({
        kind: "delegation", delegationId: "delegation-one", grantId: grant.grantId,
        agentPath: [...grant.lineageRoot, "child"], scopes: ["ui.browser"],
        issuedAt: wall, deadlineAt: wall + 5_000, nonce: token(5), ...overrides,
      }, serverKeys.privateKey, session.serverId)
      expect(delegations.verify(record, grantStore.peek(grant.grantId)!)).toMatchObject({ ok: true })
      return record
    },
    lockedVault() {
      context.vaultGate = { state: () => ({ state: "locked", privateVolume: { mounted: false, pendingWrites: 0, openHandles: 0 } }) }
    },
  }
}

describe("Mac executor ordered admission", () => {
  it("T1 rejects before local approval and audits the denial", () => {
    const f = fixture({ approve: false })
    expect(admit(f.command(), f.context)).toEqual({ ok: false, code: "NO_GRANT" })
    expect(f.records).toMatchObject([{ event: "cmd.rejected", decision: "rejected", reasonCode: "NO_GRANT" }])
    expect(f.permissions.check).not.toHaveBeenCalled()
  })

  it("admits an approved command with the original local deadline and effective limits", () => {
    const f = fixture()
    expect(admit(f.command(), f.context)).toMatchObject({ ok: true, effectiveScope: { scopes: ["ui.browser"] }, deadline: {
      wallDeadlineMs: 1_600_000, monotonicDeadlineNs: 610_000_000_000n,
    } })
    expect(f.grantStore.get(f.grant.grantId)?.seenCommandCount).toBe(1)
    expect(f.records).toMatchObject([{ event: "cmd.admitted", decision: "admitted" }])
  })

  it.each([
    ["deviceId", "other-device", "WRONG_DEVICE"], ["serverId", "other-server", "WRONG_SERVER"],
    ["profileId", "other-profile", "WRONG_SERVER"],
  ])("T3 binds the authenticated %s to the grant", (field, value, code) => {
    const f = fixture()
    f.context.session = { ...session, [field]: value }
    expect(admit(f.command(), f.context)).toEqual({ ok: false, code })
  })

  it.each(["taskId", "runId"] as const)("T3 rejects a different %s", (field) => {
    const f = fixture()
    expect(admit(f.command({ [field]: "foreign" }), f.context)).toEqual({ ok: false, code: "WRONG_TASK" })
  })

  it("T4 rejects a duplicate command id before a stale session or invalid arguments", () => {
    const f = fixture()
    expect(admit(f.command(), f.context).ok).toBe(true)
    expect(admit(f.command({ sessionId: token(2), args: {} } as Partial<CommandEnvelope>), f.context)).toEqual({ ok: false, code: "REPLAY_REJECTED" })
  })

  it.each([1, 0])("T4 rejects lower/equal sequence %i without consuming another id", (sequence) => {
    const f = fixture()
    expect(admit(f.command({ sequence: 2 }), f.context).ok).toBe(true)
    expect(admit(f.command({ commandId: id("cmd", 2), sequence }), f.context)).toEqual({ ok: false, code: "REPLAY_REJECTED" })
    expect(f.grantStore.get(f.grant.grantId)?.seenCommandCount).toBe(1)
  })

  it("T4 rejects the old session after resume, retains ids, and accepts a fresh sequence space", () => {
    const f = fixture()
    expect(admit(f.command(), f.context).ok).toBe(true)
    f.grantStore.socketClosed(session.sessionId)
    expect(f.grantStore.resume(f.grant.grantId, token(2)).ok).toBe(true)
    f.context.session = { ...session, sessionId: token(2) }
    expect(admit(f.command({ commandId: id("cmd", 2), sessionId: session.sessionId }), f.context)).toEqual({ ok: false, code: "STALE_SESSION" })
    expect(admit(f.command(), f.context)).toEqual({ ok: false, code: "REPLAY_REJECTED" })
    expect(admit(f.command({ commandId: id("cmd", 2) }), f.context).ok).toBe(true)
  })

  it.each([
    [{ issuedAt: 1_005_001, expiresAt: 1_015_001 }, "COMMAND_NOT_YET_VALID"],
    [{ issuedAt: 999_000, expiresAt: 999_999 }, "COMMAND_EXPIRED"],
    [{ issuedAt: 1_000_000, expiresAt: 1_060_001 }, "COMMAND_EXPIRED"],
  ])("validates command TTL before looking up a missing grant (%j)", (times, code) => {
    const f = fixture({ approve: false })
    expect(admit(f.command(times), f.context)).toEqual({ ok: false, code })
  })

  it("accepts the exact command expiry boundary specified by now <= expiresAt", () => {
    const f = fixture()
    expect(admit(f.command({ issuedAt: 999_000, expiresAt: 1_000_000 }), f.context).ok).toBe(true)
  })

  it.each([[0, 2_000], [2_000, 0]])("T5 expires on either local clock (%i/%i), even with a future wire expiry", (wall, mono) => {
    const f = fixture({ durationMs: 2_000 })
    f.advance(wall, mono)
    expect(admit(f.command({ expiresAt: 1_060_000 }), f.context)).toEqual({ ok: false, code: "GRANT_EXPIRED" })
    expect(f.grantStore.get(f.grant.grantId)?.endReason).toBe("EXPIRED")
  })

  it("checks replay and scope before an unevaluated grant deadline", () => {
    const f = fixture({ durationMs: 2_000 })
    expect(admit(f.command(), f.context).ok).toBe(true)
    f.advance(2_000)
    expect(admit(f.command(), f.context)).toEqual({ ok: false, code: "REPLAY_REJECTED" })
    expect(admit(f.command({ commandId: id("cmd", 2), sequence: 2, scope: "terminal", op: "terminal.spawn", args: { argv: ["true"] } }), f.context)).toEqual({ ok: false, code: "SCOPE_DENIED" })
    expect(f.grantStore.peek(f.grant.grantId)?.state).toBe("active")
    expect(admit(f.command({ commandId: id("cmd", 2), sequence: 2 }), f.context)).toEqual({ ok: false, code: "GRANT_EXPIRED" })
  })

  it("T6 ends a grant on a backward wall clock jump", () => {
    const f = fixture()
    f.advance(-600_000, 0)
    expect(admit(f.command(), f.context)).toEqual({ ok: false, code: "CLOCK_INCONSISTENT" })
    expect(f.grantStore.get(f.grant.grantId)?.endReason).toBe("CLOCK_INCONSISTENT")
  })

  it.each([
    ["REVOKED", "GRANT_REVOKED"], ["COMPLETED", "GRANT_COMPLETED"], ["EXPIRED", "GRANT_EXPIRED"],
  ] as const)("T7 rejects after %s and invokes no permission probe", (reason, code) => {
    const f = fixture()
    f.grantStore.end(f.grant.grantId, reason)
    expect(admit(f.command(), f.context)).toEqual({ ok: false, code })
    expect(f.permissions.check).not.toHaveBeenCalled()
  })

  it("rejects suspended grants immediately", () => {
    const f = fixture()
    f.grantStore.socketClosed(session.sessionId)
    expect(admit(f.command(), f.context)).toEqual({ ok: false, code: "GRANT_SUSPENDED" })
  })

  it("checks suspended state before an unevaluated deadline", () => {
    const f = fixture({ durationMs: 2_000 })
    f.grantStore.socketClosed(session.sessionId)
    f.advance(2_000)
    expect(admit(f.command(), f.context)).toEqual({ ok: false, code: "GRANT_SUSPENDED" })
  })

  it("uses the current socket session while a grant still awaits resume", () => {
    const f = fixture()
    f.grantStore.socketClosed(session.sessionId)
    f.context.session = { ...session, sessionId: token(2) }
    expect(admit(f.command(), f.context)).toEqual({ ok: false, code: "GRANT_SUSPENDED" })
    expect(admit(f.command({ sessionId: session.sessionId }), f.context)).toEqual({ ok: false, code: "STALE_SESSION" })
  })

  it("checks the current session before the retired session's sequence, after duplicate ids", () => {
    const f = fixture()
    expect(admit(f.command({ sequence: 2 }), f.context).ok).toBe(true)
    f.grantStore.socketClosed(session.sessionId)
    f.context.session = { ...session, sessionId: token(2) }
    expect(admit(f.command({ commandId: id("cmd", 2), sessionId: session.sessionId }), f.context)).toEqual({ ok: false, code: "STALE_SESSION" })
    expect(admit(f.command({ sessionId: session.sessionId }), f.context)).toEqual({ ok: false, code: "REPLAY_REJECTED" })
  })

  it("T8 refuses authority after restart even with tombstone history", async () => {
    const f = fixture()
    f.grantStore.close()
    const history = [...f.grantStore.listTombstones()] as GrantTombstone[]
    f.context.grantStore = new GrantStore({ clock: f.context.clock, autoStartTimers: false, tombstones: { load: () => history, save: () => {} } })
    expect(f.context.grantStore.listTombstones()).toHaveLength(1)
    expect(admit(f.command(), f.context)).toEqual({ ok: false, code: "NO_GRANT" })
  })

  it("rejects foreign lineage before task/scope checks", () => {
    const f = fixture()
    expect(admit(f.command({ agentPath: ["foreign"], taskId: "foreign", scope: "terminal" }), f.context)).toEqual({ ok: false, code: "LINEAGE_DENIED" })
  })

  it("T11 admits the signed subagent subset with its earlier local deadline", () => {
    const f = fixture({ scopes: ["ui.browser", "files.rw"] })
    const delegation = f.delegate()
    const result = admit(f.command({ delegationId: delegation.delegationId, agentPath: delegation.agentPath }), f.context)
    expect(result).toMatchObject({ ok: true, effectiveScope: { scopes: ["ui.browser"] }, deadline: { wallDeadlineMs: 1_005_000, monotonicDeadlineNs: 15_000_000_000n } })
  })

  it("T11 restricts a delegated command to its exact lineage and narrowed scopes", () => {
    const f = fixture({ scopes: ["ui.browser", "files.rw"] })
    const delegation = f.delegate()
    expect(admit(f.command({ delegationId: delegation.delegationId }), f.context)).toEqual({ ok: false, code: "LINEAGE_DENIED" })
    expect(admit(f.command({ delegationId: delegation.delegationId, agentPath: delegation.agentPath, scope: "files.rw", op: "files.stat", args: { path: "/Users/owner/work/file" } }), f.context)).toEqual({ ok: false, code: "SCOPE_DENIED" })
  })

  it("T11 refuses an unknown delegation without consuming replay state", () => {
    const f = fixture()
    expect(admit(f.command({ delegationId: "unknown" }), f.context)).toEqual({ ok: false, code: "DELEGATION_INVALID" })
    expect(admit(f.command(), f.context).ok).toBe(true)
  })

  it("T11 checks the delegation's monotonic deadline with a frozen wall clock", () => {
    const f = fixture()
    const delegation = f.delegate()
    f.advance(0, 5_000)
    expect(admit(f.command({ delegationId: delegation.delegationId, agentPath: delegation.agentPath }), f.context)).toEqual({ ok: false, code: "DELEGATION_INVALID" })
  })

  it("T12 rejects server-signed grant JSON and unknown resume without minting authority", () => {
    const f = fixture({ approve: false })
    const forged = signRecord({ ...f.grant, kid: session.serverId }, serverKeys.privateKey, session.serverId)
    expect(admit(forged as unknown as CommandEnvelope, f.context)).toEqual({ ok: false, code: "SCOPE_DENIED" })
    expect(f.grantStore.resume(f.grant.grantId, token(2))).toEqual({ ok: false, code: "NO_GRANT" })
    expect(admit(f.command(), f.context)).toEqual({ ok: false, code: "NO_GRANT" })
  })

  it("T12 rejects command-supplied grant/deadline fields without changing local authority", () => {
    const f = fixture()
    const forged = { ...f.command(), deadlineAt: 9_999_999, grant: signRecord(f.grant, serverKeys.privateKey, session.serverId) }
    expect(admit(forged, f.context)).toEqual({ ok: false, code: "SCOPE_DENIED" })
    expect(f.grantStore.peek(f.grant.grantId)?.wallDeadlineMs).toBe(1_600_000)
    expect(admit(f.command(), f.context).ok).toBe(true)
  })

  it("T12 leaves an existing grant unchanged when a server requests longer access", () => {
    const f = fixture()
    const before = f.grantStore.peek(f.grant.grantId)!
    const request = signRecord({
      version: 1, kind: "access.request", requestId: id("req", 2),
      serverId: session.serverId, profileId: session.profileId, deviceId: session.deviceId,
      ownerId: f.grant.ownerId, taskId: f.grant.taskId, runId: f.grant.runId, chatId: f.grant.chatId,
      agent: { agentId: "agent-test", engine: "test", name: "Test" }, lineageRoot: f.grant.lineageRoot,
      scopes: ["terminal"], intent: "already approved", requestedDurationMs: 3_600_000,
      issuedAt: 1_000_000, expiresAt: 1_060_000, nonce: token(9),
    }, serverKeys.privateKey, session.serverId)
    expect(admit(request as unknown as CommandEnvelope, f.context)).toEqual({ ok: false, code: "SCOPE_DENIED" })
    expect(f.grantStore.peek(f.grant.grantId)).toEqual(before)
    expect(admit(f.command(), f.context).ok).toBe(true)
  })

  it.each(["terminal", "ui.app", "computer.full"] as const)("blocks %s while the default vault is unknown", (scope) => {
    const f = fixture({ scopes: [scope] })
    const command = scope === "ui.app" ? f.command({ scope, op: "ui.screenshot", args: { bundleId: "com.example.Editor" } }) : f.command({ scope, op: "terminal.spawn", args: { argv: ["true"] } })
    expect(admit(command, f.context)).toEqual({ ok: false, code: "VAULT_UNLOCKED" })
    expect(f.permissions.check).not.toHaveBeenCalled()
    f.lockedVault()
    expect(admit(command, f.context).ok).toBe(true)
  })

  it.each([
    { state: "unlocked", privateVolume: { mounted: false, pendingWrites: 0, openHandles: 0 } },
    { state: "locked", privateVolume: { mounted: true, pendingWrites: 0, openHandles: 0 } },
    { state: "locked", privateVolume: { mounted: false, pendingWrites: 1, openHandles: 0 } },
    { state: "locked", privateVolume: { mounted: false, pendingWrites: 0, openHandles: 1 } },
  ] as VaultState[])("blocks unsafe vault state %j", (state) => {
    const f = fixture({ scopes: ["terminal"] })
    f.context.vaultGate = { state: () => state }
    expect(admit(f.command({ scope: "terminal", op: "terminal.spawn", args: { argv: ["true"] } }), f.context)).toEqual({ ok: false, code: "VAULT_UNLOCKED" })
  })

  it("checks permissions last and leaves denied command ids reusable", () => {
    const f = fixture()
    f.permissions.check.mockReturnValue(false)
    expect(admit(f.command(), f.context)).toEqual({ ok: false, code: "PERMISSION_MISSING" })
    expect(f.grantStore.peek(f.grant.grantId)?.seenCommandCount).toBe(0)
    f.permissions.check.mockReturnValue(true)
    expect(admit(f.command(), f.context).ok).toBe(true)
  })

  it.each(["vault", "permissions"])("fails closed when the %s probe throws", (probe) => {
    const f = fixture({ scopes: ["terminal"] })
    f.lockedVault()
    if (probe === "vault") f.context.vaultGate = { state: () => { throw new Error("unavailable") } }
    else f.permissions.check.mockImplementation(() => { throw new Error("unavailable") })
    expect(admit(f.command({ scope: "terminal", op: "terminal.spawn", args: { argv: ["true"] } }), f.context)).toEqual({ ok: false, code: probe === "vault" ? "VAULT_UNLOCKED" : "PERMISSION_MISSING" })
  })

  it.each(["/Users/owner/work-other/file", "/Users/owner/work/Library/LaunchAgents/file", "/Users/owner/work/.ssh/id"])("rejects out-of-root/private path %s", (path) => {
    const f = fixture({ scopes: ["files.rw"] })
    expect(admit(f.command({ scope: "files.rw", op: "files.stat", args: { path } }), f.context)).toEqual({ ok: false, code: "PATH_OUTSIDE_ROOTS" })
  })

  it("checks both ends of a file move", () => {
    const f = fixture({ scopes: ["files.rw"] })
    expect(admit(f.command({ scope: "files.rw", op: "files.move", args: { from: "/Users/owner/work/file", to: "/Users/owner/elsewhere" } }), f.context)).toEqual({ ok: false, code: "PATH_OUTSIDE_ROOTS" })
  })

  it("preserves delegated read-only file roots", () => {
    const f = fixture({ scopes: ["files.rw"] })
    const delegation = f.delegate({ scopes: ["files.rw"], fileRoots: [{ path: "/Users/owner/work/sub", mode: "ro" }] })
    const base = { delegationId: delegation.delegationId, agentPath: delegation.agentPath, scope: "files.rw" as const }
    expect(admit(f.command({ ...base, op: "files.write", args: { path: "/Users/owner/work/sub/file", content: "", atomic: true } }), f.context)).toEqual({ ok: false, code: "PATH_OUTSIDE_ROOTS" })
    expect(admit(f.command({ ...base, op: "files.stat", args: { path: "/Users/owner/work/sub/file" } }), f.context).ok).toBe(true)
  })

  it("requires an explicitly allowed UI bundle", () => {
    const f = fixture({ scopes: ["ui.app"] })
    expect(admit(f.command({ scope: "ui.app", op: "ui.screenshot", args: { bundleId: "com.other.App" } }), f.context)).toEqual({ ok: false, code: "TARGET_NOT_ALLOWED" })
  })

  it("enforces computer.full file access under the local home directory", () => {
    const f = fixture({ scopes: ["computer.full"] })
    f.lockedVault()
    expect(admit(f.command({ scope: "computer.full", op: "files.stat", args: { path: "/Volumes/private/file" } }), f.context)).toEqual({ ok: false, code: "PATH_OUTSIDE_ROOTS" })
    expect(admit(f.command({ scope: "computer.full", op: "files.stat", args: { path: "/Users/owner/work/file" } }), f.context).ok).toBe(true)
  })

  it("keeps computer.full literal rather than manufacturing extra scope labels", () => {
    const f = fixture({ scopes: ["computer.full"] })
    expect(admit(f.command({ scope: "terminal", op: "terminal.spawn", args: { argv: ["true"] } }), f.context)).toEqual({ ok: false, code: "SCOPE_DENIED" })
  })

  it("admits typed installation with the exact locally approved identity", () => {
    const f = fixture({ scopes: ["install.typed"] })
    expect(admit(f.command({ scope: "install.typed", op: "install.run", args: {} }), f.context)).toMatchObject({ ok: true, effectiveScope: { install: f.grant.install } })
  })

  it("rechecks authority after an injected permission probe revokes the grant", () => {
    const f = fixture()
    f.permissions.check.mockImplementation(() => { f.grantStore.revoke(f.grant.grantId); return true })
    expect(admit(f.command(), f.context)).toEqual({ ok: false, code: "GRANT_REVOKED" })
    expect(f.records.at(-1)).toMatchObject({ event: "cmd.rejected", reasonCode: "GRANT_REVOKED" })
  })

  it("keeps checked arguments and implicit full-control roots immutable in probes", () => {
    const f = fixture({ scopes: ["computer.full"] })
    f.lockedVault()
    f.context.permissions = { check: (command, effective) => {
      expect(Object.isFrozen(command.args)).toBe(true)
      expect(Object.isFrozen(effective.fileRoots?.[0])).toBe(true)
      return true
    } }
    expect(admit(f.command({ scope: "computer.full", op: "files.stat", args: { path: "/Users/owner/work/file" } }), f.context).ok).toBe(true)
  })

  it("reports asynchronous audit failure without an unhandled rejection or invented protocol code", async () => {
    const f = fixture()
    const failed = vi.fn()
    f.context.onAuditError = failed
    f.context.audit = { record: async () => { throw new Error("audit unavailable") } }
    expect(admit(f.command(), f.context).ok).toBe(true)
    await Promise.resolve()
    expect(failed).toHaveBeenCalledOnce()
  })

  it("records every decision through the actual redacting audit module", async () => {
    const f = fixture({ scopes: ["terminal"] })
    f.lockedVault()
    const directory = await mkdtemp(join(tmpdir(), "gora-admission-"))
    temporaryDirectories.push(directory)
    const audit = new LocalExecutorAuditLog({ filePath: join(directory, "audit.jsonl"), now: f.context.clock.wallNow, monotonicNow: f.context.clock.monotonicNow })
    f.context.audit = audit
    const command = f.command({ scope: "terminal", op: "terminal.spawn", args: { argv: ["program", "secret-argv"] } })
    expect(admit(command, f.context).ok).toBe(true)
    expect(admit(command, f.context)).toEqual({ ok: false, code: "REPLAY_REJECTED" })
    const records = await audit.list()
    expect(records).toHaveLength(2)
    expect(records.map((record) => record.event)).toEqual(["cmd.rejected", "cmd.admitted"])
    expect(records[1].argumentDigest).toMatch(/^[a-f0-9]{64}$/)
    expect(JSON.stringify(records)).not.toContain("secret-argv")
  })
})

describe("Mac executor admission of ui.preview", () => {
  const preview = (overrides: Record<string, unknown> = {}) => ({
    scope: "ui.preview", op: "preview.exec", args: { action: "snapshot", chatId: "chat-test" }, ...overrides,
  }) as Partial<CommandEnvelope>

  it("admits a preview action under a ui.preview grant (not a broad scope: no vault lock is needed)", () => {
    const f = fixture({ scopes: ["ui.preview"] })
    expect(admit(f.command(preview()), f.context)).toMatchObject({ ok: true, effectiveScope: { scopes: ["ui.preview"] } })
  })

  it("does not let a browser or files grant drive the preview window", () => {
    for (const scopes of [["ui.browser"], ["files.rw"], ["terminal"]] as Scope[][]) {
      const f = fixture({ scopes })
      expect(admit(f.command(preview()), f.context), scopes.join()).toEqual({ ok: false, code: "SCOPE_DENIED" })
    }
  })

  it("does not let a ui.preview grant reach the browser, the files or a terminal", () => {
    const f = fixture({ scopes: ["ui.preview"] })
    expect(admit(f.command(), f.context)).toEqual({ ok: false, code: "SCOPE_DENIED" })
    expect(admit(f.command({ scope: "terminal", op: "terminal.spawn", args: { argv: ["/bin/ls"] } } as never), f.context)).toMatchObject({ ok: false })
  })

  it("rejects args that are not one preview action, and an eval of any kind", () => {
    const f = fixture({ scopes: ["ui.preview"] })
    expect(admit(f.command(preview({ args: { action: "eval", chatId: "chat-test", code: "document.cookie" } })), f.context).ok).toBe(false)
    expect(admit(f.command(preview({ args: { action: "click", chatId: "chat-test" } })), f.context).ok).toBe(false)
  })

  it("a delegated child keeps to the delegation's scopes", () => {
    const f = fixture({ scopes: ["ui.preview", "ui.browser"] })
    const delegation = f.delegate({ scopes: ["ui.browser"] })
    const result = admit(f.command(preview({ agentPath: [...f.grant.lineageRoot, "child"], delegationId: (delegation as { delegationId: string }).delegationId })), f.context)
    expect(result.ok).toBe(false)
  })
})
