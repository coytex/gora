import { describe, expect, it } from "vitest"
import { supersededToolInputIds } from "./live-tool-input"

const bash = (toolCallId: string, state: string) => ({ type: "tool-Bash", toolCallId, state })

describe("supersededToolInputIds", () => {
  it("keeps «Готовлю…» only for the newest tool of the streaming message", () => {
    const parts = [{ type: "step-start" }, bash("a", "input-streaming"), bash("b", "output-available"), bash("c", "input-streaming")]
    expect([...supersededToolInputIds(parts, true)]).toEqual(["a"])
  })

  it("a tool whose input became available is no longer preparing, and nothing else is", () => {
    const parts = [bash("a", "output-available"), bash("b", "input-available")]
    expect(supersededToolInputIds(parts, true).size).toBe(0)
  })

  it("text after a tool means its input stopped streaming", () => {
    const parts = [bash("a", "input-streaming"), { type: "text", text: "Дальше" }]
    expect([...supersededToolInputIds(parts, true)]).toEqual(["a"])
  })

  it("a message that is not streaming has no tool input in progress", () => {
    expect([...supersededToolInputIds([bash("a", "input-streaming")], false)]).toEqual(["a"])
  })

  it("leaves subagent parts alone: they stream beside their parent", () => {
    const parts = [
      { type: "tool-Task", toolCallId: "task", state: "input-available" },
      bash("task:x", "input-streaming"),
      bash("task:y", "input-streaming"),
    ]
    expect(supersededToolInputIds(parts, true).size).toBe(0)
  })
})
