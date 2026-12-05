import { randomBytes } from "node:crypto"
import { createServer } from "node:http"
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import WebSocket from "ws"
import { afterEach, describe, expect, it } from "vitest"
import {
  canonicalHash, signRecord, verifyRecord,
  type AccessRequest, type Grant,
} from "../../../shared/executor-protocol"
import type { CommandResult } from "../../../shared/executor-protocol/wire"
import { MacExecutorConnection } from "../../../main/lib/mac-executor/connection"
import { LocalDelegationVerifier } from "../../../main/lib/mac-executor/delegation"
import { GrantStore } from "../../../main/lib/mac-executor/grant-store"
import { PairingStore } from "../../../main/lib/mac-executor/pairing-store"
import { FilesCapability } from "../../../main/lib/mac-executor/capabilities/files"
import { createNodeSecretStore } from "../../../main/runtime/node/secrets"
import { ExecutorDelegationSigner } from "../delegation-signer"
import { attachExecutorEndpoint } from "../endpoint"
import { connectInMemory } from "./transport"

const cleanups: Array<() => Promise<void>> = []
const nonce = () => randomBytes(16).toString("base64url")
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function until(predicate: () => boolean, description: string): Promise<void> {
  const deadline = Date.now() + 5_000
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${description}`)
    await new Promise<void>(resolve => setTimeout(resolve, 5))
  }
}

async function fixture(durationMs = 60_000, transport: "tcp" | "memory" = "tcp") {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "gora-executor-channel-")))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const home = join(directory, "home")
  const root = join(home, "work")
  const narrowRoot = join(root, "project")
  const userData = join(home, "gora-data")
  const cacheDirectory = join(home, "vault-cache")
  const privateVolumeMountPoint = join(home, "private-volume")
  await Promise.all([root, narrowRoot, userData, cacheDirectory, privateVolumeMountPoint].map(path => mkdir(path, { recursive: true })))
  const path = join(narrowRoot, "note.txt")
  const outsideNarrowRoot = join(root, "other.txt")
  await Promise.all([writeFile(path, "locally approved read"), writeFile(outsideNarrowRoot, "outside delegated root")])
  let wall = 1_800_000_000_000
  let monotonic = 1_000_000_000n
  const clock = { wallNow: () => wall, monotonicNow: () => monotonic }
  const advance = (ms: number) => { wall += ms; monotonic += BigInt(ms) * 1_000_000n }
  const macSecrets = createNodeSecretStore({ dataDir: join(directory, "mac-secrets") })
  const pairings = new PairingStore({
    filePath: join(userData, "pairing.bin"), identityFilePath: join(userData, "identity.bin"),
    secrets: macSecrets, now: clock.wallNow,
  })
  const identity = await pairings.loadOrCreateIdentity()
  const token = randomBytes(32).toString("base64url")
  const authTokens: string[] = []
  const registryDevice = { id: "api-device-test", label: "Test Mac", platform: "darwin", createdAt: wall, lastSeenAt: null, revokedAt: null, role: { preset: "owner" as const } }
  const revocationListeners = new Set<(id: string) => void>()
  const registry = {
    authenticate(presented: string) { authTokens.push(presented); return presented === token ? registryDevice : null },
    get(id: string) { return id === registryDevice.id ? registryDevice : null },
    onRevoked(listener: (id: string) => void) { revocationListeners.add(listener); return () => { revocationListeners.delete(listener) } },
  }
  const server = createServer()
  const endpoint = await attachExecutorEndpoint(server, {
    registry, profileId: "profile-test", ownerId: "owner-test", dataDir: join(directory, "server-profile"),
    secrets: createNodeSecretStore({ dataDir: join(directory, "server-secrets") }), now: clock.wallNow,
  })
  cleanups.push(async () => {
    await endpoint.close()
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  })
  let port = 32100
  if (transport === "tcp") {
    await new Promise<void>((resolve, reject) => {
      const failed = (error: Error) => { server.off("error", failed); reject(error) }
      server.once("error", failed)
      server.listen(0, "127.0.0.1", () => { server.off("error", failed); resolve() })
    })
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("Missing ephemeral TCP address")
    port = address.port
  }
  const hello = await endpoint.pairDevice(token, {
    deviceId: identity.deviceId, signingPublicKey: identity.signingPublicKey,
    agreementPublicKey: identity.agreementPublicKey, profileId: "profile-test",
  })
  // This is the fake trusted owner confirmation, separate from server pairing.
  const confirmation = await pairings.beginPairing(hello)
  await pairings.confirmPairing(confirmation.token)
  const grants = new GrantStore({ clock, autoStartTimers: false })
  cleanups.push(async () => { grants.close(); await grants.whenIdle() })
  const audit = { record: async () => ({} as never) }
  const delegations = new LocalDelegationVerifier({ clock, serverId: hello.serverId, serverSigningPublicKey: hello.serverSigningPublicKey, audit })
  const files = new FilesCapability({ homeDirectory: home, userDataDirectory: userData, vaultPolicy: { cacheDirectory, privateVolumeMountPoint } })
  let executions = 0
  let holdNext = false
  let release: (() => void) | undefined
  const urls: string[] = []
  const outcomes: CommandResult[] = []
  const approvals: AccessRequest[] = []
  function mintGrant(request: AccessRequest): Grant {
    return signRecord({
      version: 1 as const, kind: "grant" as const, grantId: `grt-${nonce()}`,
      requestId: request.requestId, requestHash: canonicalHash(request),
      serverId: request.serverId, profileId: request.profileId, deviceId: request.deviceId,
      ownerId: request.ownerId, taskId: request.taskId, runId: request.runId, chatId: request.chatId,
      lineageRoot: request.lineageRoot, scopes: request.scopes,
      ...(request.fileRoots ? { fileRoots: request.fileRoots } : {}),
      approvalId: `apr-${nonce()}`, approvalKind: "in-app" as const,
      issuedAt: wall, deadlineAt: wall + durationMs, durationMs, endsWithTask: true, nonce: nonce(),
    }, identity.signingPrivateKey, identity.deviceId)
  }
  const connection = new MacExecutorConnection({
    baseUrl: `http://127.0.0.1:${port}`, deviceToken: token, ownerId: "owner-test",
    pairings, grants, clock, homeDirectory: home, delegations, audit,
    permissions: { check: () => true }, vaultGate: { state: () => ({ state: "unknown" }) },
    random: () => 0.5,
    socketFactory: url => {
      urls.push(String(url))
      if (transport === "tcp") return new WebSocket(url)
      return connectInMemory(server, url)
    },
    approvalBroker: async (request, context) => {
      approvals.push(request)
      const grant = mintGrant(request)
      // Only the local approval broker enters the authoritative GrantStore.
      grants.approve(grant, context.sessionId)
      return { decision: "approved", grant }
    },
    capabilities: { files: { execute: async (command, scope, capabilityContext) => {
      executions += 1
      if (holdNext) {
        holdNext = false
        await new Promise<void>(resolve => { release = resolve })
      }
      return files.execute(command, scope, capabilityContext)
    } } },
    onCommandOutcome: outcome => { outcomes.push(outcome) },
  })
  cleanups.push(async () => { release?.(); await connection.stop(); await connection.whenIdle() })
  await connection.start()
  const client = endpoint.clientFor(identity.deviceId)
  await until(() => connection.state === "connected" && client.connected, "authenticated executor handshake")
  const signer = new ExecutorDelegationSigner({ identity: endpoint.identity, ledger: endpoint.ledger, clock })
  const context = {
    profileId: "profile-test", deviceId: identity.deviceId, ownerId: "owner-test", taskId: "task-test",
    runId: "run-test", chatId: "chat-test", agent: { agentId: "agent-test", engine: "test", name: "Test agent" },
    lineageRoot: ["run-test", "agent-test"],
  }
  const modelInput = { scopes: ["files.rw"], intent: "Read the approved note", fileRoots: [{ path: root, mode: "rw" }], requestedDurationMs: durationMs }
  const request = signer.signAccessRequest(context, modelInput)
  async function approve() {
    const decision = await client.requestAccess(request)
    if (decision.decision !== "approved" || !decision.grant) throw new Error("Fake local approval was not returned")
    return decision.grant
  }
  const read = (grantId: string, extra: { delegationId?: string; agentPath?: string[] } = {}) => client.runCommand({
    grantId, scope: "files.rw", op: "files.read", args: { path, offset: 0, length: 100 }, ...extra,
  })
  return {
    directory, root, narrowRoot, path, outsideNarrowRoot, endpoint, client, connection, grants, signer,
    identity, request, context, modelInput, mintGrant, approve, read, advance, urls, authTokens, token, approvals, outcomes,
    executions: () => executions, holdNextRead: () => { holdNext = true }, release: () => { release?.() },
  }
}

describe.each(["tcp", "memory"] as const)("hermetic Mac executor channel (%s)", transport => {
  const setup = (durationMs?: number) => fixture(durationMs, transport)
  it("pairs identities, authenticates in the first message and reads only after local approval", async () => {
    const f = await setup()
    expect(f.urls).toEqual([expect.stringMatching(/^ws:\/\/127\.0\.0\.1:\d+\/executor-ws$/u)])
    expect(f.urls.every(url => !url.includes(f.token))).toBe(true)
    expect(f.authTokens).toContain(f.token)
    expect(verifyRecord(f.request, f.endpoint.identity.signingPublicKey, f.endpoint.identity.serverId)).toBe(true)
    expect(f.approvals).toHaveLength(0)
    const grant = await f.approve()
    expect(f.approvals).toEqual([f.request])
    expect(verifyRecord(grant, f.identity.signingPublicKey, f.identity.deviceId)).toBe(true)
    expect(f.grants.get(grant.grantId)?.state).toBe("active")
    expect(f.endpoint.ledger.getGrant(grant.grantId)?.state).toBe("active")
    expect(await f.read(grant.grantId)).toMatchObject({ outcome: "success", data: { content: Buffer.from("locally approved read").toString("base64url") } })
    const ledger = await readFile(join(f.directory, "server-profile", "mac-executor", "ledger.jsonl"), "utf8")
    expect(ledger).toContain(grant.grantId)
    expect(ledger).not.toContain(f.token)
    expect(ledger).not.toContain("locally approved read")
  })

  it("expires a locally approved grant and rejects later commands", async () => {
    const f = await setup(1_000)
    const grant = await f.approve()
    expect((await f.read(grant.grantId)).outcome).toBe("success")
    f.advance(1_000)
    f.grants.tick()
    expect(f.grants.getStatus(grant.grantId)).toEqual({ ok: false, code: "GRANT_EXPIRED" })
    expect(await f.read(grant.grantId)).toMatchObject({ outcome: "rejected", code: "GRANT_EXPIRED" })
    expect(f.executions()).toBe(1)
  })

  it("honors local revoke without waiting for the server", async () => {
    const f = await setup()
    const grant = await f.approve()
    f.grants.revoke(grant.grantId)
    expect(f.grants.getStatus(grant.grantId)).toEqual({ ok: false, code: "GRANT_REVOKED" })
    expect(await f.read(grant.grantId)).toMatchObject({ outcome: "rejected", code: "GRANT_REVOKED" })
    expect(f.executions()).toBe(0)
  })

  it("drops in-flight work as UNKNOWN_OUTCOME and resumes explicitly on a fresh session with zero replay", async () => {
    const f = await setup()
    const grant = await f.approve()
    const firstSession = f.connection.sessionId
    f.holdNextRead()
    const pending = f.read(grant.grantId)
    await until(() => f.executions() === 1, "admitted in-flight files.read")
    f.endpoint.disconnect(f.identity.deviceId)
    expect(await pending).toMatchObject({ outcome: "UNKNOWN_OUTCOME" })
    await until(() => f.grants.get(grant.grantId)?.state === "suspended", "immediate local suspension")
    await until(() => f.client.connected && f.connection.state === "connected" && f.connection.sessionId !== firstSession, "fresh reconnect handshake")
    expect(f.grants.get(grant.grantId)?.state).toBe("suspended")
    expect(await f.read(grant.grantId)).toMatchObject({ outcome: "rejected", code: "GRANT_SUSPENDED" })
    f.release()
    expect(await f.client.resumeGrant(grant.grantId)).toMatchObject({ state: "active" })
    await f.connection.whenIdle()
    expect(f.executions()).toBe(1)
    expect(f.grants.get(grant.grantId)).toMatchObject({ sessionId: f.connection.sessionId, sequenceHigh: 0 })
    expect((await f.read(grant.grantId)).outcome).toBe("success")
    expect(f.executions()).toBe(2)
  })

  it("ends a suspended grant at the five-minute cumulative cap", async () => {
    const f = await setup(10 * 60_000)
    const grant = await f.approve()
    const firstSession = f.connection.sessionId
    f.connection.stop()
    await until(() => f.grants.get(grant.grantId)?.state === "suspended", "suspension")
    await until(() => !f.client.connected, "server noticing the stopped connection")
    f.advance(180_000)
    await f.connection.start()
    await until(() => f.client.connected && f.connection.sessionId !== firstSession, "fresh session")
    expect(await f.client.resumeGrant(grant.grantId)).toMatchObject({ state: "active" })
    const secondSession = f.connection.sessionId
    f.connection.stop()
    await until(() => f.grants.get(grant.grantId)?.state === "suspended", "second suspension")
    await until(() => !f.client.connected, "server noticing the second stopped connection")
    f.advance(119_999)
    f.grants.tick()
    expect(f.grants.get(grant.grantId)).toMatchObject({ state: "suspended", suspendedMs: 299_999 })
    f.advance(1)
    f.grants.tick()
    expect(f.grants.get(grant.grantId)).toMatchObject({ state: "ended", endReason: "DISCONNECTED" })
    await f.connection.start()
    await until(() => f.client.connected && f.connection.sessionId !== secondSession, "second fresh session")
    expect(await f.client.resumeGrant(grant.grantId)).toMatchObject({ state: "ended" })
    expect(f.executions()).toBe(0)
  })

  it("rejects server-minted grants and commands lacking an authoritative local approval", async () => {
    const f = await setup()
    f.endpoint.ledger.recordRequest(f.request)
    const neverLocallyApproved = f.mintGrant(f.request)
    const serverMinted = signRecord(neverLocallyApproved, f.endpoint.identity.signingPrivateKey, f.identity.deviceId)
    expect(() => f.endpoint.ledger.receiveGrant(serverMinted, f.identity.signingPublicKey)).toThrow("NO_GRANT")
    // Even a syntactically valid Mac signature cannot invent local owner consent.
    f.endpoint.ledger.receiveGrant(neverLocallyApproved, f.identity.signingPublicKey)
    expect(await f.read(neverLocallyApproved.grantId)).toMatchObject({ outcome: "rejected", code: "NO_GRANT" })
    expect(f.grants.get(neverLocallyApproved.grantId)).toBeUndefined()
    expect(f.executions()).toBe(0)
  })

  it("accepts narrowing delegations and rejects server-signed widening at both ends", async () => {
    const f = await setup()
    const grant = await f.approve()
    const input = {
      agentPath: [...grant.lineageRoot, "child"], scopes: ["files.rw"],
      fileRoots: [{ path: f.narrowRoot, mode: "ro" }], deadlineAt: grant.deadlineAt - 1,
    }
    const narrowed = f.signer.signDelegation(grant.grantId, input)
    expect(await f.client.sendDelegation(narrowed)).toMatchObject({ ok: true })
    expect(await f.read(grant.grantId, { delegationId: narrowed.delegationId, agentPath: narrowed.agentPath })).toMatchObject({ outcome: "success" })
    expect(await f.client.runCommand({
      grantId: grant.grantId, delegationId: narrowed.delegationId, agentPath: narrowed.agentPath,
      scope: "files.rw", op: "files.read", args: { path: f.outsideNarrowRoot, offset: 0, length: 100 },
    })).toMatchObject({ outcome: "rejected", code: "PATH_OUTSIDE_ROOTS" })
    expect(() => f.signer.signDelegation(grant.grantId, { ...input, scopes: ["terminal"] })).toThrow("DELEGATION_INVALID")
    expect(() => f.signer.signDelegation(grant.grantId, { ...input, fileRoots: [{ path: "/", mode: "rw" }] })).toThrow("DELEGATION_INVALID")
    const widened = signRecord({
      ...narrowed, delegationId: `delegation-${nonce()}`, nonce: nonce(), scopes: ["files.rw" as const, "terminal" as const],
    }, f.endpoint.identity.signingPrivateKey, f.endpoint.identity.serverId)
    expect(await f.client.sendDelegation(widened)).toMatchObject({ ok: false, code: "DELEGATION_INVALID" })
    expect(await f.read(grant.grantId, { delegationId: widened.delegationId, agentPath: widened.agentPath })).toMatchObject({ outcome: "rejected", code: "DELEGATION_INVALID" })
  })
})
