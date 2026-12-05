import { describe, expect, it } from "vitest"
import type { BackgroundRun } from "../../../../main/lib/subagents/background-runs"
import { withLimitTag } from "../../../../shared/usage-limits-parse"
import { buildBackgroundTasks } from "../model"

const failed = (statusReason: string): BackgroundRun => ({
  runId: "r1", parentRunId: "turn", chatId: "main", provider: "codex", model: null, effort: null, agentName: "worker", title: "Subagent",
  status: "failed", statusReason, startedAt: 2_000, finishedAt: 5_000, currentTool: null, outputTail: null,
})
const row = (statusReason: string) => buildBackgroundTasks({ chatId: "main", tasks: [], ownTask: null, runs: [failed(statusReason)], hiddenBeforeAt: null }).finished[0]!

describe("a subagent run that failed on its provider's usage limit", () => {
  it("shows «Лимит Codex исчерпан до …» instead of the raw error, and the full text in the details", () => {
    const resetsAt = Date.now() + 3 * 86_400_000
    const text = withLimitTag("You’ve hit your usage limit. Upgrade to Plus to continue using Codex, or try again later.", { kind: "usage", family: "codex", windowKind: null, resetsAt })
    const item = row(text)
    expect(item.reason).toMatch(/^Лимит Codex исчерпан до /)
    expect(item.output).toBe("You’ve hit your usage limit. Upgrade to Plus to continue using Codex, or try again later.")
  })

  it("keeps the generic error line for other failures", () => {
    expect(row("The model refused the request").reason).toContain("The model refused the request")
  })
})
