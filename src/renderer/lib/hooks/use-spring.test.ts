import { describe, expect, it } from "vitest"
import { stepSprings, type Spring } from "./use-spring"

const spring = (x: number, t: number, k = 260, c = 24): Spring => ({ x, v: 0, t, k, c })

describe("stepSprings", () => {
  it("travels to the target and then rests on it exactly", () => {
    const s = spring(208, 72)
    let moving = true
    for (let i = 0; i < 600 && moving; i++) moving = stepSprings([s], 1 / 60)
    expect(moving).toBe(false)
    expect(s.x).toBe(72)
    expect(s.v).toBe(0)
  })

  it("moves toward the target on the first step and does not jump past it", () => {
    const s = spring(0, 100)
    stepSprings([s], 1 / 60)
    expect(s.x).toBeGreaterThan(0)
    expect(s.x).toBeLessThan(100)
  })

  it("reports no motion for a spring already at rest", () => {
    expect(stepSprings([spring(5, 5)], 1 / 60)).toBe(false)
  })
})
