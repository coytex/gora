/**
 * The plan card in the chat shows the whole plan. Regression: after an Edit of the plan file the card rendered
 * only the Edit's `new_string` (a lone table row without its header), which looked like a broken plan.
 * Synthetic sample, shaped like the case: a plan with a task table, rewritten by Edits.
 */
import { describe, expect, it } from "vitest"
import { planFileOpsFromMessages, planTurnVersion, resolvePlanCardContent, samePlanFileOps, type PlanFileOp } from "../plan-card-content"

const PLAN_FILE = [
  "# Plan: contract review assistant",
  "",
  "## Tasks",
  "",
  "| # | Task | Agent | Folder |",
  "|---|------|-------|--------|",
  "| T1 | Ingest sample documents | codex | `ingest/` |",
  "| T2 | Eval harness and golden set (40 questions) | claude-code | `eval/` |",
  "",
  "## Open questions",
  "- Decided: pilot in one region",
].join("\n")

const TABLE_ROW_EDIT = {
  file_path: "/profile/claude-sessions/sub/plans/sample-plan.md",
  old_string: "| T2 | Eval harness | claude-code | `eval/` |",
  new_string: "| T2 | Eval harness and golden set (40 questions) | claude-code | `eval/` |",
}

describe("plan card content", () => {
  it("shows the plan file, not the Edit fragment, once the Edit is done", () => {
    const content = resolvePlanCardContent({ isWrite: false, isPending: false, input: TABLE_ROW_EDIT, fileContent: PLAN_FILE })
    expect(content).toBe(PLAN_FILE)
    expect(content).toContain("| # | Task | Agent | Folder |")
  })

  it("shows nothing while the plan file loads, the change itself when the file cannot be read", () => {
    // Loading: nothing rather than a headless table row (it is replaced by the plan a moment later)
    expect(resolvePlanCardContent({ isWrite: false, isPending: false, input: TABLE_ROW_EDIT, fileContent: undefined })).toBe("")
    expect(resolvePlanCardContent({ isWrite: false, isPending: false, input: TABLE_ROW_EDIT, fileContent: "" })).toBe("")
    // Gone or unreadable: the card still says what changed instead of going blank
    expect(resolvePlanCardContent({ isWrite: false, isPending: false, input: TABLE_ROW_EDIT, fileUnavailable: true })).toBe(TABLE_ROW_EDIT.new_string)
  })

  it("streams the fragment only while the Edit is running and no copy of the plan is at hand", () => {
    expect(resolvePlanCardContent({ isWrite: false, isPending: true, input: TABLE_ROW_EDIT })).toBe(TABLE_ROW_EDIT.new_string)
    expect(resolvePlanCardContent({ isWrite: false, isPending: true, input: TABLE_ROW_EDIT, fileContent: PLAN_FILE })).toBe(PLAN_FILE)
  })

  it("shows a Write's own content (the whole plan as written in that turn)", () => {
    expect(resolvePlanCardContent({ isWrite: true, isPending: false, input: { content: PLAN_FILE }, fileContent: "newer" })).toBe(PLAN_FILE)
    expect(resolvePlanCardContent({ isWrite: true, isPending: true, input: {} })).toBe("")
  })
})

const PATH = TABLE_ROW_EDIT.file_path
const V1 = ["# Plan", "", "| T1 | Ingest | codex |", "| T2 | Eval | claude-code |"].join("\n")
const write = (id: string, content: string): PlanFileOp => ({ toolCallId: id, kind: "write", filePath: PATH, content, applied: true })
const edit = (id: string, oldString: string, newString: string, extra: Partial<PlanFileOp> = {}): PlanFileOp =>
  ({ toolCallId: id, kind: "edit", filePath: PATH, oldString, newString, applied: true, ...extra })
// Turn 1 writes the plan, turn 2 renames T2, turn 3 adds T3
const OPS = [
  write("w1", V1),
  edit("e2", "| T2 | Eval | claude-code |", "| T2 | Eval harness (40 questions) | claude-code |"),
  edit("e3", "| T2 | Eval harness (40 questions) | claude-code |", "| T2 | Eval harness (40 questions) | claude-code |\n| T3 | Report | codex |"),
]
const V2 = V1.replace("| T2 | Eval | claude-code |", "| T2 | Eval harness (40 questions) | claude-code |")
const V3 = V2 + "\n| T3 | Report | codex |"

describe("the plan of each turn (older «План обновлён» cards)", () => {
  it("rebuilds an earlier Edit's plan forward from the Write, not the current file", () => {
    expect(planTurnVersion(OPS, "e2", V3)).toEqual({ content: V2, latest: false })
    expect(planTurnVersion(OPS, "e3", V3)).toEqual({ content: V3, latest: true })
    const card = resolvePlanCardContent({ isWrite: false, isPending: false, input: { new_string: "x" }, fileContent: V3, turn: planTurnVersion(OPS, "e2", V3) })
    expect(card).toBe(V2)
    expect(card).not.toContain("T3")
  })

  it("rebuilds backward from the file when the Write is not loaded (older messages paged out)", () => {
    const withoutWrite = OPS.slice(1)
    expect(planTurnVersion(withoutWrite, "e2", V3)).toEqual({ content: V2, latest: false })
    expect(planTurnVersion(withoutWrite, "e3", V3)).toEqual({ content: V3, latest: true })
  })

  it("never shows a newer plan on an earlier card it cannot rebuild", () => {
    // No Write loaded and the file was changed by hand: the later Edit no longer matches
    const turn = planTurnVersion(OPS.slice(1), "e2", "edited by hand")
    expect(turn).toEqual({ content: null, latest: false })
    expect(resolvePlanCardContent({ isWrite: false, isPending: false, input: { new_string: "fragment" }, fileContent: "edited by hand", turn })).toBe("fragment")
  })

  it("skips failed Edits and keeps the latest card on the file", () => {
    const ops = [...OPS, edit("e4", "missing", "never applied", { applied: false })]
    expect(planTurnVersion(ops, "e3", V3)).toEqual({ content: V3, latest: true })
    expect(planTurnVersion(ops, "e4", V3)).toEqual({ content: null, latest: true })
  })

  it("does not rebuild across a later Write and ignores other plan files", () => {
    const ops = [...OPS.slice(1), write("w9", "# New plan"), { ...edit("o1", "a", "b"), filePath: "/other/plans/plan.md" }]
    expect(planTurnVersion(ops, "e2", "# New plan")).toEqual({ content: null, latest: false })
    expect(planTurnVersion(ops, "w9", "# New plan")?.latest).toBe(true)
  })

  it("reads the plan operations from the chat's messages", () => {
    const messages = [
      { role: "user", parts: [{ type: "text" }] },
      { role: "assistant", parts: [
        { type: "tool-Write", toolCallId: "w1", state: "output-available", input: { file_path: PATH, content: V1 } },
        { type: "tool-Edit", toolCallId: "x", state: "output-available", input: { file_path: "/src/app.ts", old_string: "a", new_string: "b" } },
      ] },
      null,
      { role: "assistant", parts: [
        { type: "tool-Edit", toolCallId: "e2", state: "output-error", input: { file_path: PATH, old_string: "a", new_string: "b" } },
        { type: "tool-Edit", toolCallId: "e3", state: "input-streaming", input: { file_path: PATH, old_string: "c" } },
      ] },
    ]
    const ops = planFileOpsFromMessages(messages, (path) => path.includes("/plans/"))
    expect(ops.map((op) => [op.toolCallId, op.kind, op.applied])).toEqual([["w1", "write", true], ["e2", "edit", false], ["e3", "edit", false]])
    expect(samePlanFileOps(ops, planFileOpsFromMessages(messages, (path) => path.includes("/plans/")))).toBe(true)
    expect(samePlanFileOps(ops, ops.slice(1))).toBe(false)
  })
})
