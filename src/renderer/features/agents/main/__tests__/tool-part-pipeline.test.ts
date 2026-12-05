/**
 * Tool parts of Claude Code, Kimi and Codex through the normalization the chat applies, and the grouping of the
 * read-only ones (parts: ui/__tests__/tool-part-fixtures.ts, sampled from saved chats).
 */
import { describe, expect, it } from "vitest"
import * as fx from "../../ui/__tests__/tool-part-fixtures"
import { groupExploringTools } from "../group-tool-parts"
import { findAnswerStartIndex } from "../message-collapse"
import { normalizeToolPartCached } from "../normalize-tool-part"

const norm = (part: unknown) => normalizeToolPartCached(part as any)

describe("normalizeToolPartCached", () => {
  it("Kimi Edit and Write get file_path from path (verified key: args.path)", () => {
    expect(norm(fx.kimiEdit).input.file_path).toBe("src/core/types.ts")
    expect(norm(fx.kimiWrite).input.file_path).toBe("src/new.test.ts")
    expect(norm(fx.kimiEdit).input.old_string).toContain("export const A")
  })

  it("Kimi families land on canonical tools", () => {
    expect(norm(fx.kimiFetchUrl)).toMatchObject({ type: "tool-WebFetch", input: { url: "https://example.com/docs/api.md" } })
    expect(norm(fx.kimiTodoList)).toMatchObject({ type: "tool-TodoWrite" })
    expect(norm(fx.kimiTodoList).input.todos.map((t: any) => t.status)).toEqual(["completed", "in_progress", "pending"])
    expect(norm(fx.kimiReadMedia)).toMatchObject({ type: "tool-Read", input: { file_path: "/work/shots/final.png", _media: true } })
    expect(norm(fx.kimiBash).input.command).toContain("node --version")
    expect(norm(fx.kimiGrep)).toMatchObject({ type: "tool-Grep", input: { pattern: "Foo", path: "src" } })
    expect(norm(fx.kimiRead).input.file_path).toBe("docs/PLAN.md")
  })

  it("Codex families land on canonical tools", () => {
    expect(norm(fx.codexWebOpen)).toMatchObject({ type: "tool-WebFetch", input: { url: "https://example.com/release-notes" } })
    expect(norm(fx.codexViewImage)).toMatchObject({ type: "tool-Read", input: { file_path: "/work/brand/mark.png", _media: true } })
    expect(norm(fx.codexBashAsType)).toMatchObject({ type: "tool-Bash" })
    expect(norm(fx.codexBashNoOutput)).toMatchObject({ type: "tool-Bash" })
  })

  it("unknown tools stay as they are, for the generic row", () => {
    expect(norm(fx.codexEditingFiles).type).toBe("tool-Editing files")
    expect(norm(fx.codexSubagent).type).toContain("Interact with subagent")
    expect(norm(fx.unknownTool).type).toBe("tool-Workflow")
  })

  it("Claude Code parts are returned untouched", () => {
    expect(norm(fx.claudeBash)).toBe(fx.claudeBash)
    expect(norm(fx.claudeEdit)).toBe(fx.claudeEdit)
  })
})

describe("groupExploringTools", () => {
  const none = new Set<string>()
  const read = (id: string) => norm({ ...fx.claudeRead, toolCallId: id })

  it("two or more read-only steps fold into one group; a single one stays a row", () => {
    const grouped = groupExploringTools([read("a"), read("b"), norm(fx.kimiGrep), norm(fx.claudeBash), read("c")], none)
    expect(grouped.map((g) => g.type)).toEqual(["exploring-group", "tool-Bash", "tool-Read"])
    expect(grouped[0].parts).toHaveLength(3)
  })

  it("ToolSearch and Skill are read-only too", () => {
    const grouped = groupExploringTools([norm(fx.claudeToolSearch), norm(fx.claudeSkill)], none)
    expect(grouped).toHaveLength(1)
    expect(grouped[0].type).toBe("exploring-group")
  })

  it("a hidden approval review between two reads does not split them", () => {
    const grouped = groupExploringTools([read("a"), norm(fx.guardianReview), read("b")], none)
    expect(grouped).toHaveLength(1)
    expect(grouped[0].parts).toHaveLength(2)
  })

  it("nested steps of a subagent stay out of the group", () => {
    const nested = norm(fx.nestedRead)
    const grouped = groupExploringTools([read("a"), nested, read("b")], new Set([nested.toolCallId]))
    expect(grouped.map((g) => g.type)).toEqual(["tool-Read", "tool-Read", "tool-Read"])
  })
})

describe("answer start", () => {
  it("a hidden tool after the last visible step does not push the answer start", () => {
    const parts = [{ type: "tool-Read" }, { type: "text", text: "answer" }, norm(fx.guardianReview)]
    expect(findAnswerStartIndex(parts)).toBe(1)
  })
})

describe("OpenCode and Qwen steps stored as the library's proxy tool (owner screenshot: «acp.acp_provider_agent_dynamic_tool»)", () => {
  const CMD = "ls /srv/app/worktrees/proj/woodland/lib/gora-messages 2>&1 | head -30"
  const proxy = (title: string, args: Record<string, unknown>) => ({ toolCallId: "24c38b9b", toolName: title, args })

  it("the proxy type with a command title is a Bash with its stdout and exit code", () => {
    const part = norm({ type: "tool-acp.acp_provider_agent_dynamic_tool", toolCallId: "24c38b9b", state: "output-available", input: proxy(CMD, { command: CMD, cwd: "/srv/app" }), output: { output: "README.md\ncommon\n", metadata: { output: "README.md\ncommon\n", exit: 0, truncated: false } } })
    expect(part).toMatchObject({ type: "tool-Bash", input: { command: CMD }, output: { stdout: "README.md\ncommon\n", exit_code: 0 } })
  })

  it("a part saved under the start name (tool-read, tool-grep, tool-edit) gets the canonical tool and input", () => {
    expect(norm({ type: "tool-read", toolCallId: "r", state: "output-available", input: proxy("read", { filePath: "/srv/app/a.ts" }), output: { output: "<path>/srv/app/a.ts</path>\n<type>file</type>\n<content>\n1: x\n</content>" } }))
      .toMatchObject({ type: "tool-Read", input: { file_path: "/srv/app/a.ts" }, output: "1: x" })
    expect(norm({ type: "tool-grep", toolCallId: "g", state: "output-available", input: proxy("grep", { pattern: "TODO", path: "src" }), output: { output: "Found 1 match" } }))
      .toMatchObject({ type: "tool-Grep", input: { pattern: "TODO" } })
    expect(norm({ type: "tool-edit", toolCallId: "e", state: "output-available", input: proxy("edit", { filePath: "/srv/app/a.ts", oldString: "a", newString: "b" }), output: { output: "Edit applied successfully." } }))
      .toMatchObject({ type: "tool-Edit", input: { file_path: "/srv/app/a.ts", old_string: "a", new_string: "b" } })
  })

  it("Qwen's Shell step, empty args, takes the command from the title", () => {
    const part = norm({ type: "tool-Shell", toolCallId: "q", state: "output-available", input: proxy("Shell: git status --short (Show status)", {}), output: { type: "shell_result", exitCode: 0, output: " M a.ts\n" } })
    expect(part).toMatchObject({ type: "tool-Bash", input: { command: "git status --short", description: "Show status" }, output: { stdout: " M a.ts\n", exit_code: 0 } })
  })

  it("codex-style verb titles keep their own handling", () => {
    expect(norm({ type: "tool-acp.acp_provider_agent_dynamic_tool", toolCallId: "c", state: "input-available", input: proxy("Read README.md", { path: "README.md" }) }))
      .toMatchObject({ type: "tool-Read", input: { file_path: "README.md" } })
  })
})
