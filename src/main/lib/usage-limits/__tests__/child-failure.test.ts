/**
 * A failed child run reports the provider's own error instead of the generic line, and a usage
 * limit in it is tagged so the run row, the parent's tool answer and the task list agree on the reset.
 */
import { describe, expect, it } from "vitest"
import { parseLimitError, stripLimitTag } from "../../../../shared/usage-limits-parse"
import { childFailureText } from "../errors"

const CODEX = "You’ve hit your usage limit. Upgrade to Plus to continue using Codex (https://chatgpt.com/explore/plus), or try again at Dec 21st, 2026 8:11 PM."

describe("childFailureText", () => {
  it("keeps the provider's message and tags the Codex limit with its reset", () => {
    const text = childFailureText(CODEX, "no message")
    expect(stripLimitTag(text)).toBe(CODEX)
    const limit = parseLimitError(text, { now: Date.now() })
    expect(limit).toMatchObject({ kind: "usage", family: "codex" })
    const reset = new Date(limit!.resetsAt!)
    expect([reset.getFullYear(), reset.getMonth(), reset.getDate(), reset.getHours(), reset.getMinutes()]).toEqual([2026, 11, 21, 20, 11])
  })

  it("passes other errors through untagged and falls back when the provider said nothing", () => {
    expect(childFailureText("  The model   refused the request ", "x")).toBe("The model refused the request")
    expect(childFailureText(undefined, "Subagent provider returned an execution error with no message.")).toMatch(/no message/)
    expect(childFailureText("   ", "fallback")).toBe("fallback")
  })
})
