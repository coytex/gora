/**
 * Skills of one agent. The shared skills folder is read by Codex and Kimi wholesale and cannot be limited to a
 * subset, so the agent's own skills are named in its block and the short ones are inlined: a soft restriction,
 * but the only way to make an engine that ignores the folder follow them.
 */
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { listSkillsForAgents, type SkillIndexEntry } from "../agent-skills/api-skills"
import type { GoraAgentView } from "../../../shared/gora-agents"

/** A SKILL.md up to this size is placed in the agent's block as it is. */
export const INLINE_SKILL_MAX_CHARS = 3_000
/** All inlined skills together. */
export const INLINE_SKILLS_TOTAL_CHARS = 9_000

export interface AgentSkills {
  /** Attached skills that exist in the shared folder (or the project's own). */
  found: SkillIndexEntry[]
  /** Attached skill names that do not exist (removed from disk). */
  missing: string[]
}

export async function resolveAgentSkills(agent: Pick<GoraAgentView, "skills">, options: { cwd?: string | null; sharedDir?: string } = {}): Promise<AgentSkills> {
  if (!agent.skills.length) return { found: [], missing: [] }
  const all = await listSkillsForAgents(options).catch(() => [] as SkillIndexEntry[])
  const byName = new Map(all.map((skill) => [skill.name, skill]))
  const found: SkillIndexEntry[] = []
  const missing: string[] = []
  for (const name of agent.skills) {
    const skill = byName.get(name)
    if (skill) found.push(skill)
    else missing.push(name)
  }
  return { found, missing }
}

/** SKILL.md without its frontmatter. */
function skillBody(text: string): string {
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trim()
}

// i18n-ignore: instructions for the model
/** The skills part of the agent block: the index with paths, and the short skills' text. "" without skills. */
export async function agentSkillsBlock(agent: Pick<GoraAgentView, "skills">, options: { cwd?: string | null; sharedDir?: string } = {}): Promise<string> {
  const { found } = await resolveAgentSkills(agent, options)
  if (!found.length) return ""
  const lines = [
    "## Your skills",
    "These are the skills attached to your role. Use them when a task matches, and use only these skills, even if more are installed on this machine.",
    ...found.map((skill) => `- ${skill.name}: ${skill.description || "(no description)"} (${join(skill.dir, "SKILL.md")})`),
  ]
  let budget = INLINE_SKILLS_TOTAL_CHARS
  const inlined: string[] = []
  for (const skill of found) {
    const text = await readFile(join(skill.dir, "SKILL.md"), "utf8").catch(() => null)
    if (text === null) continue
    const body = skillBody(text)
    if (!body || body.length > INLINE_SKILL_MAX_CHARS || body.length > budget) continue
    budget -= body.length
    inlined.push(`### Skill: ${skill.name}\n${body}`)
  }
  if (inlined.length) lines.push("", "The short skills in full (longer ones: read their SKILL.md):", "", inlined.join("\n\n"))
  return lines.join("\n")
}
