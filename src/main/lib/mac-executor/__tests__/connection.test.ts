import { EventEmitter } from "node:events"
import { generateKeyPairSync, randomBytes } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  canonicalHash, exportEd25519PublicKey, generateEd25519KeyPair,
  signRecord, type AccessRequest, type CommandEnvelope, type Grant,
} from "../../../../shared/executor-protocol"
import { ExecutorMessageReader, encodeExecutorMessage } from "../../../../shared/executor-protocol/wire"
import { iosModeFields } from "../../../../shared/executor-protocol"
import { createTestSecretStore } from "../../../runtime/testing"
import { MacExecutorConnection, type ExecutorSocket, type MacExecutorConnectionOptions } from "../connection"
import { LocalDelegationVerifier } from "../delegation"
import { deriveExecutorId } from "../identity"
import { GrantStore } from "../grant-store"
import { PairingStore, pairingFingerprint } from "../pairing-store"
import { DefaultVaultGate } from "../vault-gate"

const token = (byte: number) => Buffer.alloc(16, byte).toString("base64url")
const roots: string[] = []
const connections: MacExecutorConnection[] = []
afterEach(async () => {
  for (const connection of connections.splice(0)) connection.stop()
  vi.useRealTimers()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

class FakeSocket extends EventEmitter implements ExecutorSocket {
  readyState = 0
  sent: unknown[] = []
  outgoing?: (frame: any) => void
  send(data: string) {
    const frame = JSON.parse(data)
    this.sent.push(frame)
    this.outgoing?.(frame)
  }
  open() { this.readyState = 1; this.emit("open") }
  receive(data: unknown) { this.emit("message", Buffer.from(JSON.stringify(data)), false) }
  close(code = 1000) { if (this.readyState === 3) return; this.readyState = 3; this.emit("close", code) }
  terminate() { this.close(1006) }
}

async function fixture(durationMs = 600_000, extra: Partial<MacExecutorConnectionOptions> = {}) {
  const root = await mkdtemp(join(tmpdir(), "gora-executor-connection-"))
  roots.push(root)
  let now = 1_800_000_000_000
  const clock = { wallNow: () => now, monotonicNow: () => BigInt(now) * 1_000_000n }
  const keys = generateEd25519KeyPair()
  const publicKey = exportEd25519PublicKey(keys.publicKey)
  const serverId = deriveExecutorId(publicKey, "srv-")
  const pairings = new PairingStore({ filePath: join(root, "pairing.bin"), secrets: createTestSecretStore({ protected: true }), now: clock.wallNow })
  const identity = await pairings.loadOrCreateIdentity()
  const pending = await pairings.beginPairing({
    pairingId: "pair-one", profileId: "profile-one", serverId,
    serverSigningPublicKey: publicKey,
    serverAgreementPublicKey: generateKeyPairSync("x25519").publicKey.export({ format: "jwk" }).x!,
    fingerprint: pairingFingerprint(publicKey, identity.signingPublicKey, "profile-one"),
  })
  await pairings.confirmPairing(pending.token) // fake trusted owner confirmation
  const audit = { record: vi.fn(async () => ({} as never)) }
  const grants = new GrantStore({ clock, autoStartTimers: false })
  const delegations = new LocalDelegationVerifier({ clock, serverId, serverSigningPublicKey: publicKey, audit })
  const sockets: FakeSocket[] = []
  const plaintext: any[] = []
  const sessionIds: string[] = []
  const handler = vi.fn(async () => ({ ok: true as const, data: { content: "aGVsbG8" } }))
  let grantNumber = 1
  const broker = vi.fn(async (request: AccessRequest, context: { sessionId: string }) => {
    const n = grantNumber++
    const grant: Grant = signRecord({
      version: 1, kind: "grant", grantId: `grt-${token(n)}`, requestId: request.requestId,
      requestHash: canonicalHash(request), serverId, profileId: request.profileId,
      deviceId: identity.deviceId, ownerId: request.ownerId, taskId: request.taskId,
      runId: request.runId, chatId: request.chatId, lineageRoot: request.lineageRoot,
      scopes: request.scopes, fileRoots: request.fileRoots,
      approvalId: `apr-${token(n)}`, approvalKind: "in-app", issuedAt: now,
      deadlineAt: now + durationMs, durationMs, endsWithTask: true, nonce: token(n),
    }, identity.signingPrivateKey, identity.deviceId)
    grants.approve(grant, context.sessionId)
    return { decision: "approved" as const, grant }
  })
  const outcomes: any[] = []
  const connection = new MacExecutorConnection({
    baseUrl: "http://127.0.0.1:43210", deviceToken: "secret-api-token", ownerId: "owner-one",
    pairings, grants, clock, homeDirectory: "/Users/owner", delegations, audit,
    permissions: { check: () => true }, vaultGate: new DefaultVaultGate(),
    approvalBroker: broker, capabilities: { files: { execute: handler } }, random: () => 0.5,
    socketFactory: url => { const socket = new FakeSocket(); sockets.push(socket); expect(url).toBe("ws://127.0.0.1:43210/executor-ws"); return socket },
    onCommandOutcome: result => { outcomes.push(result) },
    ...extra,
  })
  connections.push(connection)
  async function connect(ready: Record<string, unknown> = {}) {
    if (!sockets.length) await connection.start()
    const socket = sockets.at(-1)!
    const reader = new ExecutorMessageReader(clock.wallNow)
    socket.outgoing = frame => {
      if (frame.kind === "executor.auth") return
      const message = reader.open(frame)
      if (message !== undefined) plaintext.push(message)
    }
    socket.open()
    expect(socket.sent[0]).toMatchObject({ kind: "executor.auth", token: "secret-api-token", pairingId: "pair-one", deviceId: identity.deviceId })
    const sessionId = randomBytes(16).toString("base64url")
    sessionIds.push(sessionId)
    socket.receive({ kind: "session.ready", sessionId, serverId, profileId: "profile-one", ...ready })
    await connection.whenIdle()
    return socket
  }
  const request = (overrides: Record<string, unknown> = {}): AccessRequest => signRecord({
    version: 1, kind: "access.request", requestId: `req-${token(5)}`, serverId, profileId: "profile-one",
    deviceId: identity.deviceId, ownerId: "owner-one", taskId: "task-one", runId: "run-one", chatId: "chat-one",
    agent: { agentId: "agent-one", engine: "test", name: "Test" }, lineageRoot: ["run-one", "agent-one"],
    scopes: ["files.rw"], fileRoots: [{ path: "/Users/owner/work", mode: "ro" }], intent: "Read a file",
    issuedAt: now, expiresAt: now + 600_000, nonce: token(5), ...overrides,
  }, keys.privateKey, serverId) as AccessRequest
  async function send(message: unknown) {
    for (const frame of encodeExecutorMessage(message)) sockets.at(-1)!.receive(frame)
    await connection.whenIdle()
    await Promise.resolve()
    await Promise.resolve()
  }
  function command(grant: Grant, n = 1): CommandEnvelope { return {
    version: 1, kind: "cmd", commandId: `cmd-${token(n)}`, grantId: grant.grantId, sessionId: connection.sessionId!,
    sequence: n, issuedAt: now, expiresAt: now + 60_000, taskId: grant.taskId, runId: grant.runId,
    agentPath: grant.lineageRoot, scope: "files.rw", op: "files.read", args: { path: "/Users/owner/work/a", offset: 0, length: 5 },
  } }
  return { connection, connect, sockets, plaintext, grants, broker, handler, request, send, command, outcomes, sessionIds,
    serverMintedGrant(grant: Grant) { const { signature: _signature, ...body } = grant; return signRecord({ ...body, grantId: `grt-${token(99)}` }, keys.privateKey, serverId) },
    advance(ms: number) { now += ms } }
}

describe("Mac executor outbound connection", () => {
  it("authenticates in the first frame, binds the session to the pairing and dispatches only locally approved commands", async () => {
    const f = await fixture()
    await f.connect()
    expect(f.connection.state).toBe("connected")
    expect(f.connection.sessionId).toBe(f.sessionIds[0])
    await f.send(f.request())
    expect(f.broker).toHaveBeenCalledTimes(1)
    const decision = f.plaintext.find(message => message.kind === "access.decision")
    expect(decision).toMatchObject({ decision: "approved" })
    await f.send(f.command(decision.grant))
    expect(f.handler).toHaveBeenCalledTimes(1)
    expect(f.plaintext.at(-1)).toMatchObject({ kind: "cmd.result", outcome: "success", data: { content: "aGVsbG8" } })
    const forged = f.serverMintedGrant(decision.grant)
    await f.send(forged)
    await f.send({ ...f.command(decision.grant, 2), grantId: forged.grantId })
    expect(f.plaintext.at(-1)).toMatchObject({ kind: "cmd.result", outcome: "rejected", code: "NO_GRANT" })
  })

  it("service.* operations reach the terminal capability (the same process-group runtime), and only with the terminal scope", async () => {
    const terminal = vi.fn(async (cmd: CommandEnvelope) => ({ ok: true as const, data: { op: cmd.op, serviceId: "svc-abcdefghijkl" } }))
    const f = await fixture(600_000, { capabilities: { files: { execute: vi.fn(async () => ({ ok: true as const })) }, terminal: { execute: terminal } }, vaultGate: { state: () => ({ state: "locked" as const, privateVolume: { mounted: false, pendingWrites: 0, openHandles: 0 } }) } })
    await f.connect()
    // A broad grant needs the owner's native approval, which the fixture's broker does not give: approve one locally, as that broker would.
    await f.send(f.request())
    const approved = f.plaintext.find(message => message.kind === "access.decision").grant as Grant
    const { fileRoots: _roots, ...rest } = approved
    const terminalGrant = { ...rest, grantId: `grt-${token(70)}`, requestId: `req-${token(70)}`, approvalId: `apr-${token(70)}`, scopes: ["terminal"], approvalKind: "in-app+native", durationMs: 3_600_000, deadlineAt: approved.issuedAt + 3_600_000 } as Grant
    f.grants.approve(terminalGrant, f.connection.sessionId!)
    const decision = { grant: terminalGrant }
    const start = { ...f.command(decision.grant), scope: "terminal", op: "service.start", args: { name: "dev", argv: ["/bin/zsh", "-lc", "npm run dev"], port: 5173 } }
    await f.send(start)
    expect(terminal).toHaveBeenCalledTimes(1)
    expect(terminal.mock.calls[0]![0]).toMatchObject({ op: "service.start", args: { name: "dev", port: 5173 } })
    expect(f.plaintext.at(-1)).toMatchObject({ kind: "cmd.result", outcome: "success", data: { serviceId: "svc-abcdefghijkl" } })
    // A bad name never reaches the capability.
    await f.send({ ...f.command(decision.grant, 2), scope: "terminal", op: "service.start", args: { name: "", argv: ["/bin/zsh"] } })
    expect(terminal).toHaveBeenCalledTimes(1)
    expect(f.plaintext.at(-1)).toMatchObject({ kind: "cmd.result", outcome: "rejected", code: "SCOPE_DENIED" })
    // A service operation under the files scope is refused (it belongs to terminal).
    await f.send({ ...f.command(decision.grant, 3), scope: "files.rw", op: "service.list", args: {} })
    expect(terminal).toHaveBeenCalledTimes(1)
    expect(f.plaintext.at(-1)).toMatchObject({ kind: "cmd.result", outcome: "rejected" })
  })

  it.each([
    ["server", { serverId: "srv-other" }],
    ["profile", { profileId: "profile-other" }],
    ["session id", { sessionId: "short" }],
  ])("drops a session announced with the wrong %s and reconnects", async (_label, ready) => {
    const f = await fixture()
    vi.useFakeTimers()
    await f.connect(ready)
    expect(f.connection.state).toBe("reconnecting")
    expect(f.connection.sessionId).toBeUndefined()
    expect(f.sockets[0].readyState).toBe(3)
  })

  it("does not show replayed, wrongly bound or unsigned requests to the approval broker", async () => {
    const f = await fixture()
    await f.connect()
    await f.send(f.request({ ownerId: "other-owner" }))
    await f.send({ ...f.request(), signature: Buffer.alloc(64).toString("base64url") })
    expect(f.broker).not.toHaveBeenCalled()
    await f.send(f.request())
    await f.send(f.request())
    expect(f.broker).toHaveBeenCalledTimes(1)
    expect(f.plaintext.at(-1)).toMatchObject({ kind: "access.decision", decision: "denied", reasonCode: "REPLAY_REJECTED" })
  })

  it.each(["expiry", "local-revoke"])("rejects after %s without calling a capability", async reason => {
    const f = await fixture(reason === "expiry" ? 1_000 : 600_000)
    await f.connect()
    await f.send(f.request())
    const grant = f.plaintext.find(message => message.kind === "access.decision").grant as Grant
    if (reason === "expiry") f.advance(grant.durationMs)
    else f.grants.revoke(grant.grantId)
    await f.send(f.command(grant))
    expect(f.handler).not.toHaveBeenCalled()
    expect(f.plaintext.at(-1)).toMatchObject({ kind: "cmd.result", outcome: "rejected", code: reason === "expiry" ? "GRANT_EXPIRED" : "GRANT_REVOKED" })
  })

  it("revokes a delayed local approval that completes after the socket was lost", async () => {
    const f = await fixture()
    await f.connect()
    const approve = f.broker.getMockImplementation()!
    let finish!: () => void
    f.broker.mockImplementationOnce(async (request, context) => {
      await new Promise<void>(resolve => { finish = resolve })
      return approve(request, context)
    })
    await f.send(f.request())
    f.sockets[0].terminate()
    finish()
    // The fake broker deliberately ignores AbortSignal to exercise the race.
    for (let i = 0; i < 12; i++) await Promise.resolve()
    expect(f.grants.get(`grt-${token(1)}`)?.state).toBe("ended")
    expect(f.grants.get(`grt-${token(1)}`)?.endReason).toBe("REVOKED")
    expect(f.plaintext.some(message => message.kind === "access.decision")).toBe(false)
  })

  it("rejects and revokes a local approval completed after request expiry even before its timeout callback runs", async () => {
    const f = await fixture()
    await f.connect()
    const approve = f.broker.getMockImplementation()!
    let finish!: () => void
    f.broker.mockImplementationOnce(async (request, context) => {
      await new Promise<void>(resolve => { finish = resolve })
      return approve(request, context)
    })
    await f.send(f.request({ expiresAt: 1_800_000_001_000 }))
    f.advance(1_000)
    finish()
    for (let i = 0; i < 12; i++) await Promise.resolve()
    expect(f.grants.get(`grt-${token(1)}`)?.endReason).toBe("REVOKED")
    expect(f.plaintext.at(-1)).toMatchObject({ kind: "access.decision", decision: "denied", reasonCode: "DENIED_TIMEOUT" })
  })

  it("drops in-flight work on loss and requires explicit resume on a fresh session without replay", async () => {
    const f = await fixture()
    await f.connect()
    await f.send(f.request())
    const grant = f.plaintext.find(message => message.kind === "access.decision").grant as Grant
    let complete!: (value: { ok: true; data: { content: string } }) => void
    f.handler.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
    await f.send(f.command(grant))
    vi.useFakeTimers()
    f.sockets[0].terminate()
    expect(f.grants.get(grant.grantId)?.state).toBe("suspended")
    expect(f.outcomes.at(-1)).toMatchObject({ outcome: "UNKNOWN_OUTCOME" })
    await vi.advanceTimersByTimeAsync(1_000)
    await f.connect()
    expect(f.grants.get(grant.grantId)?.state).toBe("suspended")
    await f.send({ kind: "grant.resume", grantId: grant.grantId })
    expect(f.plaintext.at(-1)).toMatchObject({ kind: "grant.state", state: "active" })
    complete({ ok: true, data: { content: "late" } })
    await Promise.resolve()
    expect(f.handler).toHaveBeenCalledTimes(1)
    expect(f.plaintext.some(message => message.kind === "cmd.result" && message.data?.content === "late")).toBe(false)
    await f.send(f.command(grant, 2))
    expect(f.handler).toHaveBeenCalledTimes(2)
  })

  it("sends heartbeats at 5 seconds and reconnects after 20 seconds without authenticated traffic", async () => {
    const f = await fixture()
    vi.useFakeTimers()
    await f.connect()
    f.advance(5_000)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(f.plaintext.filter(message => message.kind === "hb")).toHaveLength(1)
    f.advance(15_000)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(f.connection.state).toBe("reconnecting")
    expect(f.sockets[0].readyState).toBe(3)
  })

  it("does not let a delayed authenticated frame erase the grace expiry before timers run", async () => {
    const f = await fixture()
    await f.connect()
    await f.send(f.request())
    const grant = f.plaintext.find(message => message.kind === "access.decision").grant as Grant
    f.advance(20_000)
    await f.send({ kind: "hb", sentAt: 1_800_000_020_000 })
    expect(f.connection.state).toBe("reconnecting")
    expect(f.grants.get(grant.grantId)?.state).toBe("suspended")
    expect(f.sockets[0].readyState).toBe(3)
  })

  it("ends a suspended grant after five cumulative minutes even after a fresh handshake", async () => {
    const f = await fixture()
    vi.useFakeTimers()
    await f.connect()
    await f.send(f.request())
    const grant = f.plaintext.find(message => message.kind === "access.decision").grant as Grant
    f.sockets[0].terminate()
    await vi.advanceTimersByTimeAsync(1_000)
    f.advance(300_000)
    await f.connect()
    await f.send({ kind: "grant.resume", grantId: grant.grantId })
    expect(f.plaintext.at(-1)).toMatchObject({ kind: "grant.state", state: "ended", code: "NO_GRANT", endReason: "DISCONNECTED" })
  })

  it("uses the specified exponential reconnect delays, then a five minute cooldown", async () => {
    const f = await fixture()
    vi.useFakeTimers()
    await f.connect()
    const delays = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 60_000, 60_000, 60_000, 60_000, 60_000, 60_000, 300_000]
    for (const delay of delays) {
      const count = f.sockets.length
      f.sockets.at(-1)!.terminate()
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(f.sockets).toHaveLength(count)
      await vi.advanceTimersByTimeAsync(1)
      expect(f.sockets).toHaveLength(count + 1)
    }
    f.connection.stop()
    const count = f.sockets.length
    await vi.advanceTimersByTimeAsync(600_000)
    expect(f.sockets).toHaveLength(count)
  })

  it.each(["https://example.com", "http://127.0.0.1:80?token=secret", "http://user:pass@127.0.0.1:80"])("refuses an unsafe executor base URL: %s", async baseUrl => {
    const f = await fixture()
    expect(() => new MacExecutorConnection({ ...(f.connection as any).options, baseUrl })).toThrow()
  })

  it("sends iosProtocol only after the server announced ios-mode, and again forgets it with the session", async () => {
    let caps: readonly string[] = []
    const onServerCapabilities = vi.fn((value: readonly string[]) => { caps = value })
    const mode = () => ({ mode: "on-request" as const, scopes: [], deadlineAt: null, vaultPaused: false, homeDirectory: "/Users/owner", ...iosModeFields("darwin", caps) })
    const f = await fixture(600_000, { onServerCapabilities, mode })
    await f.connect()
    await f.send({ kind: "executor.hello", features: ["standing", "mode", "owner-stop"] })
    // the mode right after hello is in the old shape: an older server would reject iosProtocol
    expect(f.plaintext.filter(message => message.kind === "executor.mode").map(message => "iosProtocol" in message)).toEqual([false])
    await f.send({ kind: "executor.capabilities", capabilities: ["ios-mode"] })
    const modes = f.plaintext.filter(message => message.kind === "executor.mode")
    expect(modes).toHaveLength(2)
    expect(modes.at(-1)).toMatchObject({ iosProtocol: 1 })
    f.sockets.at(-1)!.terminate()
    expect(onServerCapabilities).toHaveBeenLastCalledWith([])
  })

  it("announces the mode only to a server that said hello, and honours a remote Stop", async () => {
    const onOwnerStop = vi.fn(), onServerFeatures = vi.fn()
    const mode = { mode: "standing" as const, scopes: ["terminal" as const], deadlineAt: null, vaultPaused: false, homeDirectory: "/Users/owner" }
    const f = await fixture(600_000, { onOwnerStop, onServerFeatures, mode: () => mode })
    await f.connect()
    // An older server never says hello: nothing new is sent.
    expect(f.connection.publishMode()).toBe(false)
    expect(f.plaintext.some(message => message.kind === "executor.mode")).toBe(false)
    await f.send({ kind: "executor.hello", features: ["standing", "mode", "owner-stop"] })
    expect(onServerFeatures).toHaveBeenCalledWith(["standing", "mode", "owner-stop"])
    expect(f.connection.serverFeatures).toContain("standing")
    expect(f.plaintext.filter(message => message.kind === "executor.mode")).toEqual([{ kind: "executor.mode", ...mode }])
    await f.send({ kind: "owner.stop", source: "phone" })
    expect(onOwnerStop).toHaveBeenCalledWith("phone")
    // A new session forgets the features until the server greets again.
    f.sockets.at(-1)!.terminate()
    expect(f.connection.serverFeatures).toEqual([])
  })
})
