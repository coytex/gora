/** Local clocks only: neither function may read a server-supplied timestamp. */
export interface ExecutorClock {
  wallNow(): number
  monotonicNow(): bigint
}

export interface ExecutorClockSample {
  readonly wallMs: number
  readonly monotonicNs: bigint
}

export interface GrantDeadline {
  readonly approvedWallMs: number
  readonly approvedMonotonicNs: bigint
  readonly wallDeadlineMs: number
  readonly monotonicDeadlineNs: bigint
}

export type GrantDeadlineCheck =
  | { ok: true; remainingMs: number }
  | {
      ok: false
      code: "GRANT_EXPIRED" | "CLOCK_INCONSISTENT"
      remainingMs: 0
    }

const NS_PER_MS = 1_000_000n
const BACKWARD_DRIFT_MS = 5_000
const FORWARD_DRIFT_MS = 60_000

export function createExecutorClock(
  overrides: Partial<ExecutorClock> = {},
): ExecutorClock {
  return {
    wallNow: overrides.wallNow ?? Date.now,
    monotonicNow: overrides.monotonicNow ?? (() => process.hrtime.bigint()),
  }
}

export function sampleExecutorClock(clock: ExecutorClock): ExecutorClockSample {
  const wallMs = clock.wallNow()
  const monotonicNs = clock.monotonicNow()
  if (
    !Number.isSafeInteger(wallMs) ||
    wallMs < 0 ||
    typeof monotonicNs !== "bigint" ||
    monotonicNs < 0n
  ) {
    throw new RangeError("Invalid executor clock sample")
  }
  return { wallMs, monotonicNs }
}

/** Captured once, at local approval; the signed grant's deadlineAt is informational. */
export function createGrantDeadline(
  clock: ExecutorClock,
  durationMs: number,
): GrantDeadline {
  const sample = sampleExecutorClock(clock)
  if (
    !Number.isSafeInteger(durationMs) ||
    durationMs <= 0 ||
    !Number.isSafeInteger(sample.wallMs + durationMs)
  ) {
    throw new RangeError("Invalid executor grant duration")
  }
  return Object.freeze({
    approvedWallMs: sample.wallMs,
    approvedMonotonicNs: sample.monotonicNs,
    wallDeadlineMs: sample.wallMs + durationMs,
    monotonicDeadlineNs: sample.monotonicNs + BigInt(durationMs) * NS_PER_MS,
  })
}

export function checkGrantDeadline(
  deadline: GrantDeadline,
  clock: ExecutorClock,
): GrantDeadlineCheck {
  let sample: ExecutorClockSample
  try {
    sample = sampleExecutorClock(clock)
  } catch {
    return { ok: false, code: "CLOCK_INCONSISTENT", remainingMs: 0 }
  }
  return checkGrantDeadlineAt(deadline, sample)
}

export function checkGrantDeadlineAt(
  deadline: GrantDeadline,
  sample: ExecutorClockSample,
): GrantDeadlineCheck {
  // Spec T5 requires EXPIRED when either deadline has been reached, even when
  // the other clock paused. Drift is classified only while the grant is live.
  if (
    sample.wallMs >= deadline.wallDeadlineMs ||
    sample.monotonicNs >= deadline.monotonicDeadlineNs
  ) {
    return { ok: false, code: "GRANT_EXPIRED", remainingMs: 0 }
  }
  const monoElapsedNs = sample.monotonicNs - deadline.approvedMonotonicNs
  if (monoElapsedNs < 0n) {
    return { ok: false, code: "CLOCK_INCONSISTENT", remainingMs: 0 }
  }
  const driftMs =
    sample.wallMs - deadline.approvedWallMs - Number(monoElapsedNs) / 1_000_000
  if (driftMs < -BACKWARD_DRIFT_MS || driftMs > FORWARD_DRIFT_MS) {
    return { ok: false, code: "CLOCK_INCONSISTENT", remainingMs: 0 }
  }
  return {
    ok: true,
    remainingMs: Math.min(
      deadline.wallDeadlineMs - sample.wallMs,
      Number(deadline.monotonicDeadlineNs - sample.monotonicNs) / 1_000_000,
    ),
  }
}

/** A stopped clock cannot extend a disconnect grace period or suspension cap. */
export function elapsedExecutorMs(
  since: ExecutorClockSample,
  now: ExecutorClockSample,
): number {
  return Math.max(
    0,
    now.wallMs - since.wallMs,
    Number(now.monotonicNs - since.monotonicNs) / 1_000_000,
  )
}
