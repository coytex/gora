import { describe, expect, it } from "vitest"
import { authPollDone, hasDesign, pluginStatus } from "../ext-model"
import { extReasonKey } from "../ext-reason"

describe("pluginStatus", () => {
  const s = (status: "connected" | "needs-auth" | "error") => ({ auth: { status } })
  it("is off, skills only, or the worst state of the servers", () => {
    expect(pluginStatus(false, [s("connected")])).toBe("disabled")
    expect(pluginStatus(true, [])).toBe("noServers")
    expect(pluginStatus(true, [s("connected")])).toBe("connected")
    expect(pluginStatus(true, [s("connected"), s("needs-auth")])).toBe("needsAuth")
    expect(pluginStatus(true, [s("needs-auth"), s("error")])).toBe("error")
  })
})
describe("helpers", () => {
  it("polls a flow until it leaves pending", () => {
    expect(authPollDone("pending")).toBe(false)
    expect(authPollDone(undefined)).toBe(false)
    for (const state of ["done", "failed", "expired"]) expect(authPollDone(state)).toBe(true)
  })
  it("knows a design plugin by its capabilities", () => {
    expect(hasDesign(["design"])).toBe(true)
    expect(hasDesign([])).toBe(false)
  })
  it("reads the reason code of an error, falling back to a generic text", () => {
    expect(extReasonKey({ data: { reason: "too_large" } })).toBe("too_large")
    expect(extReasonKey(new Error("cap_reached"))).toBe("cap_reached")
    expect(extReasonKey(new Error("boom"))).toBe("generic")
    expect(extReasonKey(null)).toBe("generic")
  })
})
