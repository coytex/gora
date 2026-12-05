import { describe, expect, it } from "vitest"
import { AgentToolRegistry, countSearchResults, editDiffStat, getToolStatus } from "../agent-tool-registry"
import { normalizeToolPartCached } from "../../main/normalize-tool-part"
import * as fx from "./tool-part-fixtures"

const norm = (part: unknown) => normalizeToolPartCached(part as any)
const title = (part: unknown) => AgentToolRegistry[(norm(part) as any).type]!.title(norm(part))

describe("getToolStatus", () => {
  it("a saved part (state result) is done, not running", () => {
    expect(getToolStatus(fx.claudeBash, "ready")).toMatchObject({ isPending: false, isError: false, isInterrupted: false })
  })

  it("a step without a result in a finished run is interrupted, not a spinner", () => {
    expect(getToolStatus(fx.pendingBash, "ready")).toMatchObject({ isPending: false, isInterrupted: true })
    expect(getToolStatus(fx.pendingBash, "streaming")).toMatchObject({ isPending: true, isInterrupted: false })
  })

  it("errors: output-error, an error text, success:false, a non-zero exit", () => {
    expect(getToolStatus(fx.claudeBashError, "ready").isError).toBe(true)
    expect(getToolStatus(fx.mcpError, "ready").isError).toBe(true)
    expect(getToolStatus({ type: "tool-Skill", state: "result", output: { success: false } }, "ready").isError).toBe(true)
    expect(getToolStatus({ ...fx.claudeBash, output: { stdout: "", exitCode: 2 } }, "ready").isError).toBe(true)
    expect(getToolStatus(fx.codexBashExit, "ready").isError).toBe(true)
    expect(getToolStatus(fx.kimiBashSilent, "ready").isError).toBe(false)
    expect(getToolStatus(fx.codexBashNoOutput, "ready").isError).toBe(false)
  })
})

describe("Grep and Glob counts", () => {
  it("count the lines of a string output instead of saying «no matches»", () => {
    expect(countSearchResults(norm(fx.kimiGrep), "grep")).toEqual({ kind: "files", count: 3 })
    expect(countSearchResults(norm(fx.kimiGlob), "glob")).toEqual({ kind: "files", count: 2 })
    expect(title(fx.kimiGrep)).not.toBe(AgentToolRegistry["tool-Grep"]!.title({ state: "result", output: { numFiles: 0 } }))
  })

  it("«no matches» only when the engine says so", () => {
    expect(countSearchResults(norm(fx.kimiGrepNone), "grep")).toEqual({ kind: "none" })
    expect(countSearchResults({ output: { numFiles: 0, numLines: 0, mode: "content" }, input: {} }, "grep")).toEqual({ kind: "none" })
  })

  it("an exit status alone gives no count at all", () => {
    expect(countSearchResults(norm(fx.codexGrepExit), "grep")).toEqual({ kind: "unknown" })
    expect(title(fx.codexGrepExit)).toBe("Искал")
  })

  it("keeps the counted object of Claude Code", () => {
    expect(countSearchResults({ output: { numFiles: 4, filenames: ["a"], mode: "files_with_matches" }, input: {} }, "grep")).toEqual({ kind: "files", count: 4 })
    expect(countSearchResults({ output: { totalFiles: 2 }, input: {} }, "glob")).toEqual({ kind: "files", count: 2 })
  })
})

describe("titles and targets", () => {
  it("one line target for a multi-line command", () => {
    const part = norm(fx.kimiBash)
    const target = AgentToolRegistry["tool-Bash"]!.subtitle!(part)
    expect(target).toBe("node --version; git log --oneline -3")
    expect(target).not.toContain("\n")
  })

  it("Codex's shell wrapper is dropped from the target", () => {
    expect(AgentToolRegistry["tool-Bash"]!.subtitle!(norm(fx.codexBashNoOutput))).toBe("cat docs/NOTES.md")
  })

  it("a saved Bash reads «Выполнил команду», not the running wording", () => {
    expect(title(fx.claudeBash)).toBe("Выполнил команду")
  })

  it("Edit shows the file and the +/− as numbers, not HTML", () => {
    const edit = norm(fx.claudeEdit)
    expect(AgentToolRegistry["tool-Edit"]!.subtitle!(edit)).toBe("PLAN.md")
    expect(editDiffStat(edit)).toEqual({ added: 2, removed: 1 })
    expect(editDiffStat(norm(fx.kimiEdit))).toEqual({ added: 2, removed: 1 })
    expect(AgentToolRegistry["tool-Edit"]!.subtitle!(norm(fx.kimiEdit))).toBe("types.ts")
    expect(AgentToolRegistry["tool-Write"]!.stat!(norm(fx.claudeWrite))).toEqual({ added: 5, removed: 0 })
  })

  it("media reads say so", () => {
    expect(title(fx.kimiReadMedia)).toBe("Посмотрел изображение")
  })
})
