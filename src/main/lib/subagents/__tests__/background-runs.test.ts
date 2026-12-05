import { describe, expect, it } from "vitest"
import type { SubagentRunSnapshot } from "../../../../shared/subagent-activity"
import type { RunRecord } from "../../runs/registry"
import { runEngineOf, sameReportedModel, toBackgroundRun } from "../background-runs"

const row = (patch: Partial<RunRecord> = {}): RunRecord => ({
  id: "run-1", clientMessageId: "task:abc", requestHash: "hash", subChatId: "sub-1", chatId: "chat-1",
  target: "subagent", provider: "codex", status: "running", ownerEpoch: 1, lastSeq: 4,
  providerSessionId: null, errorText: null, uncertainty: null,
  acceptedAt: 1_000, startedAt: 1_100, finishedAt: null, createdAt: 1_000, updatedAt: 1_500,
  parentRunId: "parent-1", resolvedModel: null, ...patch,
})

const snapshot = (patch: Partial<SubagentRunSnapshot> = {}): SubagentRunSnapshot => ({
  runId: "run-1", agentName: "Explore", provider: "codex", status: "running",
  createdAt: 1_000, startedAt: 1_100, lastActivityAt: 1_400, events: [], ...patch,
})

describe("background subagent runs", () => {
  it("overlays the live snapshot on a running row", () => {
    const run = toBackgroundRun(
      row(),
      { agentName: "Explore", requestedSelection: { description: "Find the login bug" } },
      snapshot({
        status: "stalled",
        currentTool: "Read",
        events: [
          { seq: 1, at: 1_200, type: "text-delta", text: "Looking at auth.ts" },
          { seq: 2, at: 1_300, type: "tool-start", toolCallId: "t1", toolName: "Read" },
          { seq: 3, at: 1_400, type: "text-delta", text: "x".repeat(400) },
        ],
      }),
    )
    expect(run).toMatchObject({
      runId: "run-1", parentRunId: "parent-1", chatId: "chat-1", provider: "codex", title: "Find the login bug",
      status: "stalled", statusReason: null, startedAt: 1_100, finishedAt: null, currentTool: "Read",
    })
    expect(run.outputTail).toBe(`…${"x".repeat(300)}`)

    // The watchdog stopped it; the durable row is still settling.
    expect(toBackgroundRun(row(), null, snapshot({ status: "stopped", statusReason: "stall-timeout", finishedAt: 1_600, currentTool: "Read" })))
      .toMatchObject({ status: "stopped", statusReason: "stall-timeout", finishedAt: 1_600, currentTool: null })
  })

  it("reads a run that finished before a restart from its durable row alone", () => {
    const finished = { finishedAt: 9_000, updatedAt: 9_000 }
    expect(toBackgroundRun(row({ status: "cancelled", errorText: "Parent Task cancelled", ...finished }), null))
      .toMatchObject({ status: "stopped", statusReason: "Parent Task cancelled", finishedAt: 9_000, currentTool: null, outputTail: null })
    expect(toBackgroundRun(row({ status: "completed", ...finished }), null))
      .toMatchObject({ status: "succeeded", statusReason: null, finishedAt: 9_000 })
    expect(toBackgroundRun(row({ status: "interrupted", errorText: "Interrupted by a runtime restart", ...finished }), null))
      .toMatchObject({ status: "interrupted", statusReason: "Interrupted by a runtime restart", finishedAt: 9_000 })
  })

  it("marks the run of a service job with its kind; an ordinary subagent has none", () => {
    expect(toBackgroundRun(row({ parentRunId: null }), { agentName: "structure.groups", requestedSelection: { description: "Group the actions" }, serviceJob: { kind: "structure.groups", title: "Group the actions" } }))
      .toMatchObject({ title: "Group the actions", parentRunId: null, serviceJobKind: "structure.groups" })
    expect(toBackgroundRun(row(), { agentName: "Explore" }).serviceJobKind).toBeNull()
  })

  it("titles a run by its Task description, else by its agent", () => {
    expect(toBackgroundRun(row(), { agentName: "Explore" }).title).toBe("Explore")
    expect(toBackgroundRun(row(), { agentName: "Explore" }, snapshot({ taskTitle: "Review the diff" })).title).toBe("Review the diff")
    expect(toBackgroundRun(row(), { requestedSelection: { description: "  " } }, snapshot({ agentName: "reviewer" })).title).toBe("reviewer")
    expect(toBackgroundRun(row(), null).title).toBe("Субагент")
  })

  it("model: the durable input when the engine reported nothing else (survives a restart), then what the engine reported, then the live snapshot", () => {
    const finished = row({ status: "completed", finishedAt: 2_000 })
    expect(toBackgroundRun(finished, { model: "gpt-6-luna[high]", effort: "high" })).toMatchObject({ model: "gpt-6-luna[high]", effort: "high" })
    expect(toBackgroundRun(row({ resolvedModel: "claude-opus-5-5" }), {})).toMatchObject({ model: "claude-opus-5-5", effort: null })
    expect(toBackgroundRun(row(), {}, snapshot({ model: "k2" }))).toMatchObject({ model: "k2" })
    // What the engine reports live is the model that runs: it replaces a different asked one (and the ask is kept), a blank value is no model
    expect(toBackgroundRun(row(), { model: "opus" }, snapshot({ model: "k2" }))).toMatchObject({ model: "k2", askedModel: "opus" })
    expect(toBackgroundRun(row(), { model: "  " }).model).toBeNull()
  })

  it("model: an old record without any model or input reads as unknown, no crash", () => {
    expect(runEngineOf({ resolvedModel: null }, null)).toEqual({ model: null, effort: null })
    expect(toBackgroundRun(row(), null)).toMatchObject({ model: null, effort: null })
  })

  it("model: the engine's own default that Gora could read comes from the selection", () => {
    expect(runEngineOf({ resolvedModel: null }, { selection: { provider: "kimi", reportedModel: "kimi-code/k3" } }).model).toBe("kimi-code/k3")
    expect(runEngineOf({ resolvedModel: null }, { model: "k2", selection: { reportedModel: "kimi-code/k3" } }).model).toBe("k2")
  })

  it("model: what the engine reported at run time outranks the pre-run guess", () => {
    const input = { selection: { reportedModel: "kimi-code/k3" } }
    expect(runEngineOf({ resolvedModel: "kimi-code/k4" }, input).model).toBe("kimi-code/k4")
    expect(runEngineOf({ resolvedModel: null }, input, { model: "live" }).model).toBe("live")
  })

  it("model: the label shows the model the engine reported when it is not the one asked for, and says what was asked", () => {
    // Asked for one model, the engine ran another (a dead model it replaced, its own default).
    expect(runEngineOf({ resolvedModel: "gpt-6-luna" }, { model: "gpt-6.1-sol", effort: "high" })).toEqual({ model: "gpt-6-luna", effort: "high", askedModel: "gpt-6.1-sol" })
    expect(runEngineOf({ resolvedModel: null }, { model: "gpt-6.1-sol" }, { model: "live-model" })).toEqual({ model: "live-model", effort: null, askedModel: "gpt-6.1-sol" })
    const run = toBackgroundRun(row({ resolvedModel: "claude-sonnet-5-5" }), { model: "claude-opus-5-5" })
    expect(run).toMatchObject({ model: "claude-sonnet-5-5", askedModel: "claude-opus-5-5" })
  })

  it("model: the same model under another spelling keeps the asked label (alias, level tag), no «asked» note", () => {
    expect(runEngineOf({ resolvedModel: "claude-opus-5-5" }, { model: "opus" })).toEqual({ model: "opus", effort: null })
    expect(runEngineOf({ resolvedModel: "gpt-6-luna" }, { model: "gpt-6-luna[high]" })).toEqual({ model: "gpt-6-luna[high]", effort: null })
    expect(sameReportedModel("gpt-5", "gpt-5.1")).toBe(false)
    expect(sameReportedModel("opus", "claude-opus-5-5")).toBe(true)
    expect(sameReportedModel("sonnet", "claude-opus-5-5")).toBe(false)
  })
})
