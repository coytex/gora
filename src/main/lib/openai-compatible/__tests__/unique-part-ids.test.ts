import { describe, expect, it } from "vitest"
import { uniquePartIds } from "../stream"

describe("uniquePartIds", () => {
  it("gives the text and reasoning parts of every step their own id and keeps a part's chunks together", () => {
    const unique = uniquePartIds("ab12cd")
    const seen = [
      { type: "start" }, { type: "start-step" },
      { type: "reasoning-start", id: "reasoning-0" }, { type: "reasoning-delta", id: "reasoning-0", delta: "a" }, { type: "reasoning-end", id: "reasoning-0" },
      { type: "text-start", id: "txt-0" }, { type: "text-delta", id: "txt-0", delta: "b" }, { type: "text-end", id: "txt-0" },
      { type: "tool-input-available", toolCallId: "call-1", toolName: "Bash", input: {} },
      { type: "finish-step" }, { type: "start-step" },
      { type: "text-start", id: "txt-0" }, { type: "text-delta", id: "txt-0", delta: "c" }, { type: "text-end", id: "txt-0" },
    ].map(unique)
    const starts = seen.filter((chunk) => chunk.type === "text-start").map((chunk) => chunk.id)
    expect(starts).toEqual(["txt-0-ab12cd1", "txt-0-ab12cd2"])
    expect(new Set(seen.filter((chunk) => chunk.type.startsWith("text-")).slice(0, 3).map((chunk) => chunk.id)).size).toBe(1)
    expect(seen.find((chunk) => chunk.type === "reasoning-start").id).toBe("reasoning-0-ab12cd1")
    expect(seen.find((chunk) => chunk.type === "tool-input-available")).toEqual({ type: "tool-input-available", toolCallId: "call-1", toolName: "Bash", input: {} })
  })

  it("two streams of one run never share an id", () => {
    const first = uniquePartIds("aaaaaa"), second = uniquePartIds("bbbbbb")
    const a = [{ type: "start-step" }, { type: "text-start", id: "txt-0" }].map(first)[1].id
    const b = [{ type: "start-step" }, { type: "text-start", id: "txt-0" }].map(second)[1].id
    expect(a).not.toBe(b)
  })
})
