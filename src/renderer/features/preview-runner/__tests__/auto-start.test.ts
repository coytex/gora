import { describe, expect, it } from "vitest"
import { AUTO_START_DELAY_MS, shouldAutoStartPreview } from "../auto-start"

const idle = { phase: "idle", trusted: true } as const
const base = { active: true, ownCopy: true, alreadyStarted: false, status: idle }

describe("when the preview pane starts a preview by itself", () => {
  it("starts for a visible pane of a chat with its own copy that has no server", () => {
    expect(shouldAutoStartPreview(base)).toBe(true)
    expect(shouldAutoStartPreview({ ...base, status: { phase: "stopped", trusted: true } })).toBe(true)
  })

  it("never starts because a chat was selected: a pane that is not on screen starts nothing", () => {
    expect(shouldAutoStartPreview({ ...base, active: false })).toBe(false)
  })

  it("not for a chat without its own copy, twice, or before the first answer", () => {
    expect(shouldAutoStartPreview({ ...base, ownCopy: false })).toBe(false)
    expect(shouldAutoStartPreview({ ...base, alreadyStarted: true })).toBe(false)
    expect(shouldAutoStartPreview({ ...base, status: null })).toBe(false)
  })

  it("not while something runs, starts or failed, and not for a project that was never allowed to run its code", () => {
    for (const phase of ["running", "detecting", "installing", "starting", "waiting", "asking-ai", "failed", "nothing"] as const) {
      expect(shouldAutoStartPreview({ ...base, status: { phase, trusted: true } })).toBe(false)
    }
    expect(shouldAutoStartPreview({ ...base, status: { phase: "idle", trusted: false } })).toBe(false)
  })

  it("waits a moment, so a quick pass through chats starts nothing", () => {
    expect(AUTO_START_DELAY_MS).toBeGreaterThanOrEqual(1_000)
  })
})
