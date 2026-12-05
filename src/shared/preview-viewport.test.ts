import { describe, expect, it } from "vitest"
import {
  DEFAULT_VIEWPORT,
  deviceMetrics,
  effectiveScale,
  normalizeViewport,
  rotated,
  viewportCommands,
  viewportSize,
  withCustomSize,
  withPreset,
} from "./preview-viewport"
import { isPreviewPartition, previewPartition } from "./preview-host"

describe("preview viewport", () => {
  it("has the spec presets", () => {
    expect(viewportSize({ ...DEFAULT_VIEWPORT, preset: "phone" })).toEqual({ width: 390, height: 844 })
    expect(viewportSize({ ...DEFAULT_VIEWPORT, preset: "tablet" })).toEqual({ width: 820, height: 1180 })
    expect(viewportSize({ ...DEFAULT_VIEWPORT, preset: "laptop" })).toEqual({ width: 1280, height: 800 })
    expect(viewportSize({ ...DEFAULT_VIEWPORT, preset: "phone-small" })).toEqual({ width: 375, height: 667 })
    expect(viewportSize(DEFAULT_VIEWPORT)).toBeNull()
  })

  it("rotates presets by a flag and custom sizes by swapping", () => {
    const phone = withPreset(DEFAULT_VIEWPORT, "phone")
    expect(viewportSize(rotated(phone))).toEqual({ width: 844, height: 390 })
    expect(viewportSize(rotated(rotated(phone)))).toEqual({ width: 390, height: 844 })
    const custom = withCustomSize(DEFAULT_VIEWPORT, 500, 700)
    expect(viewportSize(rotated(custom))).toEqual({ width: 700, height: 500 })
    expect(rotated(DEFAULT_VIEWPORT)).toBe(DEFAULT_VIEWPORT)
  })

  it("a custom size starts from the current frame and is clamped", () => {
    const phone = withPreset(DEFAULT_VIEWPORT, "phone")
    expect(withPreset(phone, "custom")).toMatchObject({ preset: "custom", width: 390, height: 844 })
    expect(withCustomSize(DEFAULT_VIEWPORT, 10, 99999)).toMatchObject({ width: 200, height: 4000 })
  })

  it("fits the frame without ever scaling above 100%", () => {
    const laptop = withPreset(DEFAULT_VIEWPORT, "laptop")
    expect(effectiveScale(laptop, { width: 640, height: 1000 })).toBeCloseTo(0.5)
    expect(effectiveScale(laptop, { width: 4000, height: 4000 })).toBe(1)
    expect(effectiveScale({ ...laptop, zoom: 0.5 }, { width: 100, height: 100 })).toBe(0.5)
    expect(effectiveScale(DEFAULT_VIEWPORT, { width: 10, height: 10 })).toBe(1)
    expect(effectiveScale(laptop, { width: 0, height: 0 })).toBe(1)
  })

  it("normalizes untrusted input", () => {
    expect(normalizeViewport(null)).toEqual(DEFAULT_VIEWPORT)
    expect(normalizeViewport({ preset: "evil", width: "x", dpr: 7, scheme: "pink", zoom: "wide" })).toEqual(DEFAULT_VIEWPORT)
    expect(normalizeViewport({ preset: "phone", landscape: true, dpr: 1 })).toMatchObject({ preset: "phone", landscape: true, dpr: 3 })
    expect(normalizeViewport({ preset: "custom", width: 5000, height: 100, dpr: 2, zoom: 7 })).toMatchObject({ width: 4000, height: 200, dpr: 2, zoom: 1 })
  })

  it("phone and tablet get touch and a mobile user agent, laptop does not", () => {
    expect(deviceMetrics(withPreset(DEFAULT_VIEWPORT, "phone"))).toMatchObject({ mobile: true, touch: true, dpr: 3 })
    expect(deviceMetrics(withPreset(DEFAULT_VIEWPORT, "phone"))?.userAgent).toContain("iPhone")
    expect(deviceMetrics(withPreset(DEFAULT_VIEWPORT, "tablet"))?.userAgent).toContain("iPad")
    expect(deviceMetrics(withPreset(DEFAULT_VIEWPORT, "laptop"))).toMatchObject({ mobile: false, touch: false, userAgent: null })
  })

  it("builds the CDP commands", () => {
    const phone = viewportCommands({ ...withPreset(DEFAULT_VIEWPORT, "phone"), scheme: "dark" })
    expect(phone[0]).toEqual({
      method: "Emulation.setDeviceMetricsOverride",
      params: { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, screenWidth: 390, screenHeight: 844 },
    })
    expect(phone.at(-1)).toEqual({
      method: "Emulation.setEmulatedMedia",
      params: { features: [{ name: "prefers-color-scheme", value: "dark" }] },
    })
    const auto = viewportCommands(DEFAULT_VIEWPORT)
    expect(auto[0].method).toBe("Emulation.clearDeviceMetricsOverride")
    expect(auto.at(-1)?.params).toEqual({ features: [{ name: "prefers-color-scheme", value: "" }] })
  })
})

describe("preview partition", () => {
  it("is one session per project and accepts nothing else", () => {
    expect(previewPartition("proj-1")).toBe("persist:preview:proj-1")
    expect(previewPartition("a/b c")).toBe("persist:preview:a_b_c")
    expect(isPreviewPartition(previewPartition("x".repeat(500)))).toBe(true)
    expect(isPreviewPartition("persist:preview")).toBe(false)
    expect(isPreviewPartition("persist:main")).toBe(false)
    expect(isPreviewPartition("persist:preview:../x")).toBe(false)
    expect(isPreviewPartition("preview:abc")).toBe(false)
    expect(isPreviewPartition(undefined)).toBe(false)
  })
})
