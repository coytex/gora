import { describe, expect, it } from "vitest"
import { ChildResultCollector, formatChildResult } from "../child-result"
import { describeChildMessages, hasChildMessages, postToChild, takeChildMessages } from "../../subagents/child-mailbox"

const text = (delta: string) => ({ type: "text-delta", delta })
const tool = (type = "tool-input-available") => ({ type })

describe("structured child result", () => {
  it("returns the last block, not the narration between tool calls", () => {
    const collector = new ChildResultCollector()
    for (const event of [text("Let me look at the files. "), tool(), tool("tool-output-available"), text("Now editing. "), tool(), text("Done: added "), text("the endpoint.")]) collector.push(event)
    const result = collector.result()
    expect(result.text).toBe("Done: added the endpoint.")
    expect(result.omittedBlocks).toBe(2)
    expect(result.toolCalls).toBe(2)
    expect(formatChildResult(collector, "run-1")).toContain("Only the subagent's final message is shown")
    expect(formatChildResult(collector, "run-1")).toContain('subagent_status {runId: "run-1"}')
  })

  it("a child that only answered returns exactly its text, no footer", () => {
    const collector = new ChildResultCollector()
    collector.push(text("The answer is 42."))
    expect(formatChildResult(collector, "r")).toBe("The answer is 42.")
  })

  it("falls back to the last non-empty block when the child ended on a tool call", () => {
    const collector = new ChildResultCollector()
    for (const event of [text("Report: all good."), tool(), tool("tool-output-available")]) collector.push(event)
    expect(collector.result().text).toBe("Report: all good.")
  })

  it("bounds a very long final block", () => {
    const collector = new ChildResultCollector()
    collector.push(text("x".repeat(20_000)))
    const result = collector.result(1_000)
    expect(result.truncated).toBe(true)
    expect(result.text.length).toBeLessThan(1_100)
    expect(result.text).toContain("19000 more characters")
  })

  it("ignores events without a type", () => {
    const collector = new ChildResultCollector()
    collector.push(null)
    collector.push({})
    expect(collector.result().text).toBe("")
  })
})

describe("child mailbox", () => {
  it("holds a message for the child until it takes it, once", () => {
    expect(hasChildMessages("run-a")).toBe(false)
    postToChild("run-a", "use the v2 endpoint")
    postToChild("run-a", "and skip the tests")
    expect(hasChildMessages("run-a")).toBe(true)
    const taken = takeChildMessages("run-a")
    expect(taken).toEqual(["use the v2 endpoint", "and skip the tests"])
    expect(describeChildMessages(taken)).toContain("main agent")
    expect(takeChildMessages("run-a")).toEqual([])
  })
})

import { detachesFromParent } from "../subagent-bridge"

describe("children detached from a replaced parent turn", () => {
  const context = { parent: { runId: "p", chatId: "project-chat", subChatId: "s" } }
  const registry = (reason: string | null) => ({ cancelReasonOf: () => reason })
  it("a project chat's turn replaced by the owner's next message leaves its children running", () => {
    expect(detachesFromParent(registry("Superseded by a newer message"), context, () => true)).toBe(true)
  })
  it("an explicit stop still takes the children with it", () => {
    expect(detachesFromParent(registry("Cancelled by user"), context, () => true)).toBe(false)
    expect(detachesFromParent(registry(null), context, () => true)).toBe(false)
  })
  it("a task chat's redirect keeps its children with the task, as before", () => {
    expect(detachesFromParent(registry("Superseded by a newer message"), context, () => false)).toBe(false)
  })
})
