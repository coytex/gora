/** Skills for API agents: the index, the guide and the Skill tool that stays inside the skill's folder. */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createSkillTool, listSkillsForAgents, skillsFileGuide, skillsGuide } from "../api-skills"

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gora-api-skills-"))
  const skill = (root: string, name: string, description: string, extra: Record<string, string> = {}) => {
    mkdirSync(join(root, name), { recursive: true })
    writeFileSync(join(root, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\nInstructions of ${name}`)
    for (const [file, text] of Object.entries(extra)) writeFileSync(join(root, name, file), text)
  }
  skill(join(dir, "shared"), "alpha", "Does alpha", { "ref.md": "reference text" })
  skill(join(dir, "shared"), "beta", "Does beta")
  skill(join(dir, "project/.claude/skills"), "beta", "Project beta wins")
  mkdirSync(join(dir, "shared/not-a-skill"), { recursive: true })
  writeFileSync(join(dir, "secret.txt"), "secret")
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe("skills for API agents", () => {
  it("indexes the shared folder and the project's own skills, the project's winning, and skips folders without SKILL.md", async () => {
    const skills = await listSkillsForAgents({ cwd: join(dir, "project"), sharedDir: join(dir, "shared") })
    expect(skills.map((skill) => [skill.name, skill.description])).toEqual([["alpha", "Does alpha"], ["beta", "Project beta wins"]])
  })

  it("puts the index in the system prompt: names and descriptions for the Skill tool, paths for agents with file tools", async () => {
    const skills = await listSkillsForAgents({ sharedDir: join(dir, "shared") })
    expect(skillsGuide(skills)).toContain("- alpha: Does alpha")
    expect(skillsGuide(skills)).toContain("Skill tool")
    expect(skillsFileGuide(skills)).toContain(join(dir, "shared/alpha/SKILL.md"))
    expect(skillsGuide([])).toBe("")
    expect(createSkillTool([])).toEqual({})
  })

  it("reads a skill by name, a file inside its folder, and nothing outside it", async () => {
    const { Skill } = createSkillTool(await listSkillsForAgents({ sharedDir: join(dir, "shared") }))
    const text = async (input: { name: string; file?: string }) => (await Skill.execute(input, {})) as { content: Array<{ text: string }>; isError?: boolean }
    expect((await text({ name: "alpha" })).content[0]!.text).toContain("Instructions of alpha")
    expect((await text({ name: "alpha" })).content[0]!.text).toContain("ref.md")
    expect((await text({ name: "alpha", file: "ref.md" })).content[0]!.text).toBe("reference text")
    expect((await text({ name: "alpha", file: "../../secret.txt" })).isError).toBe(true)
    symlinkSync(join(dir, "secret.txt"), join(dir, "shared/alpha/link.txt"))
    expect((await text({ name: "alpha", file: "link.txt" })).isError).toBe(true)
    expect((await text({ name: "nope" })).isError).toBe(true)
  })
})
