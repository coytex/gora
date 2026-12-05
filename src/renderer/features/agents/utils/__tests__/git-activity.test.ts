import { describe, expect, it } from "vitest"
import { extractChangedFiles, extractGitActivity } from "../git-activity"
import { normalizeToolPartCached } from "../../main/normalize-tool-part"

describe("extractGitActivity reads the output of every engine", () => {
  it("a commit whose output is the plain string Kimi sends", () => {
    const commit = { type: "tool-Bash", toolCallId: "k1", state: "result", input: { toolCallId: "k1", toolName: "Running: git commit", args: { command: 'git commit -m "fix: pagination"' } }, output: "[main abc1234] fix: pagination\n 1 file changed" }
    expect(extractGitActivity([normalizeToolPartCached(commit)])).toMatchObject({ type: "commit", hash: "abc1234", message: "fix: pagination" })
  })

  it("a commit of Claude Code (stdout in an object)", () => {
    const commit = { type: "tool-Bash", toolCallId: "c1", input: { command: 'git commit -m "feat: row"' }, output: { stdout: "[feat deadbee] feat: row", stderr: "" } }
    expect(extractGitActivity([commit])).toMatchObject({ type: "commit", hash: "deadbee" })
  })
})

describe("extractChangedFiles with Kimi edits", () => {
  it("counts a Kimi Edit now that its file is named", () => {
    const edit = { type: "tool-Edit", toolCallId: "k2", state: "result", input: { toolCallId: "k2", toolName: "Editing src/a.ts", args: { path: "src/a.ts", old_string: "a", new_string: "b\nc" } }, output: "Replaced 1 occurrence" }
    expect(extractChangedFiles([normalizeToolPartCached(edit)])).toEqual([{ filePath: "src/a.ts", displayPath: "a.ts", additions: 2, deletions: 1 }])
  })
})
