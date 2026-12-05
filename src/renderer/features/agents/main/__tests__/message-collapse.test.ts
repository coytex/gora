/**
 * Where an assistant message splits into the collapsed «N шагов» group and the visible answer.
 * Regression: a plan turn (tools, Write of the plan, summary, refused ExitPlanMode, a closing line) folded the
 * summary into the collapsed steps and left only the closing line visible. Synthetic parts, shaped like it.
 */
import { describe, expect, it } from "vitest"
import { findAnswerStartIndex, findStreamingFoldIndex, STREAMING_VISIBLE_PARTS } from "../message-collapse"

const PLAN_TURN = [
  { type: "tool-Bash" },
  { type: "tool-ToolSearch" },
  { type: "tool-WebFetch" },
  { type: "tool-AskUserQuestion" },
  { type: "tool-Write" },
  { type: "tool-ToolSearch" },
  { type: "text", text: "Summary of the plan: five tasks, two open questions." },
  { type: "tool-ExitPlanMode" },
  { type: "text", text: "The plan is ready." },
]

describe("findAnswerStartIndex", () => {
  it("keeps the summary written before ExitPlanMode in the visible answer", () => {
    expect(findAnswerStartIndex(PLAN_TURN)).toBe(6)
  })

  it("starts the answer after the last real tool", () => {
    const parts = [
      { type: "text", text: "Looking around." },
      { type: "tool-Read" },
      { type: "text", text: "  " },
      { type: "text", text: "Done." },
      { type: "tool-BackgroundTask" },
      { type: "text", text: "Also this." },
    ]
    expect(findAnswerStartIndex(parts)).toBe(3)
  })

  it("does not collapse without tools or without text after them", () => {
    expect(findAnswerStartIndex([{ type: "text", text: "Hi" }])).toBe(-1)
    expect(findAnswerStartIndex([{ type: "text", text: "Hi" }, { type: "tool-Read" }])).toBe(-1)
    expect(findAnswerStartIndex([{ type: "tool-ExitPlanMode" }, { type: "text", text: "Hi" }])).toBe(-1)
  })
})

/**
 * While a turn streams, all but its newest parts fold into the steps group (perf plan #5): a turn of
 * hundreds of tool parts is otherwise reconciled in full on every render tick.
 */
describe("findStreamingFoldIndex", () => {
  const done = (i: number, id = `t${i}`) => ({ type: "tool-Bash", toolCallId: id, state: "output-available", output: { stdout: String(i) } })
  const turn = (count: number) => Array.from({ length: count }, (_, i) => done(i))

  it("folds nothing until the turn is longer than what stays on screen", () => {
    expect(findStreamingFoldIndex([])).toBe(-1)
    expect(findStreamingFoldIndex(turn(STREAMING_VISIBLE_PARTS))).toBe(-1)
    expect(findStreamingFoldIndex(turn(STREAMING_VISIBLE_PARTS + 9))).toBe(-1)
  })

  it("keeps the newest 20-29 parts and moves ten at a time", () => {
    expect(findStreamingFoldIndex(turn(30))).toBe(10)
    expect(findStreamingFoldIndex(turn(39))).toBe(10)
    expect(findStreamingFoldIndex(turn(40))).toBe(20)
    expect(findStreamingFoldIndex(turn(325))).toBe(300)
    for (const count of [30, 57, 123, 400]) {
      const shown = count - findStreamingFoldIndex(turn(count))
      expect(shown).toBeGreaterThanOrEqual(STREAMING_VISIBLE_PARTS)
      expect(shown).toBeLessThan(STREAMING_VISIBLE_PARTS + 10)
    }
  })

  it("never folds a tool that is still running", () => {
    const parts: any[] = turn(60)
    parts[7] = { type: "tool-Bash", toolCallId: "slow", state: "input-available", input: { command: "sleep 600" } }
    expect(findStreamingFoldIndex(parts)).toBe(7)
    parts[7] = done(7)
    expect(findStreamingFoldIndex(parts)).toBe(40)
    parts[0] = { type: "tool-Bash", toolCallId: "first", state: "input-available", input: {} }
    expect(findStreamingFoldIndex(parts)).toBe(-1)
  })

  it("keeps the card a running subagent part is drawn in: its Task, or the first part of an orphan group", () => {
    const withTask: any[] = turn(80)
    withTask[12] = { type: "tool-Task", toolCallId: "task", state: "output-available", output: { text: "done" } }
    withTask[70] = { type: "tool-Read", toolCallId: "task:child", state: "input-available", input: {} }
    expect(findStreamingFoldIndex(withTask)).toBe(12)

    const orphans: any[] = turn(80)
    orphans[5] = done(5, "gone:a")
    orphans[75] = { type: "tool-Read", toolCallId: "gone:b", state: "input-streaming" }
    expect(findStreamingFoldIndex(orphans)).toBe(5)
    orphans[75] = done(75, "gone:b")
    expect(findStreamingFoldIndex(orphans)).toBe(60)
  })

  it("ignores a tool left in input-streaming that the turn moved past, and stops before keepFrom", () => {
    const parts: any[] = turn(60)
    parts[3] = { type: "tool-Bash", toolCallId: "stale", state: "input-streaming" }
    expect(findStreamingFoldIndex(parts)).toBe(3)
    expect(findStreamingFoldIndex(parts, { ignoreRunning: new Set(["stale"]) })).toBe(40)
    expect(findStreamingFoldIndex(parts, { ignoreRunning: new Set(["stale"]), keepFrom: 33 })).toBe(33)
    expect(findStreamingFoldIndex(parts, { ignoreRunning: new Set(["stale"]), keepFrom: 0 })).toBe(-1)
  })

  it("text and reasoning between the tools fold with them", () => {
    const parts: any[] = turn(50)
    parts[4] = { type: "text", text: "Сначала посмотрю конфигурацию." }
    parts[5] = { type: "reasoning", text: "…", state: "done" }
    parts[6] = { type: "step-start" }
    expect(findStreamingFoldIndex(parts)).toBe(30)
  })
})
