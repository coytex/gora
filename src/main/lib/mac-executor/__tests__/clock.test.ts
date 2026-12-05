import { describe, expect, it } from "vitest"
import {
  checkGrantDeadline,
  createExecutorClock,
  createGrantDeadline,
  type ExecutorClock,
} from "../clock"

function fixture() {
  let wall = 1_000_000
  let mono = 1_000_000_000n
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

describe("executor dual clock", () => {
  it("computes both deadlines from the local approval sample", () => {
    const { clock, advance } = fixture()
    const deadline = createGrantDeadline(clock, 120_000)
    expect(deadline).toEqual({
      approvedWallMs: 1_000_000,
      approvedMonotonicNs: 1_000_000_000n,
      wallDeadlineMs: 1_120_000,
      monotonicDeadlineNs: 121_000_000_000n,
    })
    advance(10_000)
    expect(checkGrantDeadline(deadline, clock)).toEqual({
      ok: true,
      remainingMs: 110_000,
    })
  })

  it.each([
    [120_000, 0],
    [0, 120_000],
    [120_000, 120_000],
  ])("expires at either exact deadline (wall %i, monotonic %i)", (wall, mono) => {
    const { clock, advance } = fixture()
    const deadline = createGrantDeadline(clock, 120_000)
    advance(wall, mono)
    expect(checkGrantDeadline(deadline, clock)).toEqual({
      ok: false,
      code: "GRANT_EXPIRED",
      remainingMs: 0,
    })
  })

  it.each([
    [-5_001, 0],
    [60_001, 0],
  ])("rejects a clock jump before expiry (wall %i, monotonic %i)", (wall, mono) => {
    const { clock, advance } = fixture()
    const deadline = createGrantDeadline(clock, 600_000)
    advance(wall, mono)
    expect(checkGrantDeadline(deadline, clock)).toEqual({
      ok: false,
      code: "CLOCK_INCONSISTENT",
      remainingMs: 0,
    })
  })

  it.each([-5_000, 60_000])("allows drift exactly at the threshold (%i ms)", (drift) => {
    const { clock, advance } = fixture()
    const deadline = createGrantDeadline(clock, 600_000)
    advance(drift, 0)
    expect(checkGrantDeadline(deadline, clock).ok).toBe(true)
  })

  it("uses the earlier remaining duration and cannot renew a captured deadline", () => {
    const { clock, advance } = fixture()
    const deadline = createGrantDeadline(clock, 600_000)
    advance(20_000, 25_000)
    expect(checkGrantDeadline(deadline, clock)).toEqual({ ok: true, remainingMs: 575_000 })
    expect(Object.isFrozen(deadline)).toBe(true)
    advance(575_000)
    expect(checkGrantDeadline(deadline, clock).ok).toBe(false)
  })

  it("fails closed on a regressing monotonic clock", () => {
    const { clock, advance } = fixture()
    const deadline = createGrantDeadline(clock, 600_000)
    advance(0, -1)
    expect(checkGrantDeadline(deadline, clock)).toMatchObject({
      ok: false,
      code: "CLOCK_INCONSISTENT",
    })
  })

  it.each([0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER])(
    "rejects unsafe approval durations (%s)",
    (duration) => {
      expect(() => createGrantDeadline(fixture().clock, duration)).toThrow()
    },
  )

  it("supports injectable clock functions without Electron", () => {
    const clock = createExecutorClock({ wallNow: () => 99, monotonicNow: () => 9n })
    expect(createGrantDeadline(clock, 1)).toMatchObject({
      wallDeadlineMs: 100,
      monotonicDeadlineNs: 1_000_009n,
    })
  })
})
