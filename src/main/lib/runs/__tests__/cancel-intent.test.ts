import { afterEach, describe, expect, it } from "vitest"
import { cancelIntentUntil, clearCancelIntent, hasCancelIntent, isRequestedCancel, isTerminationExit, isTerminationMessage, markCancelIntent } from "../cancel-intent"

afterEach(() => clearCancelIntent("sub"))

describe("cancel intent", () => {
  it("is remembered for a short while, per sub-chat", () => {
    expect(hasCancelIntent("sub")).toBe(false)
    markCancelIntent("sub", 1_000)
    expect(hasCancelIntent("sub", 1_000 + 5_000)).toBe(true)
    expect(hasCancelIntent("other", 1_000 + 5_000)).toBe(false)
    expect(hasCancelIntent("sub", 1_000 + 60_000)).toBe(false)
  })

  it("ignores a missing sub-chat", () => {
    markCancelIntent(null)
    markCancelIntent(undefined)
    expect(hasCancelIntent(null)).toBe(false)
  })

  it("knows what a stop looks like as a process exit", () => {
    expect(isTerminationExit({ code: null, signal: "SIGTERM" })).toBe(true)
    expect(isTerminationExit({ code: 143, signal: null })).toBe(true)
    expect(isTerminationExit({ code: 137, signal: null })).toBe(true)
    expect(isTerminationExit({ code: 1, signal: null })).toBe(false)
    expect(isTerminationExit({ code: 144, signal: null })).toBe(false)
    expect(isTerminationExit({ code: null, signal: "SIGSEGV" })).toBe(false)
  })

  it("and as the text of a stream error", () => {
    expect(isTerminationMessage("Claude Code process exited with code 143")).toBe(true)
    expect(isTerminationMessage("kimi engine process exited (SIGTERM)")).toBe(true)
    expect(isTerminationMessage("Claude Code process exited with code 1")).toBe(false)
    expect(isTerminationMessage("ECONNREFUSED")).toBe(false)
    expect(isTerminationMessage(null)).toBe(false)
  })

  it("an exit is a requested cancel only when a stop was marked first (or the abort flag is already set)", () => {
    const exit = { code: null, signal: "SIGTERM" }
    expect(isRequestedCancel({ aborted: false, subChatId: "sub", exit })).toBe(false)
    expect(isRequestedCancel({ aborted: true, subChatId: "sub", exit })).toBe(true)
    markCancelIntent("sub")
    expect(isRequestedCancel({ aborted: false, subChatId: "sub", exit })).toBe(true)
    expect(isRequestedCancel({ aborted: false, subChatId: "sub", message: "process exited with code 143" })).toBe(true)
    // A real crash right after a stop request is still a crash.
    expect(isRequestedCancel({ aborted: false, subChatId: "sub", exit: { code: 1, signal: null } })).toBe(false)
    expect(isRequestedCancel({ aborted: false, subChatId: "sub", message: "ECONNREFUSED" })).toBe(false)
  })
})

describe("clearing the intent", () => {
  it("drops it, or keeps a newer mark when told which one it means to drop", () => {
    markCancelIntent("sub", 1_000)
    const first = cancelIntentUntil("sub")
    markCancelIntent("sub", 2_000)
    clearCancelIntent("sub", first)
    expect(hasCancelIntent("sub", 2_500)).toBe(true)
    clearCancelIntent("sub", cancelIntentUntil("sub"))
    expect(hasCancelIntent("sub", 2_500)).toBe(false)
    markCancelIntent("sub", 3_000)
    clearCancelIntent("sub")
    expect(hasCancelIntent("sub", 3_100)).toBe(false)
  })
})
