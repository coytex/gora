import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { admit, enqueue, parseMemory, poll, release, releaseOwner, renewLease, snapshot, OWNER_WAITING_TTL_MS, type Resources, type SlotDeps, type Ticket } from "../slots"

const resources = (availableMb: number, load1 = 1): Resources => ({
  memory: { totalMb: 100_000, availableMb, usedMb: 0, limitMb: 100_000, oomKills: 0 },
  cpu: { cores: 32, load1 },
})
const limits = { maxSlots: 2, reserveMb: 4000, loadFactor: 1.5 }
const ticket = (id: string, seq: number, state: "waiting" | "held", memMb = 4096, grantedAt = 0): Ticket => ({
  id, seq, label: id, owner: "", memMb, state, pid: 0, startTicks: 0, createdAt: 0, heartbeatAt: 0, grantedAt, leaseUntil: 0,
})

function fakeDeps(over: Partial<SlotDeps> & { free?: { mb: number; load: number }; time?: { now: number }; dead?: Set<number> } = {}) {
  const time = over.time ?? { now: 1_000_000 }
  const free = over.free ?? { mb: 50_000, load: 1 }
  const dead = over.dead ?? new Set<number>()
  const deps: SlotDeps = {
    dir: mkdtempSync(join(tmpdir(), "slots-")),
    now: () => time.now,
    resources: () => resources(free.mb, free.load),
    alive: (pid) => !dead.has(pid),
    limits: () => limits,
  }
  return { deps, time, free, dead }
}

describe("admit", () => {
  it("grants in FIFO order up to the slot limit", () => {
    const tickets = [ticket("a", 1, "waiting"), ticket("b", 2, "waiting"), ticket("c", 3, "waiting")]
    expect(admit(tickets, 0, resources(50_000), limits)).toEqual(["a", "b"])
  })
  it("does not let a small job overtake a big one at the head", () => {
    const tickets = [ticket("held", 1, "held", 4096, -1e9), ticket("big", 2, "waiting", 60_000), ticket("small", 3, "waiting", 256)]
    expect(admit(tickets, 0, resources(30_000), limits)).toEqual([])
  })
  it("counts the memory a fresh grant has not used yet", () => {
    const tickets = [ticket("h", 1, "held", 20_000, 0), ticket("w", 2, "waiting", 20_000)]
    expect(admit(tickets, 1000, resources(30_000), limits)).toEqual([]) // 30000 - 4000 - 20000 < 20000
    expect(admit(tickets, 200_000, resources(30_000), limits)).toEqual(["w"]) // ramp-up is over, memory shows in availableMb
  })
  it("lets the head run when nothing is held, however large", () => {
    expect(admit([ticket("huge", 1, "waiting", 90_000)], 0, resources(1000), limits)).toEqual(["huge"])
  })
  it("holds back while the CPU is saturated", () => {
    const tickets = [ticket("h", 1, "held", 1024, -1e9), ticket("w", 2, "waiting", 1024)]
    expect(admit(tickets, 0, resources(50_000, 60), limits)).toEqual([])
  })
})

describe("slot queue on disk", () => {
  it("grants, queues, and hands the slot over on release", () => {
    const { deps } = fakeDeps()
    const a = enqueue(deps, { label: "a", owner: "chat-a" })
    const b = enqueue(deps, { label: "b", owner: "chat-b" })
    const c = enqueue(deps, { label: "c", owner: "chat-c" })
    expect([a.state, b.state, c.state]).toEqual(["held", "held", "waiting"])
    expect(c.position).toBe(1)
    expect(release(deps, a.id)).toBe(true)
    expect(poll(deps, c.id)?.state).toBe("held")
  })
  it("returns the same waiting ticket to the same owner and label, never a held one", () => {
    const { deps, free } = fakeDeps({ free: { mb: 5000, load: 1 } })
    enqueue(deps, { label: "x", owner: "other" })
    const first = enqueue(deps, { label: "e2e", owner: "chat" })
    expect(first.state).toBe("waiting")
    expect(enqueue(deps, { label: "e2e", owner: "chat" }).id).toBe(first.id)
    free.mb = 50_000
    expect(poll(deps, first.id)?.state).toBe("held")
    expect(enqueue(deps, { label: "e2e", owner: "chat" }).id).not.toBe(first.id)
  })
  it("a waiting tool ticket survives a long pause", () => {
    const { deps, time, free } = fakeDeps({ free: { mb: 5000, load: 1 } })
    enqueue(deps, { label: "x", owner: "other" })
    const mine = enqueue(deps, { label: "y", owner: "chat" })
    time.now += 5 * 60_000
    free.mb = 50_000
    expect(poll(deps, mine.id)?.state).toBe("held")
  })
  it("release and renew check the owner", () => {
    const { deps } = fakeDeps()
    const a = enqueue(deps, { label: "a", owner: "chat-a" })
    expect(release(deps, a.id, "chat-b")).toBe(false)
    expect(renewLease(deps, a.id, undefined, "chat-b")).toBe(false)
    expect(renewLease(deps, a.id, undefined, "chat-a")).toBe(true)
    expect(release(deps, a.id, "chat-a")).toBe(true)
  })
  it("frees the slot of a dead process", () => {
    const { deps, dead } = fakeDeps()
    const a = enqueue(deps, { pid: 111 })
    enqueue(deps, { pid: 112 })
    const c = enqueue(deps, { pid: 113 })
    expect(c.state).toBe("waiting")
    dead.add(111)
    expect(poll(deps, c.id)?.state).toBe("held")
    expect(poll(deps, a.id)).toBeNull()
  })
  it("expires a lease and a waiting ticket nobody polls", () => {
    const { deps, time } = fakeDeps()
    const lease = enqueue(deps, { owner: "o", label: "x", leaseMs: 1000 })
    expect(lease.state).toBe("held")
    time.now += 5000
    expect(snapshot(deps).held).toHaveLength(0)
    const { deps: busy, time: busyTime, free } = fakeDeps({ free: { mb: 50_000, load: 1 } })
    enqueue(busy, { owner: "1" })
    enqueue(busy, { owner: "2" })
    const waiting = enqueue(busy, { owner: "3" })
    expect(waiting.state).toBe("waiting")
    free.mb = 50_000
    busyTime.now += OWNER_WAITING_TTL_MS + 1
    expect(poll(busy, waiting.id)).toBeNull()
  })
  it("releases everything of a finished owner and renews leases", () => {
    const { deps } = fakeDeps()
    const a = enqueue(deps, { owner: "task-chat", label: "1" })
    enqueue(deps, { owner: "task-chat", label: "2" })
    enqueue(deps, { owner: "other" })
    expect(renewLease(deps, a.id)).toBe(true)
    expect(releaseOwner(deps, "task-chat")).toBe(2)
    expect(snapshot(deps).held.map((slot) => slot.owner)).toEqual(["other"])
  })
})

describe("parseMemory", () => {
  it("reads sizes", () => {
    expect(parseMemory("6g")).toBe(6144)
    expect(parseMemory("512m")).toBe(512)
    expect(parseMemory("2048")).toBe(2048)
    expect(parseMemory("lots")).toBeNull()
  })
})

describe("abuse limits", () => {
  it("clamps an oversized memory request to what the machine can give", () => {
    const { deps } = fakeDeps()
    const view = enqueue(deps, { label: "huge", memMb: 500_000, owner: "o" })
    expect(view.memMb).toBe(100_000 - limits.reserveMb)
  })
  it("caps the tickets of one owner", () => {
    const { deps } = fakeDeps()
    for (const label of ["a", "b", "c"]) enqueue(deps, { label, owner: "o", memMb: 256 })
    expect(() => enqueue(deps, { label: "d", owner: "o", memMb: 256 })).toThrow(/already holds or waits/)
    expect(() => enqueue(deps, { label: "d", owner: "other", memMb: 256 })).not.toThrow()
  })
  it("stops renewing a lease after the renewal cap", () => {
    const { deps } = fakeDeps()
    const view = enqueue(deps, { label: "r", owner: "o", memMb: 256 })
    let renewed = 0
    while (renewLease(deps, view.id, undefined, "o") && renewed < 20) renewed += 1
    expect(renewed).toBe(7)
  })
  it("releases a process-bound slot after the maximum hold time even if the process lives", () => {
    const { deps, time } = fakeDeps()
    const view = enqueue(deps, { label: "cli", pid: 4242, memMb: 256 })
    expect(view.state).toBe("held")
    time.now += 2 * 60 * 60_000 + 1000
    expect(snapshot(deps).held).toHaveLength(0)
  })
})
