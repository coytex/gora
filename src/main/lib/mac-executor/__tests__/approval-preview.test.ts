import { describe, expect, it, vi } from "vitest"
import { generateEd25519KeyPair, signRecord, type AccessRequest } from "../../../../shared/executor-protocol"
import { ExecutorApprovalBroker } from "../approval-broker"
import { GrantStore } from "../grant-store"

const token = (n: number) => Buffer.alloc(16, n).toString("base64url")
const keys = generateEd25519KeyPair(), server = generateEd25519KeyPair()

function fixture(patch: Record<string, unknown> = {}) {
  const now = 1_000_000, clock = { wallNow: () => now, monotonicNow: () => 1_000_000n }
  const grants = new GrantStore({ clock, autoStartTimers: false })
  const views: any[] = [], nativeConfirm = vi.fn(async () => true)
  const request = signRecord({
    version: 1, kind: "access.request", requestId: `req-${token(1)}`, serverId: "srv-test", profileId: "profile", deviceId: "macexec-test", ownerId: "owner", taskId: "task", runId: "run", chatId: "chat-1",
    agent: { agentId: "agent", name: "Test", engine: "codex" }, lineageRoot: ["run", "agent"], scopes: ["ui.preview"], intent: "Look at the preview", issuedAt: now, expiresAt: now + 600_000, nonce: token(2), ...patch,
  }, server.privateKey, "srv-test") as AccessRequest
  const broker = new ExecutorApprovalBroker({
    grants, clock, identity: { deviceId: request.deviceId, signingPrivateKey: keys.privateKey },
    peer: { serverId: request.serverId, profileId: request.profileId, ownerId: request.ownerId, signingPublicKey: server.publicKey, label: "Owner server" },
    vault: { state: () => ({ state: "locked", privateVolume: { mounted: false, pendingWrites: 0, openHandles: 0 } }) },
    publish: (view) => views.push(view), nativeConfirm,
  })
  return { broker, grants, views, request, nativeConfirm }
}
const session = { sessionId: token(3), signal: new AbortController().signal }

describe("ui.preview approval", () => {
  it("is issued at once, without a dialog, for ui.preview alone: one run, one chat, thirty minutes", async () => {
    const f = fixture()
    const result = await f.broker.request(f.request, session)
    expect(result.decision).toBe("approved")
    if (result.decision !== "approved") return
    expect(result.grant).toMatchObject({ scopes: ["ui.preview"], approvalKind: "in-app", endsWithTask: true, chatId: "chat-1", runId: "run", durationMs: 1_800_000 })
    expect(result.grant.fileRoots).toBeUndefined()
    expect(f.grants.getStatus(result.grant.grantId).ok).toBe(true)
    expect(f.views.filter(Boolean)).toHaveLength(0)
    expect(f.nativeConfirm).not.toHaveBeenCalled()
    f.broker.close(); f.grants.close()
  })

  it("never longer than the default, whatever the server asks for", async () => {
    const f = fixture({ requestedDurationMs: 4 * 3_600_000 })
    const result = await f.broker.request(f.request, session)
    if (result.decision === "approved") expect(result.grant.durationMs).toBe(1_800_000)
    else throw new Error("expected approval")
    f.broker.close(); f.grants.close()
  })

  it("asks the owner as before the moment anything else is requested with it", async () => {
    const f = fixture({ scopes: ["ui.preview", "files.rw"], fileRoots: [{ path: "/Users/o/work", mode: "rw" }] })
    const pending = f.broker.request(f.request, session)
    await Promise.resolve()
    expect(f.views.filter(Boolean)).toHaveLength(1)
    expect(f.grants.snapshots()).toHaveLength(0)
    f.broker.close(); await pending; f.grants.close()
  })

  it("a request that is not the paired server's is denied, preview or not", async () => {
    const f = fixture()
    const forged = { ...f.request, ownerId: "someone-else" }
    expect(await f.broker.request(forged as AccessRequest, session)).toMatchObject({ decision: "denied" })
    expect(f.grants.snapshots()).toHaveLength(0)
    f.broker.close(); f.grants.close()
  })
})
