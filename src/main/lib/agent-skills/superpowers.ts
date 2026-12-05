/**
 * Superpowers integration (https://github.com/obra/superpowers).
 *
 * Superpowers is a development *methodology* built from composable skills, not
 * an MCP server. We vendor its skills locally and inject a mandatory bootstrap
 * into every agent's context so all development goes through the workflow.
 *
 * Fetching/updating the skills is MANUAL ONLY — nothing is cloned or pulled
 * automatically. The user triggers install/update from Settings.
 */
import { existsSync } from "node:fs"
import { join } from "node:path"
import { exec } from "node:child_process"
import { promisify } from "node:util"
import { getClaudeShellEnvironment } from "../claude/env"
import { getRuntime } from "../../runtime"

const execAsync = promisify(exec)
const REPO_URL = "https://github.com/obra/superpowers"

export function superpowersDir(): string {
  return join(getRuntime().host.paths.userData, "superpowers")
}

export function superpowersSkillsDir(): string {
  return join(superpowersDir(), "skills")
}

export function isSuperpowersReady(): boolean {
  return existsSync(superpowersSkillsDir())
}

export interface SuperpowersStatus {
  installed: boolean
  path: string
  /** ISO date of the currently checked-out commit, if installed. */
  updatedAt: string | null
}

export async function getSuperpowersStatus(): Promise<SuperpowersStatus> {
  const dir = superpowersDir()
  const installed = existsSync(join(dir, ".git"))
  let updatedAt: string | null = null
  if (installed) {
    try {
      const env = { ...process.env, ...getClaudeShellEnvironment() }
      const { stdout } = await execAsync(`git -C "${dir}" log -1 --format=%cI`, {
        timeout: 10000,
        env,
      })
      updatedAt = stdout.trim() || null
    } catch {
      updatedAt = null
    }
  }
  return { installed, path: dir, updatedAt }
}

let updating = false

export interface SuperpowersUpdateResult {
  success: boolean
  action: "cloned" | "updated" | "failed" | "busy"
  message: string
}

/**
 * Manually install (clone) or update (pull) the Superpowers skills. Only runs
 * when explicitly invoked by the user.
 */
export async function updateSuperpowers(): Promise<SuperpowersUpdateResult> {
  if (updating) return { success: false, action: "busy", message: "Update already in progress" }
  updating = true
  const dir = superpowersDir()
  const env = { ...process.env, ...getClaudeShellEnvironment() }
  try {
    if (existsSync(join(dir, ".git"))) {
      await execAsync(`git -C "${dir}" pull --ff-only`, { timeout: 60000, env })
      return { success: true, action: "updated", message: "Superpowers skills updated" }
    }
    await execAsync(`git clone --depth 1 "${REPO_URL}" "${dir}"`, { timeout: 180000, env })
    return { success: true, action: "cloned", message: "Superpowers skills installed" }
  } catch (e) {
    return {
      success: false,
      action: "failed",
      message: e instanceof Error ? e.message : String(e),
    }
  } finally {
    updating = false
  }
}

/**
 * Superpowers bootstrap appended to agent context. Skills stay available;
 * the process applies when the user is actually building/changing code —
 * not on greetings or casual chat. Do not make the agent announce the
 * methodology unprompted (that reads like the old offer-clone workflow).
 */
export function buildSuperpowersGuide(): string {
  const skills = superpowersSkillsDir()
  const ready = isSuperpowersReady()
  const skillsNote = ready
    ? `When a coding task starts, read the matching skill playbook at \`${skills}/<skill-name>/SKILL.md\` and follow it. Check \`${skills}\` for a relevant skill before large work.`
    : `(Skill playbooks aren't installed yet — install from Settings → Skills → Superpowers. The workflow below still applies once coding starts.)`

  return `# Superpowers — development methodology

Use Superpowers for real building/coding work. Do NOT recite this process, mention worktrees/TDD/brainstorming, or imply an offer/storefront clone workflow on greetings or small talk — just respond normally until there is a concrete task.

${skillsNote}

When the user asks to build, change, or debug code:

1. brainstorming — before code, refine the idea, explore alternatives, present design in small chunks for sign-off. Save a short design doc when useful.
2. using-git-worktrees — after design approval, work in an isolated worktree on a new branch; confirm a clean test baseline first.
3. writing-plans — tiny tasks (2–5 min), exact file paths, verification steps. YAGNI and DRY.
4. subagent-driven-development / executing-plans — one task at a time; review before continuing.
5. test-driven-development — RED → GREEN → REFACTOR when tests fit the task.
6. systematic-debugging — root-cause first; evidence before claiming fixed.
7. requesting-code-review — review against the plan between tasks.
8. finishing-a-development-branch — verify, then merge / PR / keep / discard and clean up.

Principles: systematic over ad-hoc, reduce complexity, evidence over claims. Never jump straight into large code changes without a plan when the change is non-trivial.`
}
