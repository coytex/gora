import { describe, expect, it } from "vitest"
import { mapUIMessageChunk } from "../subagents"

describe("mapUIMessageChunk", () => {
  it("carries the call id through both announcements and the result of one tool call", () => {
    const ctx = { toolNameById: new Map<string, string>() }
    const started = mapUIMessageChunk({ type: "tool-input-start", toolCallId: "call-1", toolName: "Bash" } as never, ctx)
    const ready = mapUIMessageChunk({ type: "tool-input-available", toolCallId: "call-1", toolName: "Bash", input: { command: "ls" } } as never, ctx)
    const done = mapUIMessageChunk({ type: "tool-output-available", toolCallId: "call-1", output: "ok" } as never, ctx)
    expect(started).toEqual({ type: "tool-start", toolName: "Bash", toolCallId: "call-1" })
    expect(ready).toEqual({ type: "tool-start", toolName: "Bash", toolCallId: "call-1", input: { command: "ls" } })
    expect(done).toEqual({ type: "tool-end", toolName: "Bash", toolCallId: "call-1", output: "ok" })
  })

  it("marks a failed call as an error under its own id", () => {
    const ctx = { toolNameById: new Map<string, string>() }
    mapUIMessageChunk({ type: "tool-input-available", toolCallId: "call-2", toolName: "Read", input: {} } as never, ctx)
    expect(mapUIMessageChunk({ type: "tool-output-error", toolCallId: "call-2", errorText: "boom" } as never, ctx)).toEqual({
      type: "tool-end", toolName: "Read", toolCallId: "call-2", output: "boom", isError: true,
    })
  })
})
