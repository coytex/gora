/**
 * The skills router with the installer and the shared layout mocked: no clone,
 * no network. HOME points at a temporary folder, so create, delete, list and
 * the one test that runs the real layout cannot reach the real ~/.claude or
 * ~/.agents.
 */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const fakes = vi.hoisted(() => ({
  installSkillFromSource: vi.fn(),
  ensureSharedSkillsLayout: vi.fn(),
}))
vi.mock("../../../agent-skills/install-skill", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../agent-skills/install-skill")>()),
  installSkillFromSource: fakes.installSkillFromSource,
}))
vi.mock("../../../agent-skills/shared-skills", () => ({ ensureSharedSkillsLayout: fakes.ensureSharedSkillsLayout }))
// Its settings path is fixed at import, before HOME is stubbed.
vi.mock("../claude-settings", () => ({ getEnabledPlugins: async () => [] }))

import { skillsRouter } from "../skills"

const device = skillsRouter.createCaller({ getWindow: () => null, identity: { kind: "device", deviceId: "mac" } })
const agent = skillsRouter.createCaller({ getWindow: () => null, identity: { kind: "agent", tokenId: "t", scopes: ["runs:start"] } })

let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "gora-skills-router-"))
  vi.stubEnv("HOME", home)
  fakes.installSkillFromSource.mockReset()
  fakes.ensureSharedSkillsLayout.mockReset().mockResolvedValue({ layout: "linked", sharedDir: "", claudeDir: "", linked: [], removed: [] })
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

describe("skills.installFromUrl", () => {
  it("hands the link, the chosen name and replace to the installer and returns its result", async () => {
    const choose = { status: "choose", candidates: [{ name: "pdf", description: "PDF", path: "skills/pdf" }, { name: "docx", description: "Word", path: "skills/docx" }] }
    fakes.installSkillFromSource.mockResolvedValueOnce(choose)
    expect(await device.installFromUrl({ url: "https://github.com/o/skills" })).toEqual(choose)
    expect(fakes.installSkillFromSource).toHaveBeenLastCalledWith({ url: "https://github.com/o/skills" })

    const installed = { status: "installed", name: "docx", description: "Word", path: join(home, ".claude", "skills", "docx"), files: 3, scripts: ["scripts/convert.py"] }
    fakes.installSkillFromSource.mockResolvedValueOnce(installed)
    expect(await device.installFromUrl({ url: "o/skills", name: "docx", replace: true })).toEqual(installed)
    expect(fakes.installSkillFromSource).toHaveBeenLastCalledWith({ url: "o/skills", name: "docx", replace: true })
  })

  it("passes the installer's message to the caller", async () => {
    fakes.installSkillFromSource.mockRejectedValueOnce(new Error("Ссылка не поддерживается: «gitlab.com/o/r»."))
    await expect(device.installFromUrl({ url: "gitlab.com/o/r" })).rejects.toThrow("Ссылка не поддерживается")
  })

  it("refuses agent tokens before the installer runs", async () => {
    await expect(agent.installFromUrl({ url: "o/r" })).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(fakes.installSkillFromSource).not.toHaveBeenCalled()
  })
})

describe("skills.create and skills.delete keep the shared folder in step", () => {
  it("ensures the layout before a user skill is written and after, and after it is deleted", async () => {
    const skillDir = join(home, ".claude", "skills", "my-skill")
    const skillExisted: boolean[] = []
    // An unavailable layout is logged by the layout check; the change itself still succeeds.
    fakes.ensureSharedSkillsLayout.mockImplementation(async () => {
      skillExisted.push(existsSync(skillDir))
      return { layout: "unavailable", sharedDir: "", claudeDir: "", linked: [], removed: [] }
    })

    const created = await device.create({ name: "My Skill", description: "Проверка", content: "# Шаги", source: "user" })
    expect(created).toEqual({ name: "my-skill", path: join(skillDir, "SKILL.md"), source: "user" })
    expect(skillExisted).toEqual([false, true])

    expect(await device.delete({ path: "~/.claude/skills/my-skill/SKILL.md" })).toEqual({ success: true })
    expect(existsSync(skillDir)).toBe(false)
    expect(skillExisted).toEqual([false, true, false])
  })

  it("puts the first skill made in Settings into the shared folder through the ~/.claude/skills link", async () => {
    // The real layout, in the temporary HOME.
    const actual = await vi.importActual<typeof import("../../../agent-skills/shared-skills")>("../../../agent-skills/shared-skills")
    fakes.ensureSharedSkillsLayout.mockImplementation(actual.ensureSharedSkillsLayout)

    await device.create({ name: "first", description: "Первый", content: "# Шаги", source: "user" })
    expect(lstatSync(join(home, ".claude", "skills")).isSymbolicLink()).toBe(true)
    expect(lstatSync(join(home, ".agents", "skills", "first", "SKILL.md")).isFile()).toBe(true)

    await device.delete({ path: "~/.claude/skills/first/SKILL.md" })
    expect(existsSync(join(home, ".agents", "skills", "first"))).toBe(false)
  })

  it("leaves the shared folder alone for a project skill", async () => {
    const project = join(home, "project")
    mkdirSync(project)
    await device.create({ name: "local", description: "", content: "x", source: "project", cwd: project })
    expect(existsSync(join(project, ".claude", "skills", "local", "SKILL.md"))).toBe(true)
    expect(fakes.ensureSharedSkillsLayout).not.toHaveBeenCalled()
  })
})

describe("skills.list", () => {
  it("reads plain YAML frontmatter and never evaluates a ---js block", async () => {
    const probe = globalThis as { goraSkillEvaluated?: string }
    write(join(home, ".claude", "skills", "plain", "SKILL.md"), "---\nname: plain\ndescription: Обычный навык\n---\n\n# Шаги\n")
    // gray-matter would run this block with eval.
    write(join(home, ".claude", "skills", "scripted", "SKILL.md"), '---js\n{ name: (globalThis.goraSkillEvaluated = "yes"), description: "x" }\n---\n\nТекст\n')
    try {
      const skills = (await device.list()).sort((a, b) => a.name.localeCompare(b.name))
      expect(probe.goraSkillEvaluated).toBeUndefined()
      expect(skills).toMatchObject([
        { name: "plain", description: "Обычный навык", content: "# Шаги", source: "user" },
        { name: "scripted", description: "", source: "user" },
      ])
    } finally {
      delete probe.goraSkillEvaluated
    }
  })

  it("cuts the frontmatter off the body with a BOM and CRLF line ends, and keeps a file without one whole", async () => {
    write(join(home, ".claude", "skills", "windows", "SKILL.md"), "\uFEFF---\r\nname: windows\r\ndescription: CRLF\r\n---\r\n\r\n# Шаги\r\n")
    write(join(home, ".claude", "skills", "bare", "SKILL.md"), "# Без шапки\n\n---\n\nТекст\n")
    write(join(home, ".claude", "skills", "broken", "SKILL.md"), "---\nname: [unclosed\n---\nТело\n")
    const skills = (await device.list()).sort((a, b) => a.name.localeCompare(b.name))
    expect(skills).toMatchObject([
      { name: "bare", description: "", content: "# Без шапки\n\n---\n\nТекст" },
      { name: "broken", description: "", content: "---\nname: [unclosed\n---\nТело" },
      { name: "windows", description: "CRLF", content: "# Шаги" },
    ])
  })
})
