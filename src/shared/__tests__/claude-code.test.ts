import { describe, expect, it } from "vitest"
import { claudeModelLabel, claudeModelList, compareClaudeCodeVersions, describeModelChange, isClaudeCodeVersion } from "../claude-code"

describe("Claude Code versions", () => {
  it("accepts only x.y.z", () => {
    for (const ok of ["2.1.330", "10.0.1"]) expect(isClaudeCodeVersion(ok)).toBe(true)
    for (const bad of ["2.1", "2.1.330-beta", "../2.1.330", "", null, 3]) expect(isClaudeCodeVersion(bad)).toBe(false)
  })

  it("compares numerically, not as text", () => {
    expect(compareClaudeCodeVersions("2.1.330", "2.1.301")).toBeGreaterThan(0)
    expect(compareClaudeCodeVersions("2.1.9", "2.1.10")).toBeLessThan(0)
    expect(compareClaudeCodeVersions("2.2.0", "2.1.999")).toBeGreaterThan(0)
    expect(compareClaudeCodeVersions("3.0.0", "2.99.99")).toBeGreaterThan(0)
    expect(compareClaudeCodeVersions("2.1.330", "2.1.330")).toBe(0)
    expect(compareClaudeCodeVersions("junk", "2.1.1")).toBeLessThan(0)
  })
})

describe("the model list of a CLI", () => {
  const rows = (fable: string) => [
    { value: "default", displayName: "Default (recommended)", description: "Use the default model (currently Opus 5.5) · $4/$20 per Mtok" },
    { value: "opus", displayName: "Opus", description: "Opus 5.5 · Best for everyday, complex tasks" },
    { value: "fable", displayName: "Fable", description: `${fable} · Most capable for your hardest tasks` },
  ]

  it("names a row by the first part of its description and drops the default alias", () => {
    expect(claudeModelLabel(rows("Fable 5.1")[0]!)).toBe("Opus 5.5")
    expect(claudeModelLabel({ value: "x", displayName: "X" })).toBe("X")
    expect(claudeModelList(rows("Fable 5.1"))).toEqual([{ value: "opus", label: "Opus 5.5" }, { value: "fable", label: "Fable 5.1" }])
  })

  it("words «Fable 5.1 → Fable 5.2», new and removed models", () => {
    const before = claudeModelList(rows("Fable 5.1"))
    expect(describeModelChange(before, claudeModelList(rows("Fable 5.2")))).toEqual({ changed: [{ from: "Fable 5.1", to: "Fable 5.2" }], added: [], removed: [] })
    expect(describeModelChange(before, before)).toEqual({ changed: [], added: [], removed: [] })
    expect(describeModelChange(before, [{ value: "opus", label: "Opus 5.5" }, { value: "haiku", label: "Haiku 5" }])).toEqual({ changed: [], added: ["Haiku 5"], removed: ["Fable 5.1"] })
  })
})
