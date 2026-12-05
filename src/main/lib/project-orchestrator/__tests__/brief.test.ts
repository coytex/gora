import { describe, expect, it } from "vitest"
import {
  buildFallbackReport,
  combineTaskUpdates,
  deterministicTaskChatId,
  extractAssistantTextFromMessages,
  findScopeOverlaps,
  findSharedFiles,
  formatTaskUpdate,
  renderTaskBrief,
  scopePathsOverlap,
  statusAfterTurn,
  TASK_UPDATE_PREFIX,
} from "../brief"

describe("project task brief", () => {
  it("derives a stable task chat id per orchestrator and key", () => {
    const a = deterministicTaskChatId("chat-1", "fix-auth")
    expect(a).toBe(deterministicTaskChatId("chat-1", "fix-auth"))
    expect(a).not.toBe(deterministicTaskChatId("chat-1", "fix-billing"))
    expect(a).not.toBe(deterministicTaskChatId("chat-2", "fix-auth"))
    expect(a.startsWith("task-")).toBe(true)
  })

  it("renders every brief section and the delivery instruction", () => {
    const text = renderTaskBrief(
      "Fix login",
      {
        objective: "Users can log in again",
        context: "OAuth broke after the refactor",
        inputFiles: ["src/auth.ts"],
        constraints: ["Keep the public API"],
        successCriteria: ["Tests pass"],
        expectedOutput: "A fix with a regression test",
      },
      ["src/auth"],
    )
    expect(text).toContain("# Fix login")
    expect(text).toContain("## Objective\nUsers can log in again")
    expect(text).toContain("- src/auth.ts")
    expect(text).toContain("## Scope (paths you may change)\n- src/auth")
    expect(text).toContain("task_report")
  })

  it("detects overlapping scopes by directory prefix", () => {
    expect(scopePathsOverlap("src/auth", "src/auth/login.ts")).toBe(true)
    expect(scopePathsOverlap("./src/auth/", "src/auth/**")).toBe(true)
    expect(scopePathsOverlap("src/auth", "src/authz")).toBe(false)
    const overlaps = findScopeOverlaps(["src/ui"], [
      { id: "t1", title: "UI polish", scopePaths: ["src/ui/button.tsx"] },
      { id: "t2", title: "DB", scopePaths: ["src/db"] },
    ])
    expect(overlaps).toEqual([{ taskId: "t1", title: "UI polish", paths: ["src/ui/button.tsx"] }])
  })

  it("lists files changed by more than one task", () => {
    expect(
      findSharedFiles([
        { taskId: "a", files: ["src/x.ts", "src/y.ts"] },
        { taskId: "b", files: ["./src/x.ts"] },
      ]),
    ).toEqual([{ file: "src/x.ts", taskIds: ["a", "b"] }])
  })

  it("maps turn outcome and report to a task status", () => {
    expect(statusAfterTurn({ turnFailed: true, report: null })).toBe("failed")
    expect(statusAfterTurn({ turnFailed: false, report: null })).toBe("done")
    const blocked = { status: "blocked" as const, summary: "Need a key", filesChanged: [], tests: [], nextSteps: [] }
    expect(statusAfterTurn({ turnFailed: false, report: blocked })).toBe("needs_input")
    expect(statusAfterTurn({ turnFailed: true, report: blocked })).toBe("needs_input")
  })

  it("builds a generated fallback report", () => {
    const report = buildFallbackReport({
      assistantText: "Changed the login flow.",
      filesChanged: ["src/auth.ts"],
      turnFailed: false,
    })
    // Gora wrote it, the agent did not say it is finished: never "completed".
    expect(report).toMatchObject({ status: "partial", generated: true, filesChanged: ["src/auth.ts"] })
    const failed = buildFallbackReport({ assistantText: "", filesChanged: [], turnFailed: true, errorText: "boom" })
    expect(failed.status).toBe("blocked")
    expect(failed.summary).toContain("boom")
  })

  it("formats and batches task updates for the orchestrator", () => {
    const update = formatTaskUpdate({
      id: "t1",
      title: "Fix login",
      provider: "kimi",
      model: null,
      status: "done",
      lastError: null,
      report: { status: "completed", summary: "Fixed", filesChanged: ["a.ts"], tests: [], nextSteps: [] },
    })
    expect(update.startsWith(TASK_UPDATE_PREFIX)).toBe(true)
    expect(update).toContain("kimi")
    expect(update).toContain("Files changed: a.ts")
    expect(combineTaskUpdates([update])).toBe(update)
    const combined = combineTaskUpdates([update, `${TASK_UPDATE_PREFIX} other`])
    expect(combined).toContain("2 task updates")
  })

  it("extracts the last assistant text", () => {
    expect(
      extractAssistantTextFromMessages([
        { role: "assistant", parts: [{ type: "text", text: "first" }] },
        { role: "user", parts: [{ type: "text", text: "q" }] },
        { role: "assistant", parts: [{ type: "tool-x" }, { type: "text", text: "last" }] },
      ]),
    ).toBe("last")
  })
})
