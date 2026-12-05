import { describe, expect, it } from "vitest"
import { classifyCaptureError, fallbackCaptureOn } from "../capture-schedule"

describe("desktop capture fallback rules", () => {
  it("captures only when the server cannot and the owner has not switched the pictures off", () => {
    expect(fallbackCaptureOn({ server: false, autoShots: true }, true)).toBe(true)
    expect(fallbackCaptureOn({ server: true, autoShots: true }, true)).toBe(false)
    expect(fallbackCaptureOn({ server: false, autoShots: false }, true)).toBe(false)
    expect(fallbackCaptureOn({ server: false, autoShots: true }, false)).toBe(false)
    expect(fallbackCaptureOn(undefined, true)).toBe(false)
  })

  it("tells «not now», «stopped on purpose» and a real failure apart", () => {
    expect(classifyCaptureError(new Error("capture-wait:active-user:12000"))).toEqual({ kind: "wait", waitMs: 12_000 })
    expect(classifyCaptureError(new Error("capture-wait:backoff:10"))).toEqual({ kind: "wait", waitMs: 5_000 })
    expect(classifyCaptureError(new Error("capture-cancelled"))).toEqual({ kind: "cancelled" })
    expect(classifyCaptureError(new Error("Не удалось снять страницу"))).toEqual({ kind: "failed" })
    expect(classifyCaptureError(undefined)).toEqual({ kind: "failed" })
  })
})
