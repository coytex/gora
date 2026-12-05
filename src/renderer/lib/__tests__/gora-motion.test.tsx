// @vitest-environment jsdom
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("motion/react", () => import("./motion-test-double").then((m) => m.motionModule))

import { GORA_DURATION, GORA_EASE, STEP_SHIFT, StatusMark, StepTransition, SkeletonRows, progressPercent, staggerDelay, stepPlan } from "../gora-motion"
import { motionDouble } from "./motion-test-double"

beforeEach(() => { motionDouble.reduced = false })

describe("gora motion language", () => {
  it("uses the app's standard easing and 150-300 ms durations", () => {
    expect(GORA_EASE).toEqual([0.2, 0, 0, 1])
    for (const d of Object.values(GORA_DURATION)) { expect(d).toBeGreaterThanOrEqual(0.15); expect(d).toBeLessThanOrEqual(0.3) }
  })

  it("slides along the navigation direction: forward enters from the right and leaves to the left", () => {
    const { variants } = stepPlan(false)
    const enter = variants.enter as (d: 1 | -1) => { x: number }
    const exit = variants.exit as (d: 1 | -1) => { x: number }
    expect(enter(1).x).toBe(STEP_SHIFT)
    expect(exit(1).x).toBe(-STEP_SHIFT)
    expect(enter(-1).x).toBe(-STEP_SHIFT)
    expect(exit(-1).x).toBe(STEP_SHIFT)
  })

  it("reduced motion: a crossfade only, no offsets, no stagger", () => {
    const { variants } = stepPlan(true)
    const enter = variants.enter as (d: 1 | -1) => { x: number; opacity: number }
    const exit = variants.exit as (d: 1 | -1) => { x: number; opacity: number }
    expect(enter(1)).toEqual({ opacity: 0, x: 0 })
    expect(exit(-1).x).toBeCloseTo(0)
    expect(staggerDelay(5, true)).toBe(0)
    expect(staggerDelay(5, false)).toBeGreaterThan(0)
  })

  it("caps the stagger so a long list does not crawl", () => {
    expect(staggerDelay(50, false)).toBe(staggerDelay(8, false))
  })

  it("progress is clamped to 0-100", () => {
    expect(progressPercent(3, 12)).toBe(25)
    expect(progressPercent(5, 0)).toBe(0)
    expect(progressPercent(20, 10)).toBe(100)
    expect(progressPercent(-1, 10)).toBe(0)
  })

  it("StepTransition marks its mode so the reduced path is observable", () => {
    expect(renderToStaticMarkup(<StepTransition stepKey="a">x</StepTransition>)).toContain('data-motion="full"')
    motionDouble.reduced = true
    expect(renderToStaticMarkup(<StepTransition stepKey="a">x</StepTransition>)).toContain('data-motion="reduced"')
  })

  it("status marks carry their status for every state, and skeleton rows are decorative", () => {
    for (const status of ["ok", "warn", "fail", "running", "pending", "skipped"] as const) {
      expect(renderToStaticMarkup(<StatusMark status={status} />)).toContain(`data-mark="${status}"`)
    }
    expect(renderToStaticMarkup(<SkeletonRows rows={3} />)).toContain('aria-hidden="true"')
  })
})
