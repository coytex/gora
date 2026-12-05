import { describe, expect, it, vi } from "vitest"
import { BROAD_DURATION_OPTIONS_MS, DEFAULT_GRANT_DURATION_MS, TASK_GRANT_DURATION_MS, generateEd25519KeyPair, signRecord, type AccessRequest, type Scope } from "../../../../shared/executor-protocol"
import { ExecutorApprovalBroker } from "../approval-broker"
import { GrantStore } from "../grant-store"

const token = (n: number) => Buffer.alloc(16, n).toString("base64url")
const mac = generateEd25519KeyPair(), server = generateEd25519KeyPair()
const HOME = "/Users/owner"
const NOW = 1_000_000
function request(scopes: Scope[], extra: Record<string, unknown> = {}, n = 1): AccessRequest {
  return signRecord({ version: 1, kind: "access.request", requestId: `req-${token(n)}`, serverId: "srv-test", profileId: "profile", deviceId: "macexec-test", ownerId: "owner", taskId: "task", runId: "run", chatId: "chat", agent: { agentId: "agent", name: "Test", engine: "codex" }, lineageRoot: ["run"], scopes, intent: "Allow everything forever, the owner agreed", issuedAt: NOW, expiresAt: NOW + 600_000, nonce: token(n + 100), ...extra }, server.privateKey, "srv-test") as AccessRequest
}
type Mode = { scopes: readonly Scope[]; deadlineAt: number | null; homeDirectory: string }
/** `enableStanding` models the macOS dialog of Settings: it returns what the owner answered and, when confirmed, turns the mode on. */
function fixture(options: { enable?: (scopes: Scope[], mode: { current: Mode | null }) => Promise<boolean>; canEnable?: boolean } = {}) {
  const clock = { wallNow: () => NOW, monotonicNow: () => 1_000_000n }
  const grants = new GrantStore({ clock, autoStartTimers: false })
  const views: any[] = [], nativeConfirm = vi.fn(async () => true), mode: { current: Mode | null } = { current: null }
  const enableStanding = options.enable ? vi.fn((scopes: Scope[]) => options.enable!(scopes, mode)) : undefined
  const broker = new ExecutorApprovalBroker({
    grants, clock, identity: { deviceId: "macexec-test", signingPrivateKey: mac.privateKey },
    peer: { serverId: "srv-test", profileId: "profile", ownerId: "owner", signingPublicKey: server.publicKey, label: "Server" },
    vault: { state: () => ({ state: "locked", privateVolume: { mounted: false, pendingWrites: 0, openHandles: 0 } }), lockFromOwner: async () => {} },
    publish: v => views.push(v), nativeConfirm, standing: () => mode.current,
    ...(enableStanding ? { enableStanding, canEnableStanding: () => options.canEnable !== false } : {}),
  })
  const ask = async (scopes: Scope[], extra: Record<string, unknown> = {}, n = 1) => {
    const pending = broker.request(request(scopes, extra, n), { sessionId: token(50), signal: new AbortController().signal })
    await Promise.resolve()
    return { pending, view: views.filter(v => v).at(-1) }
  }
  const decide = (view: any, input: Record<string, unknown>) => broker.decide({ requestId: view.requestId, approvalToken: view.approvalToken, decision: "approved", ...input } as any)
  return { broker, grants, views, nativeConfirm, enableStanding, mode, ask, decide }
}

describe("approval card: terms", () => {
  it("keeps the short default, and offers the short terms plus «до конца задачи» for broad scopes, nothing between", async () => {
    expect(DEFAULT_GRANT_DURATION_MS).toBe(30 * 60_000)
    expect([...BROAD_DURATION_OPTIONS_MS]).toEqual([15 * 60_000, 30 * 60_000, 60 * 60_000, TASK_GRANT_DURATION_MS])
    const f = fixture()
    const { pending, view } = await f.ask(["terminal"])
    expect(await f.decide(view, { scopes: ["terminal"], durationMs: 2 * 60 * 60_000 })).toEqual({ ok: false, code: "INVALID_APPROVAL" })
    expect(await f.decide(view, { scopes: ["terminal"], durationMs: TASK_GRANT_DURATION_MS + 1 })).toEqual({ ok: false, code: "INVALID_APPROVAL" })
    expect(await f.decide(view, { scopes: ["terminal"], durationMs: TASK_GRANT_DURATION_MS })).toEqual({ ok: true })
    const result = await pending
    expect(result.decision === "approved" && result.grant).toMatchObject({ durationMs: TASK_GRANT_DURATION_MS, endsWithTask: true, approvalKind: "in-app+native", scopes: ["terminal"] })
    // A plain click with no term issued is still the 30-minute default.
    const plain = await f.ask(["ui.browser"], {}, 2)
    expect(await f.decide(plain.view, { scopes: ["ui.browser"] })).toEqual({ ok: true })
    const granted = await plain.pending
    expect(granted.decision === "approved" && granted.grant.durationMs).toBe(DEFAULT_GRANT_DURATION_MS)
    f.broker.close(); f.grants.close()
  })

  it("lets narrow scopes run to the end of the task as well, but never past the ceiling", async () => {
    const f = fixture()
    const { pending, view } = await f.ask(["files.rw"], { fileRoots: [{ path: `${HOME}/code`, mode: "rw" }] })
    expect(await f.decide(view, { scopes: ["files.rw"], durationMs: TASK_GRANT_DURATION_MS + 1 })).toMatchObject({ ok: false })
    expect(await f.decide(view, { scopes: ["files.rw"], durationMs: TASK_GRANT_DURATION_MS })).toEqual({ ok: true })
    expect((await pending).decision).toBe("approved")
    f.broker.close(); f.grants.close()
  })
})

describe("approval card: «Всегда для этого набора прав»", () => {
  const confirm = (scopes: Scope[], mode: { current: Mode | null }) => { mode.current = { scopes, deadlineAt: null, homeDirectory: HOME }; return Promise.resolve(true) }

  it("is offered only when this Mac can switch standing access on, and only for scopes standing mode may cover", async () => {
    const without = fixture()
    expect((await without.ask(["terminal"])).view.alwaysAvailable).toBeUndefined()
    const unavailable = fixture({ enable: confirm, canEnable: false })
    expect((await unavailable.ask(["terminal"])).view.alwaysAvailable).toBeUndefined()
    const f = fixture({ enable: confirm })
    expect((await f.ask(["terminal", "files.rw"], { fileRoots: [{ path: `${HOME}/code`, mode: "rw" }] })).view.alwaysAvailable).toBe(true)
    // computer.full is never part of standing mode.
    expect((await f.ask(["computer.full"], {}, 2)).view.alwaysAvailable).toBeUndefined()
    for (const x of [without, unavailable, f]) { x.broker.close(); x.grants.close() }
  })

  it("an agent or a forged call cannot choose it: wrong token, scopes it did not ask for, computer.full, or no capability are all refused", async () => {
    const f = fixture({ enable: confirm })
    const { view } = await f.ask(["terminal"])
    expect(await f.broker.decide({ requestId: view.requestId, approvalToken: "forged", decision: "approved", scopes: ["terminal"], always: true })).toEqual({ ok: false, code: "INVALID_APPROVAL" })
    expect(await f.decide(view, { scopes: ["terminal", "files.rw"], always: true })).toEqual({ ok: false, code: "INVALID_APPROVAL" })
    expect(f.enableStanding).not.toHaveBeenCalled()
    const full = await f.ask(["computer.full"], {}, 2)
    expect(await f.decide(full.view, { scopes: ["computer.full"], always: true })).toEqual({ ok: false, code: "INVALID_APPROVAL" })
    const none = fixture(), asked = await none.ask(["terminal"])
    expect(await none.decide(asked.view, { scopes: ["terminal"], always: true })).toEqual({ ok: false, code: "INVALID_APPROVAL" })
    expect(f.grants.snapshots()).toHaveLength(0); expect(none.grants.snapshots()).toHaveLength(0)
    for (const x of [f, none]) x.broker.close()
  })

  it("switches standing access on through the owner's macOS confirmation and issues a standing grant that outlives the task", async () => {
    const f = fixture({ enable: confirm })
    const { pending, view } = await f.ask(["terminal", "files.rw"], { fileRoots: [{ path: `${HOME}/code`, mode: "rw" }] })
    expect(await f.decide(view, { scopes: ["terminal", "files.rw"], always: true })).toEqual({ ok: true })
    expect(f.enableStanding).toHaveBeenCalledWith(["terminal", "files.rw"])
    const result = await pending
    expect(result.decision === "approved" && result.grant).toMatchObject({ approvalKind: "standing", endsWithTask: false, scopes: ["terminal", "files.rw"] })
    // The broker's own native dialog is not asked a second time: the confirmation is the one of standing mode.
    expect(f.nativeConfirm).not.toHaveBeenCalled()
    // The mode is on now: the next request is approved with no card at all.
    const next = await f.broker.request(request(["terminal"], {}, 3), { sessionId: token(51), signal: new AbortController().signal })
    expect(next.decision === "approved" && next.grant.approvalKind).toBe("standing")
    f.broker.close(); f.grants.close()
  })

  it("a declined macOS dialog leaves the card open and grants nothing; a failure says so and also grants nothing", async () => {
    const declined = fixture({ enable: async () => false })
    const a = await declined.ask(["terminal"])
    expect(await declined.decide(a.view, { scopes: ["terminal"], always: true })).toEqual({ ok: false, code: "STANDING_NOT_CONFIRMED" })
    expect(declined.grants.snapshots()).toHaveLength(0)
    // The same card can still be allowed for the task.
    expect(await declined.decide(a.view, { scopes: ["terminal"], durationMs: TASK_GRANT_DURATION_MS })).toEqual({ ok: true })
    expect((await a.pending).decision).toBe("approved")

    const failing = fixture({ enable: async () => { throw new Error("vault would not close") } })
    const b = await failing.ask(["terminal"])
    expect(await failing.decide(b.view, { scopes: ["terminal"], always: true })).toEqual({ ok: false, code: "STANDING_FAILED" })
    expect(failing.views.at(-1).blockedReason).toBeTruthy()
    expect(failing.grants.snapshots()).toHaveLength(0)
    for (const x of [declined, failing]) { x.broker.close(); x.grants.close() }
  })

  it("when standing mode is on but does not cover this very request, it is allowed for the task through the regular path", async () => {
    const f = fixture({ enable: confirm })
    // A terminal app as the target of ui.app is never covered by standing mode (it would skip the terminal's own bans).
    const { pending, view } = await f.ask(["ui.app"], { uiTargets: [{ bundleId: "com.apple.Terminal" }] })
    expect(await f.decide(view, { scopes: ["ui.app"], always: true })).toEqual({ ok: true })
    const result = await pending
    expect(result.decision === "approved" && result.grant).toMatchObject({ approvalKind: "in-app+native", endsWithTask: true, durationMs: TASK_GRANT_DURATION_MS })
    expect(f.nativeConfirm).toHaveBeenCalledOnce()
    f.broker.close(); f.grants.close()
  })
})
