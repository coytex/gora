/**
 * Single-instance lease (runtime/lease.ts, migration 0037). better-sqlite3 is
 * built for Electron's ABI, so run this file with Electron's Node:
 *
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs \
 *     run src/main/runtime/__tests__/lease.test.ts
 */
import type Database from "better-sqlite3"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import {
  acquireRuntimeLease,
  LeaseHeldError,
  LeaseLostError,
  readRuntimeLease,
  RUNTIME_LEASE_TTL_MS,
  type AcquireRuntimeLeaseOptions,
} from "../lease"
import type { RuntimeHost } from "../types"

const MIGRATION = readFileSync(join(process.cwd(), "drizzle", "0037_runtime_lease.sql"), "utf8")

type LeaseHost = Pick<RuntimeHost, "instanceId" | "kind">
const hostA: LeaseHost = { instanceId: "instance-a", kind: "node-server" }
const hostB: LeaseHost = { instanceId: "instance-b", kind: "electron" }

describe.skipIf(!process.versions.electron)("runtime lease", () => {
  let Sqlite: typeof Database
  let sqlite: Database.Database
  const T0 = 1_800_000_000_000
  let now = T0

  function options(host: LeaseHost, extra: Partial<AcquireRuntimeLeaseOptions> = {}): AcquireRuntimeLeaseOptions {
    return {
      sqlite,
      host,
      now: () => now,
      hostname: "box",
      pid: 100,
      isPidAlive: () => true,
      ...extra,
    }
  }

  beforeAll(async () => {
    Sqlite = (await import("better-sqlite3")).default
  })

  beforeEach(() => {
    now = T0
    sqlite = new Sqlite(":memory:")
    sqlite.exec(MIGRATION)
  })

  afterEach(() => {
    vi.useRealTimers()
    sqlite.close()
  })

  it("acquires a fresh profile with epoch 1 and records the owner", () => {
    const lease = acquireRuntimeLease(options(hostA))
    expect(lease.epoch).toBe(1)
    expect(lease.ownerInstanceId).toBe("instance-a")
    expect(lease.fenced).toBe(false)
    expect(readRuntimeLease(sqlite)).toEqual({
      ownerInstanceId: "instance-a",
      ownerKind: "node-server",
      hostname: "box",
      pid: 100,
      epoch: 1,
      acquiredAt: T0,
      heartbeatAt: T0,
    })
  })

  it("refuses while another live instance holds the lease", () => {
    acquireRuntimeLease(options(hostA))
    now += 5_000
    let caught: unknown
    try {
      acquireRuntimeLease(options(hostB, { pid: 200 }))
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(LeaseHeldError)
    const held = caught as LeaseHeldError
    expect(held.code).toBe("LEASE_HELD")
    expect(held.holder.ownerInstanceId).toBe("instance-a")
    expect(held.holder.pid).toBe(100)
    expect(held.message).toContain("instance-a")
    // The row is untouched by the refused attempt.
    expect(readRuntimeLease(sqlite)?.epoch).toBe(1)
    expect(readRuntimeLease(sqlite)?.ownerInstanceId).toBe("instance-a")
  })

  it("heartbeats refresh heartbeat_at only for the owner", () => {
    const lease = acquireRuntimeLease(options(hostA))
    now += 10_000
    lease.heartbeat()
    expect(readRuntimeLease(sqlite)?.heartbeatAt).toBe(T0 + 10_000)
    expect(readRuntimeLease(sqlite)?.epoch).toBe(1)
  })

  it("takes over an expired lease, bumps the epoch and fences the old owner", () => {
    const stale = acquireRuntimeLease(options(hostA))
    now += RUNTIME_LEASE_TTL_MS + 1
    const fresh = acquireRuntimeLease(options(hostB, { pid: 200 }))
    expect(fresh.epoch).toBe(2)
    expect(readRuntimeLease(sqlite)).toMatchObject({
      ownerInstanceId: "instance-b",
      ownerKind: "electron",
      pid: 200,
      epoch: 2,
      acquiredAt: T0 + RUNTIME_LEASE_TTL_MS + 1,
    })

    // The previous owner's next heartbeat finds the takeover.
    let caught: unknown
    try {
      stale.heartbeat()
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(LeaseLostError)
    expect((caught as LeaseLostError).code).toBe("LEASE_LOST")
    expect((caught as LeaseLostError).holder?.ownerInstanceId).toBe("instance-b")
    expect(stale.fenced).toBe(true)
    // Fenced for good: it stays lost and release() must not touch the new owner.
    expect(() => stale.heartbeat()).toThrow(LeaseLostError)
    stale.release()
    expect(readRuntimeLease(sqlite)?.heartbeatAt).toBe(T0 + RUNTIME_LEASE_TTL_MS + 1)
    // The new owner is unaffected.
    fresh.heartbeat()
    expect(fresh.fenced).toBe(false)
  })

  it("does not expire a lease whose heartbeat is within the TTL", () => {
    acquireRuntimeLease(options(hostA))
    now += RUNTIME_LEASE_TTL_MS // exactly at the boundary is still fresh
    expect(() => acquireRuntimeLease(options(hostB, { pid: 200 }))).toThrow(LeaseHeldError)
  })

  it("takes over a dead process on the same host before the TTL", () => {
    acquireRuntimeLease(options(hostA))
    now += 1_000
    const lease = acquireRuntimeLease(
      options(hostB, { pid: 200, isPidAlive: (pid) => pid !== 100 }),
    )
    expect(lease.epoch).toBe(2)
    expect(readRuntimeLease(sqlite)?.ownerInstanceId).toBe("instance-b")
  })

  it("keeps a lease held by a live process on the same host, or any process elsewhere", () => {
    acquireRuntimeLease(options(hostA))
    now += 1_000
    // Same host, pid alive.
    expect(() => acquireRuntimeLease(options(hostB, { pid: 200, isPidAlive: () => true }))).toThrow(LeaseHeldError)
    // Other host: liveness cannot be checked, only the TTL counts.
    expect(() =>
      acquireRuntimeLease(options(hostB, { hostname: "elsewhere", pid: 200, isPidAlive: () => false })),
    ).toThrow(LeaseHeldError)
  })

  it("release expires the heartbeat but keeps the epoch monotonic", () => {
    const first = acquireRuntimeLease(options(hostA))
    first.release()
    first.release() // idempotent
    expect(readRuntimeLease(sqlite)).toMatchObject({ ownerInstanceId: "instance-a", epoch: 1, heartbeatAt: 0 })
    // After release, heartbeats are no-ops rather than failures.
    expect(() => first.heartbeat()).not.toThrow()
    expect(readRuntimeLease(sqlite)?.heartbeatAt).toBe(0)

    now += 1
    const second = acquireRuntimeLease(options(hostB, { pid: 200 }))
    expect(second.epoch).toBe(2)
    second.release()
    now += 1
    expect(acquireRuntimeLease(options(hostA)).epoch).toBe(3)
  })

  it("startHeartbeat refreshes periodically and reports a takeover exactly once", () => {
    vi.useFakeTimers()
    const lease = acquireRuntimeLease(options(hostA))
    const onLost = vi.fn()
    const stop = lease.startHeartbeat({ intervalMs: 1_000, onLost })

    now += 1_000
    vi.advanceTimersByTime(1_000)
    expect(readRuntimeLease(sqlite)?.heartbeatAt).toBe(T0 + 1_000)
    expect(onLost).not.toHaveBeenCalled()

    // Someone else takes over (TTL elapsed from their point of view).
    now += RUNTIME_LEASE_TTL_MS + 1
    acquireRuntimeLease(options(hostB, { pid: 200 }))
    vi.advanceTimersByTime(1_000)
    expect(onLost).toHaveBeenCalledTimes(1)
    expect(onLost.mock.calls[0]![0]).toBeInstanceOf(LeaseLostError)
    expect(lease.fenced).toBe(true)

    // The interval was cleared: no further callbacks, and stop() is harmless.
    vi.advanceTimersByTime(10_000)
    expect(onLost).toHaveBeenCalledTimes(1)
    stop()
  })

  it("the table admits a single row", () => {
    acquireRuntimeLease(options(hostA))
    expect(() =>
      sqlite
        .prepare(
          `INSERT INTO runtime_lease (id, owner_instance_id, owner_kind, hostname, pid, epoch, acquired_at, heartbeat_at)
           VALUES (2, 'x', 'node-server', 'box', 1, 1, 0, 0)`,
        )
        .run(),
    ).toThrow(/CHECK constraint failed/)
  })

  it("serializes two connections to the same database file", () => {
    const dir = mkdtempSync(join(tmpdir(), "gora-lease-"))
    const file = join(dir, "agents.db")
    const first = new Sqlite(file)
    const second = new Sqlite(file)
    try {
      first.pragma("journal_mode = WAL")
      first.exec(MIGRATION)
      const lease = acquireRuntimeLease(options(hostA, { sqlite: first }))
      expect(lease.epoch).toBe(1)
      expect(() => acquireRuntimeLease(options(hostB, { sqlite: second, pid: 200 }))).toThrow(LeaseHeldError)
      lease.release()
      expect(acquireRuntimeLease(options(hostB, { sqlite: second, pid: 200 })).epoch).toBe(2)
    } finally {
      first.close()
      second.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
