import { describe, expect, it } from "vitest"
import { FINAL_LIMITS, normaliseFinalSpec, parseProgress } from "../jobs"

describe("normaliseFinalSpec", () => {
  it("fills the defaults", () => {
    expect(normaliseFinalSpec({})).toMatchObject({ samples: 128, width: 1920, height: 1080, format: "PNG", denoise: true, animation: false, maxSeconds: FINAL_LIMITS.defaultSeconds })
  })
  it("refuses values above the caps", () => {
    expect(() => normaliseFinalSpec({ samples: FINAL_LIMITS.maxSamples + 1 })).toThrow(RangeError)
    expect(() => normaliseFinalSpec({ width: 8192 })).toThrow(RangeError)
    expect(() => normaliseFinalSpec({ height: 5 })).toThrow(RangeError)
    expect(() => normaliseFinalSpec({ maxSeconds: FINAL_LIMITS.maxSeconds + 1 })).toThrow(RangeError)
    expect(() => normaliseFinalSpec({ maxSeconds: 1 })).toThrow(RangeError)
    expect(() => normaliseFinalSpec({ animation: true, frameStart: 1, frameEnd: FINAL_LIMITS.maxFrames + 1 })).toThrow(RangeError)
    expect(() => normaliseFinalSpec({ animation: true, frameStart: 5, frameEnd: 2 })).toThrow(RangeError)
  })
  it("accepts an animation within the frame cap", () => {
    expect(normaliseFinalSpec({ animation: true, frameStart: 1, frameEnd: 24 })).toMatchObject({ animation: true, frameStart: 1, frameEnd: 24 })
  })
})

describe("parseProgress", () => {
  const still = { animation: false, frameStart: 1, frameEnd: 1 }
  it("reads the sample counter of a single frame", () => {
    const line = "Fra:1 Mem:12.5M (Peak 14.0M) | Time:00:02.10 | Mem:3.4M, Peak:3.4M | Scene, ViewLayer | Sample 32/128"
    expect(parseProgress(line, still)).toEqual({ progress: 0.25, frame: 1, sample: "32/128" })
  })
  it("spreads an animation over its frames", () => {
    const spec = { animation: true, frameStart: 1, frameEnd: 4 }
    expect(parseProgress("Fra:3 Mem:1M | Sample 64/128", spec)?.progress).toBeCloseTo((2 + 0.5) / 4)
  })
  it("ignores other lines", () => {
    expect(parseProgress("Saved: 'frame_0001.png'", still)).toBeNull()
  })
})
