/**
 * Skills for API agents (OpenAI-compatible endpoints). The CLI engines read the
 * shared skills folder themselves; an endpoint is only a model, so Gora gives it
 * the index in its system prompt and a Skill tool that returns a skill's
 * SKILL.md (and, by path, files inside that skill's folder). Nothing outside a
 * skill's own folder is readable through it.
 */
import { readdir, readFile, realpath, stat } from "node:fs/promises"
import { isAbsolute, join, relative, sep } from "node:path"
import { tool } from "ai"
import { z } from "zod"
import { readSkillFrontmatter } from "./install-skill"
import { sharedSkillsDir } from "./shared-skills"

export interface SkillIndexEntry { name: string; description: string; dir: string }

const MAX_FILE_CHARS = 60_000
const MAX_SKILLS = 200

/** The skills of the shared folder and of the project's own `.claude/skills` / `.agents/skills`, by name (the project wins). */
export async function listSkillsForAgents(options: { cwd?: string | null; sharedDir?: string } = {}): Promise<SkillIndexEntry[]> {
  const dirs = [options.sharedDir ?? sharedSkillsDir(), ...(options.cwd && isAbsolute(options.cwd) ? [join(options.cwd, ".agents", "skills"), join(options.cwd, ".claude", "skills")] : [])]
  const byName = new Map<string, SkillIndexEntry>()
  for (const root of dirs) {
    for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      if (entry.name.startsWith(".") || !(entry.isDirectory() || entry.isSymbolicLink())) continue
      const dir = join(root, entry.name)
      const text = await readFile(join(dir, "SKILL.md"), "utf8").catch(() => null)
      if (text === null) continue
      const frontmatter = readSkillFrontmatter(text)
      const name = entry.name
      byName.set(name, { name, description: (frontmatter?.description ?? "").replace(/\s+/g, " ").slice(0, 300), dir })
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, MAX_SKILLS)
}

// i18n-ignore: instructions for the model
/** The system-prompt section: which skills exist and how to open one. */
export function skillsGuide(skills: readonly SkillIndexEntry[]): string {
  if (!skills.length) return ""
  return [
    "# Skills",
    "The owner has skills: folders of instructions for specific kinds of work. When a task matches a skill's description, call the Skill tool with its name before you start, then follow what it says. Files a skill mentions are read with Skill too (give `file`, relative to the skill's folder).",
    ...skills.map((skill) => `- ${skill.name}: ${skill.description || "(no description)"}`),
  ].join("\n")
}

export function createSkillTool(skills: readonly SkillIndexEntry[]): Record<string, any> {
  if (!skills.length) return {}
  const Skill = tool({
    description: "Open a skill by name: returns its SKILL.md instructions. With `file`, returns that file of the skill's folder instead (a path relative to it, e.g. a reference or a script).",
    inputSchema: z.object({ name: z.string().describe("The skill's name from the Skills list."), file: z.string().optional().describe("A file inside the skill's folder, relative to it.") }),
    execute: async ({ name, file }: { name: string; file?: string }) => {
      const skill = skills.find((item) => item.name === name)
      if (!skill) return { content: [{ type: "text", text: `No skill named "${name}". Known: ${skills.map((item) => item.name).join(", ")}` }], isError: true }
      const root = await realpath(skill.dir)
      const target = file ? join(root, file) : join(root, "SKILL.md")
      try {
        const real = await realpath(target)
        const inside = relative(root, real)
        if (inside.startsWith("..") || isAbsolute(inside) || inside.split(sep).includes("..")) throw new Error("outside the skill folder")
        if (!(await stat(real)).isFile()) throw new Error("not a file")
        const text = await readFile(real, "utf8")
        const names = file ? "" : `\n\n[Files in this skill's folder: ${(await readdir(root)).filter((entry) => entry !== "SKILL.md" && !entry.startsWith(".")).join(", ") || "none"}]`
        return { content: [{ type: "text", text: `${text.length > MAX_FILE_CHARS ? `${text.slice(0, MAX_FILE_CHARS)}\n[cut]` : text}${names}` }] }
      } catch (error) {
        return { content: [{ type: "text", text: `Cannot open ${file ?? "SKILL.md"} of ${name}: ${error instanceof Error ? error.message : String(error)}` }], isError: true }
      }
    },
  })
  return { Skill }
}

// i18n-ignore: instructions for the model
/** The same index for an ACP agent that has its own file tools but does not read the shared skills folder by itself: a path per skill. */
export function skillsFileGuide(skills: readonly SkillIndexEntry[]): string {
  if (!skills.length) return ""
  return [
    "# Skills",
    "The owner has skills: folders of instructions for specific kinds of work. When a task matches a skill's description, read its SKILL.md with your file tool before you start, then follow it.",
    ...skills.map((skill) => `- ${skill.name}: ${skill.description || "(no description)"} (${join(skill.dir, "SKILL.md")})`),
  ].join("\n")
}
