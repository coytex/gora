/**
 * Heavy-job slots: one FIFO queue every task on this server shares, sized by free memory and CPU.
 *
 * Why: six parallel tasks each start Docker stacks, e2e suites and builds; with no shared queue they fight for RAM, runs
 * get killed (OOM) and an orchestrator checks `docker ps` / `free` / `nproc` by hand. A task that is about to run
 * something heavy takes a slot first (`gora-slot run -- <command>` in a shell, or the `heavy_slot` tool) and gives it back
 * when done.
 *
 * State is plain files in one folder (default `$GORA_PROFILE/slots`), guarded by a lock folder, so the CLI (a separate
 * process), the tool (inside the server) and a server restart all see the same queue. A ticket is dropped when its holder
 * is gone: the process it names (pid + start time) died, or its lease ran out, or a waiting ticket stopped being polled.
 * Order is strict FIFO: a big job at the head is never overtaken by a small one behind it.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomBytes } from "node:crypto"
import { readCpu, readMemory, type CpuStatus, type MemoryStatus } from "./cgroup"

export interface Ticket {
  id: string
  /** Strictly increasing: the queue order. */
  seq: number
  label: string
  /** Who asked (a chat id for the tool, empty for the CLI): used to release everything of a finished task. */
  owner: string
  memMb: number
  state: "waiting" | "held"
  /** The process whose life the ticket follows (CLI), or 0 for a lease-only ticket (tool). */
  pid: number
  startTicks: number
  createdAt: number
  heartbeatAt: number
  grantedAt: number
  /** Lease end for a ticket without a pid (held). */
  leaseUntil: number
  /** How many times a lease-only ticket was renewed (capped). */
  renewals?: number
}

export interface SlotLimits {
  maxSlots: number
  /** Memory kept free for everything that is not a slot job. */
  reserveMb: number
  /** No new grant while load1 is above cores * this, unless nothing is held. */
  loadFactor: number
}

export interface Resources {
  memory: MemoryStatus
  cpu: CpuStatus
}

export interface SlotDeps {
  dir: string
  now(): number
  resources(): Resources
  alive(pid: number, startTicks: number): boolean
  limits(resources: Resources): SlotLimits
}

export const WAITING_TTL_MS = 120_000
/** A tool owner's waiting ticket dies with its task (releaseOwner), so it may idle longer between polls. */
export const OWNER_WAITING_TTL_MS = 15 * 60_000
export const DEFAULT_LEASE_MS = 45 * 60_000
/** A fresh grant has not shown its memory yet: it is counted on top for this long. */
export const RAMP_UP_MS = 90_000
export const DEFAULT_MEM_MB = 4096
/** A process-bound (CLI) slot is released after this long even if the process lives on. */
export const MAX_PID_HOLD_MS = 2 * 60 * 60_000
/** A lease-only (tool) slot can be renewed this many times (about 6 hours in all). */
export const MAX_RENEWALS = 7
export const MAX_TICKETS_PER_OWNER = 3
export const MAX_TICKETS_TOTAL = 64

export function startTicksOf(pid: number): number {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
    return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]) || 0
  } catch {
    return 0
  }
}

export function pidAlive(pid: number, startTicks: number): boolean {
  try {
    process.kill(pid, 0)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") return false
  }
  const now = startTicksOf(pid)
  return startTicks === 0 || now === 0 || now === startTicks
}

export function defaultSlotDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.GORA_SLOTS_DIR) return env.GORA_SLOTS_DIR
  return env.GORA_PROFILE ? join(env.GORA_PROFILE, "slots") : join(tmpdir(), "gora-slots")
}

export function defaultLimits(resources: Resources, env: NodeJS.ProcessEnv = process.env): SlotLimits {
  const fromEnv = Number(env.GORA_HEAVY_SLOTS)
  const maxSlots = Number.isInteger(fromEnv) && fromEnv > 0 ? fromEnv : Math.max(2, Math.min(6, Math.floor(resources.cpu.cores / 6)))
  return { maxSlots, reserveMb: Math.max(4096, Math.round(resources.memory.totalMb * 0.1)), loadFactor: 1.5 }
}

export function createSlotDeps(overrides: Partial<SlotDeps> = {}): SlotDeps {
  return {
    dir: defaultSlotDir(),
    now: Date.now,
    resources: () => ({ memory: readMemory(), cpu: readCpu() }),
    alive: pidAlive,
    limits: (resources) => defaultLimits(resources),
    ...overrides,
  }
}

/** Parse "4g", "512m", "2048" (MB) to megabytes. null when unreadable. */
export function parseMemory(text: string | undefined | null): number | null {
  const match = /^\s*(\d+(?:\.\d+)?)\s*([mg]b?)?\s*$/i.exec(text ?? "")
  if (!match) return null
  const value = Number(match[1]) * (match[2]?.toLowerCase().startsWith("g") ? 1024 : 1)
  return value > 0 ? Math.round(value) : null
}

// ---- locking and files -------------------------------------------------------------------------------------------

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function withLock<T>(deps: SlotDeps, job: () => T): T {
  mkdirSync(deps.dir, { recursive: true, mode: 0o770 })
  const lock = join(deps.dir, ".lock")
  const deadline = Date.now() + 10_000
  for (;;) {
    try {
      mkdirSync(lock)
      break
    } catch {
      try {
        if (Date.now() - statSync(lock).mtimeMs > 15_000) rmSync(lock, { recursive: true, force: true })
      } catch { /* raced */ }
      if (Date.now() > deadline) throw new Error("slot queue is locked")
      sleepSync(25)
    }
  }
  try {
    return job()
  } finally {
    try { rmSync(lock, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

function readTickets(deps: SlotDeps): Ticket[] {
  let names: string[] = []
  try { names = readdirSync(deps.dir) } catch { return [] }
  const tickets: Ticket[] = []
  for (const name of names) {
    if (!name.startsWith("t-") || !name.endsWith(".json")) continue
    try {
      const ticket = JSON.parse(readFileSync(join(deps.dir, name), "utf8")) as Ticket
      if (ticket && typeof ticket.id === "string" && typeof ticket.seq === "number") tickets.push(ticket)
    } catch { /* half-written or corrupt: ignored */ }
  }
  return tickets.sort((a, b) => a.seq - b.seq)
}

const fileOf = (deps: SlotDeps, id: string): string => join(deps.dir, `t-${id}.json`)

function writeTicket(deps: SlotDeps, ticket: Ticket): void {
  const target = fileOf(deps, ticket.id)
  const temp = `${target}.${process.pid}.tmp`
  writeFileSync(temp, JSON.stringify(ticket), { mode: 0o660 })
  renameSync(temp, target)
}

function dropTicket(deps: SlotDeps, id: string): void {
  try { unlinkSync(fileOf(deps, id)) } catch { /* gone */ }
}

function isLive(deps: SlotDeps, ticket: Ticket, now: number): boolean {
  if (ticket.pid > 0 && !deps.alive(ticket.pid, ticket.startTicks)) return false
  if (ticket.state === "held") return ticket.pid > 0 ? now - ticket.grantedAt < MAX_PID_HOLD_MS : ticket.leaseUntil > now
  return now - ticket.heartbeatAt < (ticket.owner ? OWNER_WAITING_TTL_MS : WAITING_TTL_MS)
}

/**
 * Pure admission: which waiting tickets get a slot now. Strict FIFO: the first one that does not fit stops the scan.
 * With nothing held the head always runs (an oversized request must not wait forever for memory that cannot come).
 */
export function admit(tickets: Ticket[], now: number, resources: Resources, limits: SlotLimits): string[] {
  const held = tickets.filter((ticket) => ticket.state === "held")
  let slots = held.length
  let rampMb = held.filter((ticket) => now - ticket.grantedAt < RAMP_UP_MS).reduce((sum, ticket) => sum + ticket.memMb, 0)
  const granted: string[] = []
  for (const ticket of tickets) {
    if (ticket.state !== "waiting") continue
    const nothingHeld = slots === 0
    const fitsSlots = slots < limits.maxSlots
    const fitsMemory = resources.memory.availableMb - limits.reserveMb - rampMb >= ticket.memMb
    const fitsLoad = resources.cpu.load1 <= resources.cpu.cores * limits.loadFactor
    if (!nothingHeld && !(fitsSlots && fitsMemory && fitsLoad)) break
    granted.push(ticket.id)
    slots += 1
    rampMb += ticket.memMb
  }
  return granted
}

/** Under the lock: drop dead tickets, grant what fits. Returns the live tickets after the pass. */
function advance(deps: SlotDeps): Ticket[] {
  const now = deps.now()
  let tickets = readTickets(deps)
  for (const ticket of tickets) if (!isLive(deps, ticket, now)) dropTicket(deps, ticket.id)
  tickets = tickets.filter((ticket) => isLive(deps, ticket, now))
  const resources = deps.resources()
  for (const id of admit(tickets, now, resources, deps.limits(resources))) {
    const ticket = tickets.find((entry) => entry.id === id)!
    ticket.state = "held"
    ticket.grantedAt = now
    if (ticket.pid === 0 && !ticket.leaseUntil) ticket.leaseUntil = now + DEFAULT_LEASE_MS
    writeTicket(deps, ticket)
  }
  return tickets
}

// ---- public API --------------------------------------------------------------------------------------------------

export interface EnqueueOptions {
  label?: string
  owner?: string
  memMb?: number
  pid?: number
  leaseMs?: number
}

export interface SlotView {
  id: string
  state: "waiting" | "held"
  /** 1 = next in line (waiting only). */
  position: number | null
  label: string
  owner: string
  memMb: number
  ageSeconds: number
  leaseSeconds: number | null
}

const view = (ticket: Ticket, position: number | null, now: number): SlotView => ({
  id: ticket.id,
  state: ticket.state,
  position,
  label: ticket.label,
  owner: ticket.owner,
  memMb: ticket.memMb,
  ageSeconds: Math.round((now - (ticket.state === "held" ? ticket.grantedAt : ticket.createdAt)) / 1000),
  leaseSeconds: ticket.pid === 0 && ticket.state === "held" ? Math.max(0, Math.round((ticket.leaseUntil - now) / 1000)) : null,
})

function pollLocked(deps: SlotDeps, id: string): SlotView | null {
  const now = deps.now()
  const tickets = advance(deps)
  const ticket = tickets.find((entry) => entry.id === id)
  if (!ticket) return null
  if (ticket.state === "waiting") {
    ticket.heartbeatAt = now
    writeTicket(deps, ticket)
  }
  const position = ticket.state === "waiting" ? tickets.filter((entry) => entry.state === "waiting" && entry.seq <= ticket.seq).length : null
  return view(ticket, position, now)
}

/** Join the queue (or find the existing ticket of the same owner and label) and run one admission pass. */
export function enqueue(deps: SlotDeps, options: EnqueueOptions = {}): SlotView {
  return withLock(deps, () => {
    const now = deps.now()
    const label = (options.label ?? "").slice(0, 80)
    const owner = options.owner ?? ""
    if (owner) {
      const existing = readTickets(deps).find((ticket) => ticket.owner === owner && ticket.label === label && ticket.state === "waiting" && isLive(deps, ticket, now))
      if (existing) return pollLocked(deps, existing.id)!
    }
    const live = readTickets(deps).filter((entry) => isLive(deps, entry, now))
    if (live.length >= MAX_TICKETS_TOTAL) throw new Error("The heavy-job queue is full; try again later.")
    if (owner && live.filter((entry) => entry.owner === owner).length >= MAX_TICKETS_PER_OWNER) {
      throw new Error(`This task already holds or waits for ${MAX_TICKETS_PER_OWNER} heavy slots; release one first.`)
    }
    const pid = options.pid ?? 0
    const resources = deps.resources()
    // Never ask for more than the machine can ever give: an oversized request would block the queue behind it.
    const memCap = Math.max(256, resources.memory.totalMb - deps.limits(resources).reserveMb)
    const ticket: Ticket = {
      id: randomBytes(5).toString("hex"),
      seq: now * 1000 + Math.floor(Math.random() * 1000),
      label,
      owner,
      memMb: Math.min(memCap, Math.max(256, Math.round(options.memMb ?? DEFAULT_MEM_MB))),
      state: "waiting",
      pid,
      startTicks: pid > 0 ? startTicksOf(pid) : 0,
      createdAt: now,
      heartbeatAt: now,
      grantedAt: 0,
      leaseUntil: options.leaseMs && pid === 0 ? now + options.leaseMs : 0,
    }
    writeTicket(deps, ticket)
    return pollLocked(deps, ticket.id)!
  })
}

/** One admission pass and the ticket's place. null when the ticket is gone (expired or released). */
export function poll(deps: SlotDeps, id: string): SlotView | null {
  return withLock(deps, () => pollLocked(deps, id))
}

/** `owner` given: only that owner's ticket is released (a tool call); the CLI releases by pid and passes none. */
export function release(deps: SlotDeps, id: string, owner?: string): boolean {
  return withLock(deps, () => {
    const ticket = readTickets(deps).find((entry) => entry.id === id)
    if (!ticket || (owner !== undefined && ticket.owner !== owner)) return false
    const existed = existsSync(fileOf(deps, id))
    dropTicket(deps, id)
    advance(deps)
    return existed
  })
}

/** Release everything an owner holds or waits for (a task ended). Returns how many tickets went. */
export function releaseOwner(deps: SlotDeps, owner: string): number {
  if (!owner) return 0
  return withLock(deps, () => {
    const mine = readTickets(deps).filter((ticket) => ticket.owner === owner)
    for (const ticket of mine) dropTicket(deps, ticket.id)
    if (mine.length) advance(deps)
    return mine.length
  })
}

export interface QueueSnapshot {
  held: SlotView[]
  waiting: SlotView[]
  limits: SlotLimits
}

/** Does this owner hold a heavy slot right now (a long e2e or build it is running)? Read-only, never throws. */
export function ownerHoldsSlot(deps: SlotDeps, owner: string): boolean {
  if (!owner) return false
  try {
    const now = deps.now()
    return readTickets(deps).some((ticket) => ticket.owner === owner && ticket.state === "held" && isLive(deps, ticket, now))
  } catch {
    return false
  }
}

export function snapshot(deps: SlotDeps): QueueSnapshot {
  return withLock(deps, () => {
    const now = deps.now()
    const tickets = advance(deps)
    const resources = deps.resources()
    return {
      held: tickets.filter((ticket) => ticket.state === "held").map((ticket) => view(ticket, null, now)),
      waiting: tickets.filter((ticket) => ticket.state === "waiting").map((ticket, index) => view(ticket, index + 1, now)),
      limits: deps.limits(resources),
    }
  })
}

export function renewLease(deps: SlotDeps, id: string, leaseMs = DEFAULT_LEASE_MS, owner?: string): boolean {
  return withLock(deps, () => {
    const ticket = readTickets(deps).find((entry) => entry.id === id)
    if (!ticket || ticket.state !== "held" || ticket.pid > 0 || (owner !== undefined && ticket.owner !== owner)) return false
    if ((ticket.renewals ?? 0) >= MAX_RENEWALS) return false
    ticket.renewals = (ticket.renewals ?? 0) + 1
    ticket.leaseUntil = deps.now() + leaseMs
    writeTicket(deps, ticket)
    return true
  })
}
