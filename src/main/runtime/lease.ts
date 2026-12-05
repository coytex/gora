import type Database from "better-sqlite3"
import { hostname as osHostname } from "node:os"
import type { RuntimeHost } from "./types"

/**
 * Single-instance lease on a profile (server-runtime slice S6, plan §3.5).
 *
 * Exactly one runtime may own a profile's database at a time. The owner is
 * recorded in the single-row `runtime_lease` table (migration 0037) together
 * with a monotonically increasing `epoch`: every acquisition bumps it, and
 * later slices stamp it on durable runs as their authority epoch.
 *
 *  - acquire: one BEGIN IMMEDIATE transaction; the row is taken when absent,
 *    when its heartbeat is older than the TTL, or when it names a process on
 *    this host that no longer exists (crash recovery without waiting a TTL).
 *    Otherwise `LeaseHeldError` names the holder and the caller exits.
 *  - heartbeat: refreshes `heartbeat_at` only while the row still names this
 *    instance; when another instance took over, the UPDATE matches nothing,
 *    the lease is fenced and `LeaseLostError` is thrown.
 *  - release: expires the heartbeat but keeps the row (and the epoch), so the
 *    next owner's epoch is strictly greater.
 */

export const RUNTIME_LEASE_TTL_MS = 30_000
export const RUNTIME_LEASE_HEARTBEAT_MS = 10_000

export interface RuntimeLeaseRow {
  ownerInstanceId: string
  ownerKind: string
  hostname: string
  pid: number
  epoch: number
  acquiredAt: number
  heartbeatAt: number
}

/** Another live instance owns the profile. */
export class LeaseHeldError extends Error {
  readonly code = "LEASE_HELD" as const

  constructor(readonly holder: RuntimeLeaseRow) {
    super(
      `Profile is owned by ${holder.ownerKind} instance ${holder.ownerInstanceId} ` +
        `(pid ${holder.pid} on ${holder.hostname}, epoch ${holder.epoch}, ` +
        `heartbeat ${new Date(holder.heartbeatAt).toISOString()})`,
    )
    this.name = "LeaseHeldError"
  }
}

/** The lease this instance held was taken over; it must stop writing. */
export class LeaseLostError extends Error {
  readonly code = "LEASE_LOST" as const

  constructor(
    readonly ownerInstanceId: string,
    readonly holder: RuntimeLeaseRow | null,
  ) {
    super(
      holder
        ? `Runtime lease of ${ownerInstanceId} was taken by ${holder.ownerKind} instance ` +
            `${holder.ownerInstanceId} (epoch ${holder.epoch})`
        : `Runtime lease of ${ownerInstanceId} no longer exists`,
    )
    this.name = "LeaseLostError"
  }
}

export interface AcquireRuntimeLeaseOptions {
  sqlite: Database.Database
  host: Pick<RuntimeHost, "instanceId" | "kind">
  /** Heartbeats older than this are stale. Default 30 s. */
  ttlMs?: number
  /** Injectable clock (epoch ms). */
  now?: () => number
  /** Injectable liveness probe for same-host takeover. */
  isPidAlive?: (pid: number) => boolean
  /** Injectable identity of this process (defaults: os.hostname(), process.pid). */
  hostname?: string
  pid?: number
}

export interface HeartbeatOptions {
  /** Default 10 s. */
  intervalMs?: number
  /** Called once when a heartbeat finds the lease taken over (already fenced). */
  onLost: (error: LeaseLostError) => void
}

export interface RuntimeLease {
  readonly epoch: number
  readonly ownerInstanceId: string
  /** True once a heartbeat found another owner; nothing may be written after that. */
  readonly fenced: boolean
  /** Refresh the heartbeat; throws `LeaseLostError` (and fences) when taken over. */
  heartbeat(): void
  /** Periodic `heartbeat()`; returns the stop function. */
  startHeartbeat(options: HeartbeatOptions): () => void
  /** Give the lease up (idempotent, no-op when fenced). */
  release(): void
}

interface LeaseDbRow {
  owner_instance_id: string
  owner_kind: string
  hostname: string
  pid: number
  epoch: number
  acquired_at: number
  heartbeat_at: number
}

function toRow(db: LeaseDbRow): RuntimeLeaseRow {
  return {
    ownerInstanceId: db.owner_instance_id,
    ownerKind: db.owner_kind,
    hostname: db.hostname,
    pid: db.pid,
    epoch: db.epoch,
    acquiredAt: db.acquired_at,
    heartbeatAt: db.heartbeat_at,
  }
}

function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

/** The current lease row, or null when no runtime has ever owned this profile. */
export function readRuntimeLease(sqlite: Database.Database): RuntimeLeaseRow | null {
  const row = sqlite
    .prepare("SELECT * FROM runtime_lease WHERE id = 1")
    .get() as LeaseDbRow | undefined
  return row ? toRow(row) : null
}

export function acquireRuntimeLease(options: AcquireRuntimeLeaseOptions): RuntimeLease {
  const { sqlite, host } = options
  const ttlMs = options.ttlMs ?? RUNTIME_LEASE_TTL_MS
  const now = options.now ?? (() => Date.now())
  const isPidAlive = options.isPidAlive ?? defaultIsPidAlive
  const selfHostname = options.hostname ?? osHostname()
  const selfPid = options.pid ?? process.pid
  const instanceId = host.instanceId

  const select = sqlite.prepare("SELECT * FROM runtime_lease WHERE id = 1")
  const insert = sqlite.prepare(
    `INSERT INTO runtime_lease
       (id, owner_instance_id, owner_kind, hostname, pid, epoch, acquired_at, heartbeat_at)
     VALUES (1, @ownerInstanceId, @ownerKind, @hostname, @pid, 1, @now, @now)`,
  )
  const takeOver = sqlite.prepare(
    `UPDATE runtime_lease
        SET owner_instance_id = @ownerInstanceId, owner_kind = @ownerKind,
            hostname = @hostname, pid = @pid, epoch = epoch + 1,
            acquired_at = @now, heartbeat_at = @now
      WHERE id = 1`,
  )
  const beat = sqlite.prepare(
    "UPDATE runtime_lease SET heartbeat_at = ? WHERE id = 1 AND owner_instance_id = ?",
  )
  const expire = sqlite.prepare(
    "UPDATE runtime_lease SET heartbeat_at = 0 WHERE id = 1 AND owner_instance_id = ?",
  )

  const identity = {
    ownerInstanceId: instanceId,
    ownerKind: host.kind,
    hostname: selfHostname,
    pid: selfPid,
  }

  const acquire = sqlite.transaction((): number => {
    const at = now()
    const current = select.get() as LeaseDbRow | undefined
    if (!current) {
      insert.run({ ...identity, now: at })
      return 1
    }
    const expired = current.heartbeat_at < at - ttlMs
    const sameHostDead =
      current.hostname === selfHostname &&
      current.pid !== selfPid &&
      !isPidAlive(current.pid)
    if (!expired && !sameHostDead) {
      throw new LeaseHeldError(toRow(current))
    }
    takeOver.run({ ...identity, now: at })
    return current.epoch + 1
  })

  // BEGIN IMMEDIATE: two starters racing on the same file serialize here.
  const epoch = acquire.immediate()

  let fenced = false
  let released = false

  const lease: RuntimeLease = {
    epoch,
    ownerInstanceId: instanceId,
    get fenced() {
      return fenced
    },

    heartbeat() {
      if (fenced) throw new LeaseLostError(instanceId, readRuntimeLease(sqlite))
      if (released) return
      const result = beat.run(now(), instanceId)
      if (result.changes === 0) {
        fenced = true
        throw new LeaseLostError(instanceId, readRuntimeLease(sqlite))
      }
    },

    startHeartbeat({ intervalMs = RUNTIME_LEASE_HEARTBEAT_MS, onLost }) {
      const timer = setInterval(() => {
        try {
          lease.heartbeat()
        } catch (error) {
          if (error instanceof LeaseLostError) {
            clearInterval(timer)
            onLost(error)
            return
          }
          console.error("[lease] Heartbeat failed:", error)
        }
      }, intervalMs)
      timer.unref?.()
      return () => clearInterval(timer)
    },

    release() {
      if (released || fenced) return
      released = true
      try {
        expire.run(instanceId)
      } catch (error) {
        console.error("[lease] Release failed:", error)
      }
    },
  }
  return lease
}
