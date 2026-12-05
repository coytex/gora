/**
 * The shared skills layout on a temporary HOME: `os.homedir()` reads HOME at
 * call time, so nothing here touches the real ~/.agents or ~/.claude.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ensureSharedSkillsLayout, sharedSkillsDir } from "../shared-skills"

// symlink passes through, after an optional one-shot hook: another process acting in between.
const fsHook = vi.hoisted(() => ({ beforeSymlink: null as null | (() => void) }))
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>()
  return {
    ...actual,
    symlink: async (...args: Parameters<typeof actual.symlink>) => {
      const hook = fsHook.beforeSymlink
      fsHook.beforeSymlink = null
      hook?.()
      return actual.symlink(...args)
    },
  }
})

let home: string
let shared: string
let claude: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "gora-shared-skills-"))
  vi.stubEnv("HOME", home)
  shared = join(home, ".agents", "skills")
  claude = join(home, ".claude", "skills")
})

afterEach(() => {
  fsHook.beforeSymlink = null
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(home, { recursive: true, force: true })
})

function addSkill(dir: string, name: string, description = "test skill"): void {
  mkdirSync(join(dir, name), { recursive: true })
  writeFileSync(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n`)
}

/** Every entry under `dir` with its kind, content or link target. */
function snapshot(dir = home): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const path = join(dir, entry.name)
      const rel = relative(home, path)
      if (entry.isSymbolicLink()) return [`${rel} -> ${readlinkSync(path)}`]
      if (entry.isDirectory()) return [`${rel}/`, ...snapshot(path)]
      return [`${rel}: ${readFileSync(path, "utf8")}`]
    })
    .sort()
}

describe("ensureSharedSkillsLayout", () => {
  it("on a fresh home creates the shared folder and makes ~/.claude/skills a link to it", async () => {
    const [first, concurrent] = await Promise.all([ensureSharedSkillsLayout(), ensureSharedSkillsLayout()])

    expect(first).toEqual({ layout: "linked", sharedDir: shared, claudeDir: claude, linked: [claude], removed: [] })
    expect(concurrent).toEqual({ ...first, linked: [] })
    expect(sharedSkillsDir()).toBe(shared)
    expect(lstatSync(shared).isDirectory()).toBe(true)
    expect(lstatSync(claude).isSymbolicLink()).toBe(true)
    expect(realpathSync(claude)).toBe(realpathSync(shared))
    // A skill written through either path is the same skill.
    addSkill(claude, "notes")
    expect(readFileSync(join(shared, "notes", "SKILL.md"), "utf8")).toContain("name: notes")
  })

  it("links each skill of a real ~/.claude/skills folder into the shared folder and leaves that folder as it is", async () => {
    addSkill(claude, "beta")
    addSkill(claude, "alpha")
    mkdirSync(join(claude, "drafts")) // no SKILL.md: not a skill
    writeFileSync(join(claude, "README.md"), "mine")
    const before = snapshot(join(home, ".claude"))

    const result = await ensureSharedSkillsLayout()

    expect(result).toEqual({
      layout: "mirrored",
      sharedDir: shared,
      claudeDir: claude,
      linked: [join(shared, "alpha"), join(shared, "beta")],
      removed: [],
    })
    expect(readdirSync(shared).sort()).toEqual(["alpha", "beta"])
    expect(readlinkSync(join(shared, "alpha"))).toBe(join(claude, "alpha"))
    expect(readFileSync(join(shared, "beta", "SKILL.md"), "utf8")).toContain("name: beta")
    expect(snapshot(join(home, ".claude"))).toEqual(before)
  })

  it("removes a dangling link into ~/.claude/skills and keeps every other link", async () => {
    addSkill(claude, "alpha")
    addSkill(claude, "beta")
    await ensureSharedSkillsLayout()
    rmSync(join(claude, "beta"), { recursive: true }) // the owner deleted a skill
    symlinkSync(join(home, "elsewhere", "gone"), join(shared, "foreign")) // dangling, but not one of ours

    const result = await ensureSharedSkillsLayout()

    expect(result).toMatchObject({ layout: "mirrored", linked: [], removed: [join(shared, "beta")] })
    expect(readdirSync(shared).sort()).toEqual(["alpha", "foreign"])
    expect(lstatSync(join(shared, "foreign")).isSymbolicLink()).toBe(true)
  })

  it("drops the old per-skill links once ~/.claude/skills itself becomes the link", async () => {
    addSkill(claude, "alpha")
    await ensureSharedSkillsLayout()
    rmSync(claude, { recursive: true })

    // shared/alpha -> ~/.claude/skills/alpha now loops back to itself
    const result = await ensureSharedSkillsLayout()

    expect(result).toMatchObject({ layout: "linked", linked: [claude], removed: [join(shared, "alpha")] })
    expect(readdirSync(shared)).toEqual([])
  })

  it("never deletes or replaces a real file or folder", async () => {
    addSkill(claude, "alpha")
    addSkill(shared, "alpha", "the shared one") // the name is taken in the shared folder
    writeFileSync(join(shared, "loose.txt"), "keep")
    const before = snapshot()

    const result = await ensureSharedSkillsLayout()

    expect(result).toMatchObject({ layout: "mirrored", linked: [], removed: [] })
    expect(snapshot()).toEqual(before)
  })

  it("leaves a ~/.claude/skills file alone and reports the layout unavailable", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    mkdirSync(join(home, ".claude"))
    writeFileSync(claude, "not a folder")

    const result = await ensureSharedSkillsLayout()

    expect(result).toMatchObject({ layout: "unavailable", linked: [], removed: [] })
    expect(readFileSync(claude, "utf8")).toBe("not a folder")
    expect(warn).toHaveBeenCalled()
  })

  it("never throws: a ~/.agents file makes the layout unavailable and stays as it is", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    writeFileSync(join(home, ".agents"), "a file")

    const result = await ensureSharedSkillsLayout()

    expect(result).toEqual({ layout: "unavailable", sharedDir: shared, claudeDir: claude, linked: [], removed: [] })
    expect(readFileSync(join(home, ".agents"), "utf8")).toBe("a file")
    expect(existsSync(join(home, ".claude"))).toBe(false)
    expect(warn).toHaveBeenCalledWith("[agent-skills] shared skills folder unavailable:", expect.anything())
  })

  it("skips hidden folders of a real ~/.claude/skills, such as an install in progress", async () => {
    addSkill(claude, "alpha")
    addSkill(claude, ".beta.installing-0a1b2c")

    expect(await ensureSharedSkillsLayout()).toMatchObject({ layout: "mirrored", linked: [join(shared, "alpha")] })
    expect(readdirSync(shared)).toEqual(["alpha"])
  })

  it("takes a ~/.claude/skills that another process made meanwhile as it is", async () => {
    fsHook.beforeSymlink = () => {
      mkdirSync(shared, { recursive: true })
      symlinkSync(shared, claude)
    }
    expect(await ensureSharedSkillsLayout()).toEqual({ layout: "linked", sharedDir: shared, claudeDir: claude, linked: [], removed: [] })

    rmSync(home, { recursive: true, force: true })
    mkdirSync(home)
    fsHook.beforeSymlink = () => addSkill(claude, "alpha") // a real folder this time
    expect(await ensureSharedSkillsLayout()).toMatchObject({ layout: "mirrored", linked: [join(shared, "alpha")] })
    expect(lstatSync(claude).isDirectory()).toBe(true)
  })

  it("never throws: a dangling ~/.claude/skills link is reported and left as it is", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    mkdirSync(join(home, ".claude"))
    symlinkSync(join(home, "gone"), claude)

    const calls = await Promise.all([ensureSharedSkillsLayout(), ensureSharedSkillsLayout()])

    for (const result of calls) expect(result).toMatchObject({ layout: "unavailable", linked: [], removed: [] })
    expect(readlinkSync(claude)).toBe(join(home, "gone"))
    expect(warn).toHaveBeenCalled()
    // The queue keeps working afterwards.
    rmSync(claude)
    expect(await ensureSharedSkillsLayout()).toMatchObject({ layout: "linked", linked: [claude] })
  })

  it("a second run changes nothing", async () => {
    await ensureSharedSkillsLayout()
    addSkill(shared, "alpha")
    const linkedState = snapshot()
    expect(await ensureSharedSkillsLayout()).toMatchObject({ layout: "linked", linked: [], removed: [] })
    expect(snapshot()).toEqual(linkedState)

    rmSync(home, { recursive: true, force: true })
    mkdirSync(home)
    addSkill(claude, "beta")
    await ensureSharedSkillsLayout()
    const mirroredState = snapshot()
    expect(await ensureSharedSkillsLayout()).toMatchObject({ layout: "mirrored", linked: [], removed: [] })
    expect(snapshot()).toEqual(mirroredState)
  })
})
