import { describe, expect, it } from "vitest"
import { buildDiff, buildToolDetails, formatToolInput, isLargeText, parsePatchText } from "../agent-tool-details-data"
import { normalizeToolPartCached } from "../../main/normalize-tool-part"
import * as fx from "./tool-part-fixtures"

const norm = (part: unknown) => normalizeToolPartCached(part as any)

describe("buildToolDetails", () => {
  it("Bash of Claude, Kimi and Codex: the command, the output of any shape, the exit status", () => {
    const claude = buildToolDetails(norm(fx.claudeBash))
    expect(claude).toMatchObject({ family: "bash", outputText: "a.ts\nb.ts\n12 README.md", recorded: true })
    expect(claude.inputText).toContain("wc -l README.md")

    const kimi = buildToolDetails(norm(fx.kimiBash))
    expect(kimi.outputText).toContain("22f0c52")
    expect(kimi.inputText).toBe("node --version; git log --oneline -3\necho done")

    const codex = buildToolDetails(norm(fx.codexBashNoOutput))
    expect(codex).toMatchObject({ family: "bash", recorded: false, outputText: "" })
    expect(codex.inputText).toBe("cat docs/NOTES.md")

    expect(buildToolDetails(norm(fx.codexBashExit))).toMatchObject({ exitCode: 1, recorded: true })
    expect(buildToolDetails(norm(fx.claudeBashError))).toMatchObject({ exitCode: 1 })
  })

  it("a Codex command whose title is its text still reads as a Bash", () => {
    const details = buildToolDetails(norm(fx.codexBashAsType))
    expect(details.family).toBe("bash")
    expect(details.inputText).toContain("cat app/src/Main.kt")
  })

  it("Edit: a diff, the file, the engine's one-line result", () => {
    const kimi = buildToolDetails(norm(fx.kimiEdit))
    expect(kimi.family).toBe("edit")
    expect(kimi.filePath).toBe("src/core/types.ts")
    expect(kimi.outputText).toBe("Replaced 1 occurrence in src/core/types.ts")
    // The unchanged first line stays as context; only the changed ones are marked.
    expect(kimi.diff).toEqual([
      { type: "context", text: "export const A = 1" },
      { type: "removed", text: "export const B = 2" },
      { type: "added", text: "export const B = 3" },
      { type: "added", text: "export const C = 4" },
    ])

    const claude = buildToolDetails(norm(fx.claudeEdit))
    expect(claude.diff).toEqual([
      { type: "removed", text: "Old line" },
      { type: "added", text: "New line" },
      { type: "added", text: "Second line" },
    ])
  })

  it("Write: every line added", () => {
    expect(buildToolDetails(norm(fx.kimiWrite)).diff!.every((line) => line.type === "added")).toBe(true)
    expect(buildToolDetails(norm(fx.claudeWrite)).diff![0]).toEqual({ type: "added", text: "# Notes" })
  })

  it("Read, search and web: input as key/value, the output as text", () => {
    const read = buildToolDetails(norm(fx.kimiRead))
    expect(read.family).toBe("read")
    expect(read.filePath).toBe("docs/PLAN.md")
    expect(read.outputText).toContain("Context line")
    expect(buildToolDetails(norm(fx.claudeRead)).outputText).toBe("export const a = 1\n")
    const grep = buildToolDetails(norm(fx.kimiGrep))
    expect(grep.family).toBe("search")
    expect(grep.inputText).toContain("pattern: Foo")
    expect(grep.outputText).toBe("src/a.ts\nsrc/b.ts\nsrc/c.ts")
    expect(buildToolDetails(norm(fx.kimiFetchUrl))).toMatchObject({ family: "web" })
  })

  it("MCP: the content blocks are unwrapped and the Gora marker stripped", () => {
    const list = buildToolDetails(norm(fx.mcpList), { mcp: true })
    expect(list.family).toBe("mcp")
    expect(list.outputText).toContain('"title": "First"')
    const wrapped = buildToolDetails(norm(fx.mcpWrapped), { mcp: true })
    expect(wrapped.outputText).toContain("# Title")
    expect(wrapped.outputText).not.toContain("__goraMcp")
    expect(buildToolDetails(norm(fx.mcpError), { mcp: true }).outputText).toBe("Validation failed: title is too short")
  })

  it("an unknown tool shows its input and result", () => {
    const details = buildToolDetails(norm(fx.unknownTool))
    expect(details.family).toBe("other")
    expect(details.inputText).toContain("script:")
    expect(details.outputText).toContain("async_launched")
  })

  it("copy text carries the command and its output", () => {
    expect(buildToolDetails(norm(fx.claudeBash)).copyText).toBe("$ cd /work/app && ls src && wc -l README.md\na.ts\nb.ts\n12 README.md")
  })
})

describe("diffs", () => {
  it("parses an apply_patch body and a unified diff", () => {
    const lines = parsePatchText("*** Begin Patch\n*** Update File: a.ts\n@@\n-old\n+new\n keep\n*** End Patch")
    expect(lines.filter((l) => l.type === "added").map((l) => l.text)).toEqual(["new"])
    expect(lines.filter((l) => l.type === "removed").map((l) => l.text)).toEqual(["old"])
    expect(lines[0]).toEqual({ type: "meta", text: "*** Begin Patch" })
  })

  it("shows an apply_patch tool's patch and Codex file changes as diffs", () => {
    const patch = buildDiff({ type: "tool-apply_patch", input: { input: "*** Begin Patch\n*** Add File: n.ts\n+hello\n*** End Patch" } })
    expect(patch!.some((l) => l.type === "added" && l.text === "hello")).toBe(true)
    const changes = buildDiff({ type: "tool-Edit", input: { changes: { "a.ts": { type: "update", unified_diff: "@@ -1 +1 @@\n-a\n+b" } } } })
    expect(changes!.map((l) => l.type)).toContain("added")
    expect(buildToolDetails({ type: "tool-apply_patch", input: { input: "*** Begin Patch\n+x\n*** End Patch" } }).family).toBe("edit")
  })

  it("MultiEdit: every edit, separated", () => {
    const diff = buildDiff({ type: "tool-MultiEdit", input: { file_path: "/a", edits: [{ old_string: "a", new_string: "b" }, { old_string: "c", new_string: "d" }] } })
    expect(diff!.filter((l) => l.type === "meta")).toHaveLength(1)
    expect(diff!.filter((l) => l.type === "added")).toHaveLength(2)
  })

  it("Edit with old_text/new_text, and ACP diff blocks as the result", () => {
    const viaText = buildDiff({ type: "tool-Edit", input: { file_path: "/a", old_text: "a", new_text: "b" } })
    expect(viaText!.map((l) => l.type)).toEqual(["removed", "added"])
    const viaBlocks = buildDiff({ type: "tool-Edit", input: {}, output: [{ type: "diff", path: "/a", oldText: "x", newText: "y\nz" }] })
    expect(viaBlocks!.filter((l) => l.type === "added")).toHaveLength(2)
    expect(viaBlocks!.filter((l) => l.type === "removed")).toHaveLength(1)
    // a rejected Write (wrong parameter name) wrote nothing: no diff of content that never landed
    expect(buildDiff({ type: "tool-Write", input: { file_path: "/a", new_text: "x" }, output: "InputValidationError" })).toBeNull()
  })

  it("no diff when the engine sent nothing", () => {
    expect(buildDiff(norm(fx.codexEditingFiles))).toBeNull()
  })
})

describe("helpers", () => {
  it("formats inputs without the transport's bookkeeping", () => {
    expect(formatToolInput({ toolCallId: "x", toolName: "y", args: {}, pattern: "Foo", multi: "a\nb", skip: "" })).toBe("pattern: Foo\nmulti:\na\nb")
  })

  it("a text is large past 4000 characters or 40 lines", () => {
    expect(isLargeText("x".repeat(4001))).toBe(true)
    expect(isLargeText("a\n".repeat(41))).toBe(true)
    expect(isLargeText("short")).toBe(false)
  })

  it("shows the head of a field a compact page cut out (contract C1 marker)", () => {
    const marker = { __goraTruncated: true, bytes: 90_000, head: "first lines" }
    expect(formatToolInput({ command: marker })).toBe("command:\nfirst lines\n…")
    const details = buildToolDetails({ type: "tool-Grep", state: "output-available", input: { pattern: "x" }, output: marker })
    expect(details.outputText).toBe("first lines\n…")
    expect(buildToolDetails({ type: "tool-Grep", state: "output-available", input: {}, output: { __goraTruncated: true, bytes: 9 } }).outputText).toBe("")
  })
})
