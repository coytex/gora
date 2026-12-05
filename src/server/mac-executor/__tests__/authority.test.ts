import { appendFile, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { canonicalHash, generateEd25519KeyPair, signRecord, verifyRecord, type Grant } from "../../../shared/executor-protocol"
import { createNodeSecretStore } from "../../../main/runtime/node/secrets"
import { ExecutorLedger } from "../ledger"
import { ExecutorDelegationSigner, loadServerExecutorIdentity } from "../delegation-signer"
import { requestMacAccess, runMacCommand } from "../tool"

const roots: string[] = []
const bytes = (n: number) => Buffer.alloc(16, n).toString("base64url")
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })
async function fixture() {
  const dataDir = await mkdtemp(join(tmpdir(), "executor-authority-")); roots.push(dataDir)
  let wall = 1_000_000
  const secrets = createNodeSecretStore({ dataDir })
  const identity = await loadServerExecutorIdentity({ dataDir, secrets })
  const ledger = new ExecutorLedger({ dataDir, serverId: identity.serverId, profileId: "profile", now: () => wall })
  const signer = new ExecutorDelegationSigner({ identity, ledger, clock: { wallNow: () => wall, monotonicNow: () => BigInt(wall) * 1_000_000n } })
  const context = { profileId: "profile", deviceId: "mac", ownerId: "owner", taskId: "task", runId: "run", chatId: "chat", agent: { agentId: "agent", engine: "test", name: "Agent" }, lineageRoot: ["run", "agent"] }
  const model = { scopes: ["files.rw"], intent: "Read a file", fileRoots: [{ path: "/workspace", mode: "rw" }] }
  const request = signer.signAccessRequest(context, model)
  const mac = generateEd25519KeyPair()
  const grant = signRecord({
    version: 1 as const, kind: "grant" as const, grantId: `grt-${bytes(1)}`, requestId: request.requestId,
    requestHash: canonicalHash(request), serverId: identity.serverId, ...context,
    scopes: ["files.rw" as const], fileRoots: [{ path: "/workspace", mode: "rw" as const }],
    approvalId: `apr-${bytes(2)}`, approvalKind: "in-app" as const, issuedAt: wall, deadlineAt: wall + 60_000,
    durationMs: 60_000, endsWithTask: true, nonce: bytes(3),
  }, mac.privateKey, "mac")
  // AccessRequest.agent is display metadata, not a Grant field.
  const { agent: _agent, ...grantFields } = grant
  const signedGrant = signRecord(grantFields, mac.privateKey, "mac") as Grant
  return { dataDir, secrets, identity, ledger, signer, context, model, request, grant: signedGrant, mac, advance: (ms: number) => { wall += ms } }
}

describe("server executor authority", () => {
  it("stores one protected, stable server identity and rejects unprotected secrets", async () => {
    const f = await fixture()
    expect((await loadServerExecutorIdentity({ dataDir: f.dataDir, secrets: f.secrets })).serverId).toBe(f.identity.serverId)
    const path = join(f.dataDir, "mac-executor", "server-identity.bin")
    expect((await readFile(path)).includes(Buffer.from(f.identity.signingPublicKey))).toBe(false)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    await expect(loadServerExecutorIdentity({ dataDir: f.dataDir, secrets: { ...f.secrets, isProtected: () => false } })).rejects.toThrow()
  })

  it("rejects an existing encrypted null identity without rotating its key", async () => {
    const f = await fixture()
    const path = join(f.dataDir, "mac-executor", "server-identity.bin")
    const invalid = f.secrets.encryptString("null")
    await writeFile(path, invalid, { mode: 0o600 })
    await expect(loadServerExecutorIdentity({ dataDir: f.dataDir, secrets: f.secrets })).rejects.toThrow("Invalid server executor identity")
    expect(await readFile(path)).toEqual(invalid)
  })

  it("fills trusted request fields and rejects model identity injection before signing", async () => {
    const f = await fixture()
    expect(f.request).toMatchObject({ ...f.context, serverId: f.identity.serverId, kind: "access.request" })
    expect(verifyRecord(f.request, f.identity.signingPublicKey, f.identity.serverId)).toBe(true)
    expect(() => f.signer.signAccessRequest(f.context, { ...f.model, runId: "attacker" })).toThrow()
    expect(() => f.signer.signAccessRequest(f.context, { scopes: ["files.rw"], intent: "missing roots" })).toThrow()
  })

  it("records only Mac-issued grants bound to a recorded request and never restores active grants", async () => {
    const f = await fixture()
    expect(() => f.ledger.receiveGrant(f.grant, f.mac.publicKey)).toThrow("NO_GRANT")
    f.ledger.recordRequest(f.request)
    expect(() => f.ledger.receiveGrant(signRecord(f.grant, f.identity.signingPrivateKey, f.grant.deviceId), f.mac.publicKey)).toThrow("NO_GRANT")
    expect(() => f.ledger.receiveGrant(signRecord({ ...f.grant, taskId: "other" }, f.mac.privateKey, "mac"), f.mac.publicKey)).toThrow("NO_GRANT")
    const received = f.ledger.receiveGrant(f.grant, f.mac.publicKey)
    expect(received.grantId).toBe(f.grant.grantId)
    expect(f.ledger.getGrant(f.grant.grantId)?.state).toBe("active")
    const restored = new ExecutorLedger({ dataDir: f.dataDir, serverId: f.identity.serverId, profileId: "profile", now: () => 1_000_000 })
    expect(restored.getRequest(f.request.requestId)).toEqual(f.request)
    expect(restored.getGrant(f.grant.grantId)).toMatchObject({ state: "ended", endReason: "RESTART" })
    expect((await stat(join(f.dataDir, "mac-executor", "ledger.jsonl"))).mode & 0o777).toBe(0o600)
  })

  it.each([
    { state: "approved" },
    { state: "ended", endReason: "MODEL_APPROVED" },
    { state: "active", unexpected: true },
  ])("fails closed on malformed JSONL lifecycle records: %j", async fields => {
    const f = await fixture(); f.ledger.recordRequest(f.request); f.ledger.receiveGrant(f.grant, f.mac.publicKey)
    await appendFile(join(f.dataDir, "mac-executor", "ledger.jsonl"), `${JSON.stringify({ kind: "state", grantId: f.grant.grantId, ...fields })}\n`)
    expect(() => new ExecutorLedger({ dataDir: f.dataDir, serverId: f.identity.serverId, profileId: "profile", now: () => 1_000_000 })).toThrow()
  })

  it("rejects widened grant roots, lineage or capabilities and duplicate grants", async () => {
    const f = await fixture(); f.ledger.recordRequest(f.request)
    for (const fields of [{ fileRoots: [{ path: "/", mode: "rw" }] }, { lineageRoot: ["other"] }, { scopes: ["ui.browser"], fileRoots: undefined }]) {
      const payload = Object.fromEntries(Object.entries({ ...f.grant, ...fields }).filter(([, value]) => value !== undefined))
      expect(() => f.ledger.receiveGrant(signRecord(payload, f.mac.privateKey, "mac"), f.mac.publicKey)).toThrow("NO_GRANT")
    }
    f.ledger.receiveGrant(f.grant, f.mac.publicKey)
    expect(() => f.ledger.receiveGrant(f.grant, f.mac.publicKey)).toThrow("NO_GRANT")
  })

  it("issues narrowing delegations with the reviewed verifier and refuses widening, chaining, expiry and suspension", async () => {
    const f = await fixture(); f.ledger.recordRequest(f.request); f.ledger.receiveGrant(f.grant, f.mac.publicKey)
    const narrow = { agentPath: ["run", "agent", "child"], scopes: ["files.rw"], fileRoots: [{ path: "/workspace/project", mode: "ro" }], deadlineAt: 1_030_000 }
    const delegation = f.signer.signDelegation(f.grant.grantId, narrow)
    expect(verifyRecord(delegation, f.identity.signingPublicKey, f.identity.serverId)).toBe(true)
    expect(() => f.signer.signDelegation(f.grant.grantId, { ...narrow, fileRoots: [{ path: "/", mode: "rw" }] })).toThrow("DELEGATION_INVALID")
    expect(() => f.signer.signDelegation(f.grant.grantId, { ...narrow, deadlineAt: f.grant.deadlineAt + 1 })).toThrow("DELEGATION_INVALID")
    // Depth one: a delegation never names a parent delegation; deeper paths still delegate the grant itself.
    expect(() => f.signer.signDelegation(f.grant.grantId, { ...narrow, parentDelegationId: delegation.delegationId, agentPath: [...narrow.agentPath, "grandchild"] })).toThrow("DELEGATION_INVALID")
    expect(f.signer.signDelegation(f.grant.grantId, { ...narrow, agentPath: [...narrow.agentPath, "grandchild"] })).not.toHaveProperty("parentDelegationId")
    f.ledger.setGrantState(f.grant.grantId, "suspended")
    expect(() => f.signer.signDelegation(f.grant.grantId, narrow)).toThrow("GRANT_SUSPENDED")
    f.ledger.setGrantState(f.grant.grantId, "active"); f.advance(60_000)
    expect(() => f.signer.signDelegation(f.grant.grantId, narrow)).toThrow("GRANT_EXPIRED")
  })

  it("keeps pure tools over the client and never wires an agent framework", async () => {
    const f = await fixture()
    const client = { requestAccess: async (request: unknown) => ({ request }), runCommand: async (command: unknown) => ({ command }) }
    const decision = await requestMacAccess(client, f.signer, f.context, f.model)
    expect(decision.request).toMatchObject({ kind: "access.request", runId: f.context.runId })
    const command = { grantId: f.grant.grantId, scope: "files.rw" as const, op: "files.read" as const, args: { path: "/workspace/a", offset: 0, length: 10 } }
    expect(await runMacCommand(client, command)).toEqual({ command })
  })
})
