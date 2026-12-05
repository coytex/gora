import { describe, expect, it } from "vitest"
import { createToolTiming } from "../tool-timing"

describe("createToolTiming", () => {
  it("stamps the call's first chunk with its start and its result with the end", () => {
    let clock = 1000
    const stamp = createToolTiming(() => clock)
    const call = stamp({ type: "tool-input-available", toolCallId: "t1", toolName: "Bash", input: { command: "ls" } })
    expect(call.providerMetadata).toEqual({ custom: { startedAt: 1000 } })
    clock = 3500
    const result = stamp({ type: "tool-output-available", toolCallId: "t1", output: "x" })
    expect(result.providerMetadata).toEqual({ custom: { endedAt: 3500 } })
    expect(result.output).toBe("x")
    const failure = stamp({ type: "tool-output-error", toolCallId: "t2", errorText: "boom" })
    expect(failure.providerMetadata.custom.endedAt).toBe(3500)
  })

  it("keeps the first start when the agent repeats the call (input updates)", () => {
    let clock = 10
    const stamp = createToolTiming(() => clock)
    stamp({ type: "tool-input-available", toolCallId: "t1", input: {} })
    clock = 99
    expect(stamp({ type: "tool-input-available", toolCallId: "t1", input: { a: 1 } }).providerMetadata.custom.startedAt).toBe(10)
  })

  it("leaves other chunks and the metadata they already have alone", () => {
    const stamp = createToolTiming(() => 5)
    const text = { type: "text-delta", id: "x", delta: "hi" }
    expect(stamp(text)).toBe(text)
    const merged = stamp({ type: "tool-input-available", toolCallId: "t", providerMetadata: { custom: { runId: "r" }, other: { a: 1 } } })
    expect(merged.providerMetadata).toEqual({ custom: { runId: "r", startedAt: 5 }, other: { a: 1 } })
  })
})
