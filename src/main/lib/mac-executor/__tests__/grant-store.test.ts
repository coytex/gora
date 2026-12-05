import { afterEach, describe, expect, it, vi } from "vitest"
import type { Grant } from "../../../../shared/executor-protocol"
import { createExecutorClock, type ExecutorClock } from "../clock"
import {
  GrantStore,
  type GrantLifecycleAudit,
  type GrantTombstone,
  type OwnedWorkStopReport,
} from "../grant-store"

const session = (byte: number) => Buffer.alloc(16, byte).toString("base64url")
const SESSION_ONE = session(1)
const SESSION_TWO = session(2)
const SESSION_THREE = session(3)
const id = (prefix: string, byte = 1) => `${prefix}-${session(byte)}`

function grant(overrides: Partial<Grant> = {}): Grant {
  const durationMs = overrides.durationMs ?? 600_000
  return {
    version: 1,
    kind: "grant",
    grantId: id("grt"),
    requestId: id("req"),
    requestHash: Buffer.alloc(32, 1).toString("base64url"),
    serverId: "srv-test",
    profileId: "profile-test",
    deviceId: "macexec-test",
    ownerId: "owner-test",
    taskId: "task-test",
    runId: "run-test",
    chatId: "chat-test",
    lineageRoot: ["run-test", "agent-test"],
    scopes: ["ui.browser"],
    approvalId: id("apr"),
    approvalKind: "in-app",
    issuedAt: 1_000_000,
    deadlineAt: 1_000_000 + durationMs,
    durationMs,
    endsWithTask: true,
    nonce: session(4),
    alg: "Ed25519",
    kid: "macexec-test",
    signature: Buffer.alloc(64, 1).toString("base64url"),
    ...overrides,
  }
}

function fixture() {
  let wall = 1_000_000
  let mono = 10_000_000_000n
  const clock: ExecutorClock = {
    wallNow: () => wall,
    monotonicNow: () => mono,
  }
  return {
    clock,
    advance(wallMs: number, monoMs = wallMs) {
      wall += wallMs
      mono += BigInt(monoMs) * 1_000_000n
    },
  }
}

afterEach(() => vi.useRealTimers())

describe("Mac executor authoritative grant store", () => {
  it("has no authority before local approval", () => {
    const store = new GrantStore({ clock: fixture().clock, autoStartTimers: false })
    expect(store.getStatus(id("grt"))).toEqual({ ok: false, code: "NO_GRANT" })
    expect(store.resume(id("grt"), SESSION_ONE)).toEqual({ ok: false, code: "NO_GRANT" })
  })

  it("captures deadlines at local approval rather than copying the signed wall deadline", () => {
    const { clock, advance } = fixture()
    advance(30_000)
    const store = new GrantStore({ clock, autoStartTimers: false })
    const approved = store.approve(grant(), SESSION_ONE)
    expect(approved).toMatchObject({
      state: "active",
      wallDeadlineMs: 1_630_000,
      monotonicDeadlineNs: 640_000_000_000n,
      remainingMs: 600_000,
    })
    expect(approved.grant.deadlineAt).toBe(1_600_000)
  })

  it("does not permit caller mutation to widen the authoritative grant", () => {
    const fixtureGrant = grant()
    const store = new GrantStore({ clock: fixture().clock, autoStartTimers: false })
    const snapshot = store.approve(fixtureGrant, SESSION_ONE)
    fixtureGrant.scopes.push("terminal")
    fixtureGrant.lineageRoot[0] = "foreign-run"
    expect(() => snapshot.grant.scopes.push("computer.full")).toThrow()
    expect(store.get(id("grt"))?.grant.scopes).toEqual(["ui.browser"])
    expect(store.get(id("grt"))?.grant.lineageRoot).toEqual(["run-test", "agent-test"])
  })

  it("cannot replace an approved grant to extend its lifetime", () => {
    const store = new GrantStore({ clock: fixture().clock, autoStartTimers: false })
    store.approve(grant(), SESSION_ONE)
    expect(() => store.approve(grant({ durationMs: 1_200_000 }), SESSION_ONE)).toThrow()
    expect(store.get(id("grt"))?.remainingMs).toBe(600_000)
  })

  it.each([
    [120_000, 0],
    [0, 120_000],
  ])("expires when either clock reaches its deadline (%i / %i)", (wall, mono) => {
    const { clock, advance } = fixture()
    const stopped: string[] = []
    const store = new GrantStore({ clock, autoStartTimers: false })
    store.approve(grant({ durationMs: 120_000 }), SESSION_ONE)
    store.registerOwnedWork(id("grt"), {
      id: "process-one",
      kind: "process-group",
      stop: ({ reason }) => { stopped.push(reason) },
    })
    advance(wall, mono)
    expect(store.getStatus(id("grt"))).toEqual({ ok: false, code: "GRANT_EXPIRED" })
    expect(stopped).toEqual(["EXPIRED"])
    expect(store.get(id("grt"))?.endReason).toBe("EXPIRED")
  })

  it("ends and audits a backward wall-clock jump while still within the deadline", () => {
    const { clock, advance } = fixture()
    const events: GrantLifecycleAudit[] = []
    const store = new GrantStore({ clock, autoStartTimers: false, audit: (event) => { events.push(event) } })
    store.approve(grant(), SESSION_ONE)
    advance(-6_000, 0)
    expect(store.getStatus(id("grt"))).toEqual({ ok: false, code: "CLOCK_INCONSISTENT" })
    expect(events.at(-1)).toMatchObject({ event: "grant.ended", endReason: "CLOCK_INCONSISTENT" })
  })

  it("stops admission immediately on disconnect and stops owned work at the original grace boundary", () => {
    const { clock, advance } = fixture()
    const stopped: string[] = []
    const store = new GrantStore({ clock, autoStartTimers: false })
    store.approve(grant(), SESSION_ONE)
    store.registerOwnedWork(id("grt"), { id: "screen", kind: "stream", stop: ({ reason }) => { stopped.push(reason) } })
    advance(10_000)
    store.socketClosed(SESSION_ONE)
    expect(store.getStatus(id("grt"))).toEqual({ ok: false, code: "GRANT_SUSPENDED" })
    expect(stopped).toEqual([])
    advance(9_999)
    store.tick()
    expect(stopped).toEqual([])
    advance(1)
    store.tick()
    expect(stopped).toEqual(["SUSPENDED"])
    store.tick()
    expect(stopped).toEqual(["SUSPENDED"])
  })

  it("stops immediately when the server sent close", () => {
    const stopped: string[] = []
    const store = new GrantStore({ clock: fixture().clock, autoStartTimers: false })
    store.approve(grant(), SESSION_ONE)
    store.registerOwnedWork(id("grt"), { id: "ui", kind: "ui-session", stop: ({ reason }) => { stopped.push(reason) } })
    store.socketClosed(SESSION_ONE, { serverInitiated: true })
    expect(stopped).toEqual(["SUSPENDED"])
  })

  it("heartbeat grace uses authenticated frames and expires at exactly 20 seconds", () => {
    const { clock, advance } = fixture()
    const store = new GrantStore({ clock, autoStartTimers: false })
    store.approve(grant(), SESSION_ONE)
    advance(15_000)
    store.authenticatedFrame("unrecognised-session")
    store.authenticatedFrame(SESSION_ONE)
    advance(19_999)
    store.tick()
    expect(store.get(id("grt"))?.state).toBe("active")
    advance(1)
    store.tick()
    expect(store.get(id("grt"))?.state).toBe("suspended")
  })

  it("requires a fresh session and stops old work before resuming, with no queued replay", () => {
    const { clock, advance } = fixture()
    const stopped: string[] = []
    const store = new GrantStore({ clock, autoStartTimers: false })
    store.approve(grant(), SESSION_ONE)
    store.registerOwnedWork(id("grt"), { id: "old-command", kind: "process-group", stop: ({ reason }) => { stopped.push(reason) } })
    store.socketClosed(SESSION_ONE)
    expect(store.resume(id("grt"), SESSION_ONE)).toEqual({ ok: false, code: "STALE_SESSION" })
    advance(5_000)
    expect(store.resume(id("grt"), SESSION_TWO).ok).toBe(true)
    expect(stopped).toEqual(["SUSPENDED"])
    expect(store.get(id("grt"))).toMatchObject({ state: "active", sessionId: SESSION_TWO, ownedWorkCount: 0, suspendedMs: 5_000 })
    store.socketClosed(SESSION_TWO)
    expect(store.resume(id("grt"), SESSION_ONE)).toEqual({ ok: false, code: "STALE_SESSION" })
  })

  it("resets sequence space on resume while retaining command ids across sessions", () => {
    const store = new GrantStore({ clock: fixture().clock, autoStartTimers: false })
    store.approve(grant(), SESSION_ONE)
    const command = {
      commandId: id("cmd"), grantId: id("grt"), sessionId: SESSION_ONE,
      sequence: 8, issuedAt: 1_000_000, expiresAt: 1_010_000,
    }
    expect(store.acceptCommandReplay(command)).toEqual({ ok: true })
    store.socketClosed(SESSION_ONE)
    store.resume(id("grt"), SESSION_TWO)
    expect(store.get(id("grt"))?.sequenceHigh).toBe(0)
    expect(store.get(id("grt"))?.seenCommandCount).toBe(1)
    expect(store.acceptCommandReplay({ ...command, sessionId: SESSION_TWO, sequence: 1 })).toEqual({ ok: false, code: "REPLAY_REJECTED" })
    expect(store.checkCommandReplay({ ...command, commandId: id("cmd", 2) })).toEqual({ ok: false, code: "STALE_SESSION" })
    expect(store.acceptCommandReplay({ ...command, commandId: id("cmd", 2), sessionId: SESSION_TWO, sequence: 1 })).toEqual({ ok: true })
    expect(store.get(id("grt"))?.sequenceHigh).toBe(1)
  })

  it("cannot resurrect a grant revoked synchronously by an old-work cleanup callback", () => {
    const store = new GrantStore({ clock: fixture().clock, autoStartTimers: false })
    store.approve(grant(), SESSION_ONE)
    store.registerOwnedWork(id("grt"), {
      id: "reentrant-stop", kind: "process-group",
      stop: () => { store.revoke(id("grt")) },
    })
    store.socketClosed(SESSION_ONE)
    expect(store.resume(id("grt"), SESSION_TWO)).toEqual({ ok: false, code: "GRANT_REVOKED" })
    expect(store.getStatus(id("grt"))).toEqual({ ok: false, code: "GRANT_REVOKED" })
  })

  it("does not return resume success if a lifecycle observer synchronously revokes access", () => {
    const store = new GrantStore({
      clock: fixture().clock,
      autoStartTimers: false,
      audit: (event) => {
        if (event.event === "grant.resumed") store.revoke(event.grantId)
      },
    })
    store.approve(grant(), SESSION_ONE)
    store.socketClosed(SESSION_ONE)
    expect(store.resume(id("grt"), SESSION_TWO)).toEqual({ ok: false, code: "GRANT_REVOKED" })
    expect(store.get(id("grt"))?.state).toBe("ended")
  })

  it("does not run stale suspension cleanup against new work after an observer resumes", () => {
    const stopped: string[] = []
    const store = new GrantStore({
      clock: fixture().clock,
      autoStartTimers: false,
      audit: (event) => {
        if (event.event === "grant.suspended") {
          store.resume(event.grantId, SESSION_TWO)
          store.registerOwnedWork(event.grantId, {
            id: "new-work", kind: "stream", stop: () => { stopped.push("new-work") },
          })
        }
      },
    })
    store.approve(grant(), SESSION_ONE)
    store.registerOwnedWork(id("grt"), { id: "old-work", kind: "stream", stop: () => { stopped.push("old-work") } })
    store.socketClosed(SESSION_ONE, { serverInitiated: true })
    expect(stopped).toEqual(["old-work"])
    expect(store.get(id("grt"))).toMatchObject({ state: "active", sessionId: SESSION_TWO, ownedWorkCount: 1 })
    store.close()
  })

  it("a late authenticated frame cannot erase an elapsed heartbeat grace period", () => {
    const { clock, advance } = fixture()
    const store = new GrantStore({ clock, autoStartTimers: false })
    store.approve(grant(), SESSION_ONE)
    advance(20_001)
    store.authenticatedFrame(SESSION_ONE)
    expect(store.getStatus(id("grt"))).toEqual({ ok: false, code: "GRANT_SUSPENDED" })
    expect(store.resume(id("grt"), SESSION_ONE)).toEqual({ ok: false, code: "STALE_SESSION" })
  })

  it("rechecks deadlines after synchronous cleanup before opening a fresh session", () => {
    const { clock, advance } = fixture()
    const store = new GrantStore({ clock, autoStartTimers: false })
    store.approve(grant({ durationMs: 5_000 }), SESSION_ONE)
    store.registerOwnedWork(id("grt"), {
      id: "slow-stop", kind: "process-group", stop: () => { advance(5_000) },
    })
    store.socketClosed(SESSION_ONE)
    expect(store.resume(id("grt"), SESSION_TWO)).toEqual({ ok: false, code: "GRANT_EXPIRED" })
  })

  it("counts separate outages cumulatively and ends exactly at the five-minute cap", () => {
    const { clock, advance } = fixture()
    const store = new GrantStore({ clock, autoStartTimers: false })
    store.approve(grant({ durationMs: 1_200_000 }), SESSION_ONE)
    store.socketClosed(SESSION_ONE)
    advance(180_000)
    expect(store.resume(id("grt"), SESSION_TWO).ok).toBe(true)
    store.socketClosed(SESSION_TWO)
    advance(119_999)
    store.tick()
    expect(store.get(id("grt"))).toMatchObject({ state: "suspended", suspendedMs: 299_999 })
    advance(1)
    expect(store.resume(id("grt"), SESSION_THREE)).toEqual({ ok: false, code: "NO_GRANT" })
    expect(store.get(id("grt"))?.endReason).toBe("DISCONNECTED")
  })

  it("keeps a waking grant suspended until a fresh session explicitly resumes it", () => {
    const store = new GrantStore({ clock: fixture().clock, autoStartTimers: false })
    store.approve(grant(), SESSION_ONE)
    const stopped: string[] = []
    store.registerOwnedWork(id("grt"), { id: "keys", kind: "ui-session", stop: ({ reason }) => { stopped.push(reason) } })
    store.suspendForSleep()
    store.wake()
    expect(store.getStatus(id("grt"))).toEqual({ ok: false, code: "GRANT_SUSPENDED" })
    expect(stopped).toEqual(["SUSPENDED"])
    expect(store.resume(id("grt"), SESSION_TWO).ok).toBe(true)
  })

  it("revokes locally while offline and calls every cleanup independently", async () => {
    const { clock } = fixture()
    const stopped: string[] = []
    const reports: OwnedWorkStopReport[] = []
    const events: GrantLifecycleAudit[] = []
    const store = new GrantStore({
      clock,
      autoStartTimers: false,
      audit: (event) => { events.push(event) },
      onCleanup: (report) => { reports.push(report) },
      onEnded: () => { throw new Error("socket closed") },
    })
    store.approve(grant(), SESSION_ONE)
    store.registerOwnedWork(id("grt"), { id: "throwing", kind: "process-group", stop: () => { throw new Error("kill failed") } })
    store.registerOwnedWork(id("grt"), { id: "rejecting", kind: "transfer", stop: async () => { throw new Error("abort failed") } })
    store.registerOwnedWork(id("grt"), { id: "healthy", kind: "ui-session", stop: ({ reason }) => { stopped.push(reason) } })
    store.socketClosed(SESSION_ONE)
    expect(() => store.revoke(id("grt"))).not.toThrow()
    expect(store.getStatus(id("grt"))).toEqual({ ok: false, code: "GRANT_REVOKED" })
    expect(stopped).toEqual(["REVOKED"])
    await store.whenIdle()
    expect(reports.filter((report) => report.outcome === "UNCANCELLABLE").map((report) => report.workId).sort()).toEqual(["rejecting", "throwing"])
    expect(events.at(-1)).toMatchObject({ event: "grant.ended", endReason: "REVOKED" })
    expect(store.get(id("grt"))?.ownedWorkCount).toBe(0)
    store.revoke(id("grt"))
    expect(stopped).toEqual(["REVOKED"])
  })

  it("reports explicitly uncancellable OS-owned work with its identity", async () => {
    const reports: OwnedWorkStopReport[] = []
    const store = new GrantStore({ clock: fixture().clock, autoStartTimers: false, onCleanup: (report) => { reports.push(report) } })
    store.approve(grant(), SESSION_ONE)
    store.registerOwnedWork(id("grt"), {
      id: "installer",
      kind: "os-owned",
      stop: () => ({ outcome: "UNCANCELLABLE", identity: "Installer.app" }),
    })
    store.end(id("grt"), "EXPIRED")
    await store.whenIdle()
    expect(reports).toEqual([{ grantId: id("grt"), workId: "installer", kind: "os-owned", reason: "EXPIRED", outcome: "UNCANCELLABLE", identity: "Installer.app" }])
  })

  it("does not silently classify OS handed-off work as aborted", async () => {
    const reports: OwnedWorkStopReport[] = []
    const store = new GrantStore({ clock: fixture().clock, autoStartTimers: false, onCleanup: (report) => { reports.push(report) } })
    store.approve(grant(), SESSION_ONE)
    store.registerOwnedWork(id("grt"), { id: "Installer.app", kind: "os-owned", stop: () => undefined })
    store.revoke(id("grt"))
    await store.whenIdle()
    expect(reports[0]).toMatchObject({ outcome: "UNCANCELLABLE", identity: "Installer.app" })
  })

  it("rejects registration on a suspended grant and unregistering prevents later stop", () => {
    const stopped: string[] = []
    const store = new GrantStore({ clock: fixture().clock, autoStartTimers: false })
    store.approve(grant(), SESSION_ONE)
    const unregister = store.registerOwnedWork(id("grt"), { id: "finished", kind: "transfer", stop: () => { stopped.push("stopped") } })
    unregister()
    store.socketClosed(SESSION_ONE)
    expect(() => store.registerOwnedWork(id("grt"), { id: "late", kind: "transfer", stop: () => undefined })).toThrow()
    store.revoke(id("grt"))
    expect(stopped).toEqual([])
  })

  it("task completion requires the matching run and respects endsWithTask", () => {
    const store = new GrantStore({ clock: fixture().clock, autoStartTimers: false })
    store.approve(grant(), SESSION_ONE)
    store.approve(grant({ grantId: id("grt", 2), endsWithTask: false }), SESSION_ONE)
    expect(store.taskCompleted(id("grt"), "foreign-run")).toEqual({ ok: false, code: "WRONG_TASK" })
    expect(store.get(id("grt"))?.state).toBe("active")
    store.taskCompleted(id("grt"), "run-test")
    expect(store.getStatus(id("grt"))).toEqual({ ok: false, code: "GRANT_COMPLETED" })
    store.taskCompleted(id("grt", 2), "run-test")
    expect(store.get(id("grt", 2))?.state).toBe("active")
  })

  it("persists tombstones only and restores no authority after restart", async () => {
    let saved: readonly GrantTombstone[] = []
    const tombstones = {
      load: () => saved,
      save: (records: readonly GrantTombstone[]) => { saved = records },
    }
    const store = new GrantStore({ clock: fixture().clock, autoStartTimers: false, tombstones })
    store.approve(grant(), SESSION_ONE)
    store.close()
    await store.whenIdle()
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ grantId: id("grt"), endReason: "RESTART" })
    expect(saved[0]).not.toHaveProperty("scopes")
    const restarted = new GrantStore({ clock: fixture().clock, autoStartTimers: false, tombstones })
    expect(restarted.getStatus(id("grt"))).toEqual({ ok: false, code: "NO_GRANT" })
    expect(restarted.listTombstones()).toEqual(saved)
    expect(() => restarted.approve(grant(), SESSION_TWO)).toThrow()
  })

  it("does not let a failing tombstone sink prevent local Stop", async () => {
    const stopped: string[] = []
    const errors: unknown[] = []
    const store = new GrantStore({
      clock: fixture().clock,
      autoStartTimers: false,
      tombstones: { load: () => [], save: () => { throw new Error("disk full") } },
      onError: (error) => { errors.push(error) },
    })
    store.approve(grant(), SESSION_ONE)
    store.registerOwnedWork(id("grt"), { id: "pg", kind: "process-group", stop: () => { stopped.push("stopped") } })
    store.revoke(id("grt"))
    await store.whenIdle()
    expect(stopped).toEqual(["stopped"])
    expect(store.getStatus(id("grt"))).toEqual({ ok: false, code: "GRANT_REVOKED" })
    expect(errors).toHaveLength(1)
  })

  it("uses an earlier-deadline timeout plus a one-second clock check and stops its timers on close", () => {
    vi.useFakeTimers()
    let mono = 0n
    vi.setSystemTime(1_000_000)
    const clock = createExecutorClock({ monotonicNow: () => mono })
    const stopped: string[] = []
    const store = new GrantStore({ clock })
    store.approve(grant({ durationMs: 1_500 }), SESSION_ONE)
    store.registerOwnedWork(id("grt"), { id: "pg", kind: "process-group", stop: () => { stopped.push("stopped") } })
    mono = 1_000_000_000n
    vi.advanceTimersByTime(1_000)
    expect(stopped).toEqual([])
    mono = 1_500_000_000n
    vi.advanceTimersByTime(500)
    expect(stopped).toEqual(["stopped"])
    expect(store.get(id("grt"))?.endReason).toBe("EXPIRED")
    expect(vi.getTimerCount()).toBe(0)
    store.close()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("the one-second check catches a wall jump even before the deadline timeout", () => {
    vi.useFakeTimers()
    let mono = 0n
    vi.setSystemTime(1_000_000)
    const store = new GrantStore({ clock: createExecutorClock({ monotonicNow: () => mono }) })
    store.approve(grant(), SESSION_ONE)
    vi.setSystemTime(990_000)
    mono = 1_000_000_000n
    vi.advanceTimersByTime(1_000)
    expect(store.getStatus(id("grt"))).toEqual({ ok: false, code: "CLOCK_INCONSISTENT" })
    expect(vi.getTimerCount()).toBe(0)
  })
})
