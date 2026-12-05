/**
 * What Gora says when a task turn ended without task_report, and the task
 * update for a turn that stopped on a provider's usage limit.
 */
import { describe, expect, it } from "vitest"
import {
  buildFallbackReport,
  cutAtParagraph,
  extractAssistantTextFromMessages,
  formatTaskUpdate,
  TASK_UPDATE_PREFIX,
} from "../brief"

const text = (value: string) => ({ type: "text", text: value })
const tool = (name: string) => ({ type: `tool-${name}`, toolCallId: name })

describe("the agent's last message of a turn", () => {
  it("is the text after the final tool call, not everything it said while working", () => {
    const messages = [
      { role: "user", parts: [text("brief")] },
      { role: "assistant", parts: [text("Looking at the sources."), tool("Read"), text("Жду... Жду..."), tool("Bash"), text("Crawler written."), text("14 files, tests pass.")] },
    ]
    expect(extractAssistantTextFromMessages(messages)).toBe("Crawler written.\n14 files, tests pass.")
  })

  it("is the last text block when the turn ended on a tool call", () => {
    const messages = [{ role: "assistant", parts: [text("Starting."), tool("Read"), text("Running the crawler now."), tool("Bash"), { type: "step-start" }] }]
    expect(extractAssistantTextFromMessages(messages)).toBe("Running the crawler now.")
  })

  it("never takes an earlier turn's words for this turn", () => {
    const messages = [
      { role: "assistant", parts: [text("Yesterday's summary.")] },
      { role: "user", parts: [text("follow-up")] },
    ]
    expect(extractAssistantTextFromMessages(messages)).toBe("")
    expect(extractAssistantTextFromMessages([...messages, { role: "assistant", parts: [tool("Bash")] }])).toBe("")
  })
})

describe("generated fallback report", () => {
  it("says plainly that the agent did not call task_report and quotes its last message", () => {
    const report = buildFallbackReport({ assistantText: "Crawler written.", filesChanged: ["crawler.py"], turnFailed: false })
    expect(report).toMatchObject({ status: "partial", generated: true })
    expect(report.summary).toBe("The agent did not call task_report. Its last message:\n\nCrawler written.")
    const silent = buildFallbackReport({ assistantText: "  ", filesChanged: [], turnFailed: false })
    expect(silent.summary).toBe("The agent did not call task_report and left no final message.")
    const failed = buildFallbackReport({ assistantText: "", filesChanged: [], turnFailed: true, errorText: "boom" })
    expect(failed.summary).toBe("The run failed: boom\n\nThe agent did not call task_report and left no final message.")
  })

  it("cuts a long message at a paragraph boundary, never mid-word", () => {
    const paragraphs = Array.from({ length: 40 }, (_, index) => `Paragraph ${index}: ${"resources ".repeat(20).trim()}.`)
    const cut = cutAtParagraph(paragraphs.join("\n\n"))
    const body = cut.replace("\n\n[…the message continues in the task chat]", "")
    expect(cut.endsWith("[…the message continues in the task chat]")).toBe(true)
    expect(body.startsWith("Paragraph 0:")).toBe(true)
    expect(body.length).toBeLessThanOrEqual(4_000)
    expect(body.split("\n\n").every(paragraph => /^Paragraph \d+: .*resources\.$/.test(paragraph))).toBe(true)
    expect(cutAtParagraph("short")).toBe("short")
    const report = buildFallbackReport({ assistantText: paragraphs.join("\n\n"), filesChanged: [], turnFailed: true, errorText: "x".repeat(9_000) })
    expect(report.summary.length).toBeLessThanOrEqual(8_000)
  })
})

describe("task update for the orchestrator", () => {
  const base = { id: "t11", title: "T11 crawler", provider: "claude-code" as const, model: "sonnet", lastError: null, report: null }
  const LIMIT_ERROR = "You've hit your weekly limit · resets Nov 10, 5pm (UTC)"

  it("a failure on the provider's usage limit is one clear line, without the raw error", () => {
    const update = formatTaskUpdate({
      ...base, status: "failed", lastError: LIMIT_ERROR,
      report: buildFallbackReport({ assistantText: "", filesChanged: [], turnFailed: true, errorText: LIMIT_ERROR }),
      limit: 'Claude Code (claude-code) is limited until 10 Nov, 20:00 (Europe/Moscow): usage limit reached. The task\'s turn stopped on it; its chat and worktree are kept. Continue it on another provider: project_tasks action=retry {taskId: "t11", provider: …}.',
    })
    expect(update.split("\n")).toHaveLength(2)
    expect(update.startsWith(`${TASK_UPDATE_PREFIX} "T11 crawler" (t11, claude-code/sonnet) is failed.`)).toBe(true)
    expect(update).toContain("limited until 10 Nov, 20:00 (Europe/Moscow)")
    expect(update).toContain("action=retry")
    expect(update).not.toContain("weekly limit")
    expect(update).not.toContain("(UTC)")
  })

  it("names another failure once, not in the generated report and again as the error", () => {
    const update = formatTaskUpdate({
      ...base, status: "failed", lastError: "Provider crashed",
      report: buildFallbackReport({ assistantText: "", filesChanged: [], turnFailed: true, errorText: "Provider crashed" }),
    })
    expect(update.match(/Provider crashed/g)).toHaveLength(1)
    const reported = formatTaskUpdate({ ...base, status: "needs_input", lastError: "Interrupted", report: { status: "blocked", summary: "Need a key", filesChanged: [], tests: [], nextSteps: [] } })
    expect(reported).toContain("Error: Interrupted")
  })

  it("a follow-up turn without task_report keeps the agent's earlier report and says what the turn left", () => {
    const update = formatTaskUpdate({
      ...base, status: "done",
      report: { status: "completed", summary: "Crawler done, 4.5k chars of detail", filesChanged: ["crawler.py"], tests: [], nextSteps: [] },
      earlierReport: true,
      unreported: "The agent did not call task_report. Its last message:\n\nRenamed the flag.",
    })
    const lines = update.split("\n")
    expect(lines[1]).toBe("The agent did not call task_report. Its last message:")
    expect(update).toContain("Renamed the flag.")
    expect(update).toContain("Earlier report (completed): Crawler done, 4.5k chars of detail")
    expect(update).not.toContain("\nReport (")
  })

  it("a failed follow-up names its error once beside the earlier report, and a running turn marks the stored report as earlier", () => {
    const earlier = { status: "completed" as const, summary: "Crawler done", filesChanged: [], tests: [], nextSteps: [] }
    const failed = formatTaskUpdate({
      ...base, status: "failed", lastError: "Provider crashed", report: earlier, earlierReport: true,
      unreported: buildFallbackReport({ assistantText: "", filesChanged: [], turnFailed: true, errorText: "Provider crashed" }).summary,
    })
    expect(failed.match(/Provider crashed/g)).toHaveLength(1)
    expect(failed).toContain("Earlier report (completed): Crawler done")
    const stalled = formatTaskUpdate({ ...base, status: "stalled", report: earlier, earlierReport: true })
    expect(stalled).toContain("is stalled")
    expect(stalled).toContain("Earlier report (completed): Crawler done")
  })
})
