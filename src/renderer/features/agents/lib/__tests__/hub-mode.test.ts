import { describe, expect, it } from "vitest"
import { canSwitchComposerMode, resolveComposerMode, resolveTurnMode } from "../hub-mode"

describe("Hub chat has no Plan mode", () => {
  it("always resolves to agent in the Hub, even when the stored mode is plan", () => {
    expect(resolveComposerMode(true, "plan")).toBe("agent")
    expect(resolveComposerMode(true, "agent")).toBe("agent")
  })

  it("keeps the stored mode outside the Hub", () => {
    expect(resolveComposerMode(false, "plan")).toBe("plan")
    expect(resolveComposerMode(false, "agent")).toBe("agent")
  })

  it("refuses a switch to plan in the Hub only", () => {
    expect(canSwitchComposerMode(true, "plan")).toBe(false)
    expect(canSwitchComposerMode(true, "agent")).toBe(true)
    expect(canSwitchComposerMode(false, "plan")).toBe(true)
    expect(canSwitchComposerMode(false, "agent")).toBe(true)
  })

  it("a stored plan mode cannot be re-entered through the Hub toggle", () => {
    // Shift+Tab flips the effective mode: agent -> plan, which the Hub refuses
    const effective = resolveComposerMode(true, "plan")
    const next = effective === "plan" ? "agent" : "plan"
    expect(effective).toBe("agent")
    expect(canSwitchComposerMode(true, next)).toBe(false)
  })
})

describe("Hub turns are always sent as agent", () => {
  it("overrides a persisted plan mode and an unset mode in the Hub", () => {
    expect(resolveTurnMode(true, "plan")).toBe("agent")
    expect(resolveTurnMode(true, "agent")).toBe("agent")
    expect(resolveTurnMode(true, undefined)).toBe("agent")
  })

  it("passes the stored mode through outside the Hub, keeping an unset mode unset", () => {
    expect(resolveTurnMode(false, "plan")).toBe("plan")
    expect(resolveTurnMode(false, "agent")).toBe("agent")
    expect(resolveTurnMode(false, undefined)).toBeUndefined()
  })
})
