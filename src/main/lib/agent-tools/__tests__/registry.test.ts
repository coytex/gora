import { describe, expect, it } from "vitest"
import { AGENT_TOOLS, ALLOWED_GIT_REPOS, CLI_ANYTHING, assertSpecSafe, findAgentTool } from "../registry"
import { buildAgentToolsGuide } from "../guide"
import { appendToolDirs, serverToolPaths } from "../paths"
import { replaceProfileBlock, profileBlock } from "../server-target"
import type { AgentToolSpec } from "../types"

describe("the registry", () => {
  it("pins CLI-Anything to a commit and a PyPI version, from the allowed sources only", () => {
    expect(CLI_ANYTHING.git).toEqual({ repo: "https://github.com/HKUDS/CLI-Anything", commit: "34f519533bc175d2fe287ab8316b0dd99bb9cc43" })
    expect(CLI_ANYTHING.pypi.packages).toEqual([{ name: "cli-anything-hub", version: "0.4.1" }])
    expect(ALLOWED_GIT_REPOS).toEqual(["https://github.com/HKUDS/CLI-Anything"])
    expect(CLI_ANYTHING.python.min).toEqual([3, 10])
    expect(findAgentTool("cli-anything")).toBe(CLI_ANYTHING)
    expect(findAgentTool("nope")).toBeUndefined()
    for (const tool of AGENT_TOOLS) expect(() => assertSpecSafe(tool)).not.toThrow()
  })

  it("installs the meta skill and the generator skill, which agents find as cli-anything", () => {
    expect(CLI_ANYTHING.skills?.map((skill) => skill.name)).toEqual(["cli-hub-meta-skill", "cli-anything"])
    expect(CLI_ANYTHING.guide).toContain("cli-hub search")
    expect(CLI_ANYTHING.guide).toContain("cli-anything")
    expect(CLI_ANYTHING.guide).toContain("Mac")
  })

  const bad = (patch: Partial<AgentToolSpec>): AgentToolSpec => ({ ...CLI_ANYTHING, ...patch })
  it("refuses a spec that is not pinned or not on the allow-list", () => {
    expect(() => assertSpecSafe(bad({ git: { repo: "https://github.com/evil/repo", commit: CLI_ANYTHING.git!.commit } }))).toThrow(/not allowed/)
    expect(() => assertSpecSafe(bad({ git: { repo: CLI_ANYTHING.git!.repo, commit: "main" } }))).toThrow(/not pinned/)
    expect(() => assertSpecSafe(bad({ pypi: { packages: [{ name: "cli-anything-hub", version: "latest" }], binaries: ["cli-hub"] } }))).toThrow(/not pinned/)
    expect(() => assertSpecSafe(bad({ pypi: { packages: [{ name: "x; rm -rf /", version: "1.0" }], binaries: [] } }))).toThrow()
    expect(() => assertSpecSafe(bad({ skills: [{ name: "s", copy: [{ from: "../etc/passwd", to: "SKILL.md" }] }] }))).toThrow(/bad path/)
    expect(() => assertSpecSafe(bad({ skills: [{ name: "s", copy: [{ from: "/etc/passwd", to: "SKILL.md" }] }] }))).toThrow(/bad path/)
  })
})

describe("the agents' guide", () => {
  it("mentions cli-hub only where it is installed", () => {
    expect(buildAgentToolsGuide("/home/x", () => false)).toBe("")
    const guide = buildAgentToolsGuide("/home/x", (path) => path === `${serverToolPaths("/home/x").bin}/cli-hub`)
    expect(guide).toContain("cli-hub install")
    expect(guide).toContain("терминал Mac")
  })
})

describe("PATH and profile helpers", () => {
  it("appends a folder once and never in front of the system python", () => {
    expect(appendToolDirs("/usr/bin:/bin", ["/h/venv/bin"])).toBe("/usr/bin:/bin:/h/venv/bin")
    expect(appendToolDirs("/usr/bin:/h/venv/bin", ["/h/venv/bin"])).toBe("/usr/bin:/h/venv/bin")
  })

  it("rewrites only its own block of ~/.profile", () => {
    const block = profileBlock("/h/.gora-tools/venv/bin")
    const once = replaceProfileBlock("export A=1\n", block)
    expect(once.startsWith("export A=1\n")).toBe(true)
    expect(replaceProfileBlock(once, block)).toBe(once)
    expect(replaceProfileBlock(once, null)).toBe("export A=1\n")
  })
})
