import { describe, expect, it } from "vitest"
import { failureOutcome } from "./chat"

describe("failureOutcome", () => {
  it("carries the provider message of a failed stream", () => {
    expect(failureOutcome(true, false, "needs more credit")).toEqual({ errorText: "needs more credit" })
  })
  it("never leaves a failed run without text", () => {
    expect(failureOutcome(true, false, undefined).errorText).toBeTruthy()
  })
  it("adds nothing for a completed or user-cancelled run", () => {
    expect(failureOutcome(false, false, undefined)).toEqual({})
    expect(failureOutcome(true, true, "x")).toEqual({})
  })
})
