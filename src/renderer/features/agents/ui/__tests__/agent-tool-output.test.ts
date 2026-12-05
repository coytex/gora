/**
 * The output of a tool part in the shapes the engines send it, read through one set of helpers
 * (parts sampled from saved chats: tool-part-fixtures.ts).
 */
import { describe, expect, it } from "vitest"
import {
  formatToolDuration,
  getBashResult,
  getToolOutputText,
  getToolTiming,
  hasRecordedOutput,
  isHiddenToolPart,
  lineDiff,
  oneLine,
  toolOutputText,
  unwrapShellCommand,
} from "../agent-tool-utils"
import * as fx from "./tool-part-fixtures"

describe("toolOutputText", () => {
  it("reads strings, the usual keys and MCP content blocks", () => {
    expect(toolOutputText("plain")).toBe("plain")
    expect(toolOutputText({ stdout: "out", stderr: "err" })).toBe("out\nerr")
    expect(toolOutputText({ output: "o" })).toBe("o")
    expect(toolOutputText({ content: "c" })).toBe("c")
    expect(toolOutputText({ text: "t" })).toBe("t")
    expect(toolOutputText(fx.mcpList.output)).toContain('"tasks"')
    expect(toolOutputText({ result: { content: [{ type: "text", text: "wrapped" }] } })).toBe("wrapped")
    expect(toolOutputText([{ type: "content", content: { type: "text", text: "acp" } }])).toBe("acp")
  })

  it("reads Claude's Read and Glob objects as file text and a list of names", () => {
    expect(toolOutputText(fx.claudeRead.output)).toBe("export const a = 1\n")
    expect(toolOutputText({ filenames: ["a.ts", "b.ts"], numFiles: 2 })).toBe("a.ts\nb.ts")
  })

  it("says nothing for a bare status or only images", () => {
    expect(toolOutputText({ exit_code: 0 })).toBe("")
    expect(toolOutputText({ success: true })).toBe("")
    expect(toolOutputText(fx.kimiReadMedia.output.slice(1, 2))).toBe("")
    expect(toolOutputText(null)).toBe("")
    expect(toolOutputText(undefined)).toBe("")
  })

  it("getToolOutputText falls back to result and then the error text", () => {
    expect(getToolOutputText({ result: "r" })).toBe("r")
    expect(getToolOutputText(fx.mcpError)).toBe("Validation failed: title is too short")
    expect(getToolOutputText({ errorText: "boom" })).toBe("boom")
  })

  it("hasRecordedOutput tells an empty result from a missing one", () => {
    expect(hasRecordedOutput({ output: "" })).toBe(true)
    expect(hasRecordedOutput(fx.codexBashNoOutput)).toBe(false)
    expect(hasRecordedOutput(fx.codexBashExit)).toBe(true)
  })
})

describe("getBashResult", () => {
  it("Claude Code: stdout, stderr and exit code from the object", () => {
    const r = getBashResult({ ...fx.claudeBash, output: { stdout: "x", stderr: "w", exitCode: 3 } })
    expect(r).toMatchObject({ stdout: "x", stderr: "w", exitCode: 3, hasText: true })
    expect(getBashResult(fx.claudeBash)).toMatchObject({ stdout: "a.ts\nb.ts\n12 README.md", exitCode: null })
  })

  it("Kimi: a string output is the stdout (it used to be blank)", () => {
    const r = getBashResult(fx.kimiBash)
    expect(r.stdout).toContain("v22.1.0")
    expect(r.hasText).toBe(true)
    expect(r.recorded).toBe(true)
  })

  it("Kimi: «Command executed successfully» is a clean empty run with exit code 0", () => {
    expect(getBashResult(fx.kimiBashSilent)).toMatchObject({ stdout: "", exitCode: 0, hasText: false, recorded: true })
  })

  it("flags a failure that came as a string: output-error keeps its text and gets an exit code", () => {
    const claude = getBashResult(fx.claudeBashError)
    expect(claude.exitCode).toBe(1)
    expect(claude.stderr).toContain("Blocked")
    expect(getBashResult(fx.kimiBashFailed).exitCode).toBe(2)
  })

  it("Codex: nothing recorded vs only an exit code", () => {
    expect(getBashResult(fx.codexBashNoOutput)).toMatchObject({ recorded: false, hasText: false, exitCode: null })
    expect(getBashResult(fx.codexBashExit)).toMatchObject({ recorded: true, hasText: false, exitCode: 1 })
  })

  it("unwraps the shell Codex runs the command in", () => {
    expect(unwrapShellCommand("/bin/bash -lc 'cat a.md'")).toBe("cat a.md")
    expect(unwrapShellCommand("/bin/zsh -lc \"ls -la\"")).toBe("ls -la")
    expect(unwrapShellCommand("ls")).toBe("ls")
    expect(getBashResult(fx.codexBashNoOutput).command).toContain("/bin/bash -lc")
  })
})

describe("getToolTiming and formatToolDuration", () => {
  const t = (key: string, params?: Record<string, string | number>) => `${key}:${Object.values(params ?? {}).join(",")}`

  it("reads startedAt / endedAt from the part or the provider metadata", () => {
    expect(getToolTiming(fx.claudeBash).durationMs).toBe(1200)
    const viaMeta = { callProviderMetadata: { custom: { startedAt: 1000 } }, resultProviderMetadata: { custom: { endedAt: 3500 } } }
    expect(getToolTiming(viaMeta)).toMatchObject({ startedAt: 1000, endedAt: 3500, durationMs: 2500 })
    expect(getToolTiming(fx.claudeTask).durationMs).toBe(65_000)
    expect(getToolTiming(fx.kimiBash).durationMs).toBeUndefined()
  })

  it("formats milliseconds, seconds and minutes through the language pack", () => {
    expect(formatToolDuration(320, t)).toBe("chatTools.usage.ms:320")
    expect(formatToolDuration(1200, t, "en")).toBe("chatTools.usage.seconds:1.2")
    expect(formatToolDuration(1200, t, "ru")).toBe("chatTools.usage.seconds:1,2")
    expect(formatToolDuration(65_000, t)).toBe("chatTools.usage.minutes:1,5")
    expect(formatToolDuration(undefined, t)).toBe("")
    expect(formatToolDuration(10, t)).toBe("")
  })
})

describe("isHiddenToolPart", () => {
  it("hides approval reviews, MCP startup and nameless MCP calls", () => {
    expect(isHiddenToolPart(fx.guardianReview)).toBe(true)
    expect(isHiddenToolPart(fx.startupNoise)).toBe(true)
    expect(isHiddenToolPart(fx.opaqueMcp)).toBe(true)
  })

  it("keeps everything else", () => {
    expect(isHiddenToolPart(fx.claudeBash)).toBe(false)
    expect(isHiddenToolPart(fx.mcpList)).toBe(false)
    expect(isHiddenToolPart({ type: "text", text: "x" })).toBe(false)
    expect(isHiddenToolPart({ ...fx.opaqueMcp, input: { toolName: "MCP: tool", args: { action: "list" } } })).toBe(false)
  })
})

describe("oneLine", () => {
  it("keeps the first non-empty line, cut at the limit", () => {
    expect(oneLine("\n  first\nsecond")).toBe("first")
    expect(oneLine("x".repeat(30), 10)).toBe("xxxxxxxxx…")
    expect(oneLine(undefined)).toBe("")
  })
})

describe("lineDiff", () => {
  it("keeps the common lines as context and marks only what changed", () => {
    expect(lineDiff("a\nb\nc\nd", "a\nB\nc\nd\ne")).toEqual([
      { type: "context", text: "a" },
      { type: "removed", text: "b" },
      { type: "added", text: "B" },
      { type: "context", text: "c" },
      { type: "context", text: "d" },
      { type: "added", text: "e" },
    ])
    expect(lineDiff("", "x\ny").map((l) => l.type)).toEqual(["added", "added"])
    expect(lineDiff("x", "").map((l) => l.type)).toEqual(["removed"])
  })

  it("a very large change falls back to removed then added without building a table", () => {
    const old = Array.from({ length: 2000 }, (_, i) => `o${i}`).join("\n")
    const next = Array.from({ length: 2000 }, (_, i) => `n${i}`).join("\n")
    const diff = lineDiff(old, next)
    expect(diff).toHaveLength(4000)
    expect(diff[0]!.type).toBe("removed")
  })
})
