/**
 * `project_workspace`: the orchestrator's settings for how task worktrees are made and when finished work goes in.
 *  get: the base branch, the hold and the artifacts folder;
 *  set_base_branch: new task worktrees start from this local branch (the project's live branch); clear:true removes it;
 *  hold / release: pause auto-apply for the project while a rollout runs from its main checkout (finished work queues
 *    and goes in after release or when the hold runs out);
 *  artifacts: the durable folder of a task (taskId) outside its worktree.
 */
import { z } from "zod"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { eq } from "drizzle-orm"
import { getProjectChat, getTask } from "./repository"
import { resolveRepoRoot } from "../project-branches/repo-root"
import { getDatabase, projects } from "../db"
import {
  HOLD_DEFAULT_MINUTES,
  HOLD_MAX_MINUTES,
  activeApplyHold,
  getProjectBaseBranch,
  holdAutoApply,
  releaseAutoApply,
  setProjectBaseBranch,
} from "../project-workspace/settings"
import { ensureTaskArtifactsDir } from "../project-workspace/artifacts"

const execFileAsync = promisify(execFile)

export const PROJECT_WORKSPACE_TOOL_NAME = "project_workspace"

export const PROJECT_WORKSPACE_TOOL_DESCRIPTION =
  "Workspace settings of this project. get: base branch, auto-apply hold, state. set_base_branch {branch}: new task worktrees start from this local branch instead of the default (set it to the branch the project is live on, e.g. beta; clear=true removes it; with no setting the branch checked out in the project root is used). " +
  "hold {reason, minutes | untilCleared}: pause Gora's automatic adding of finished work to the main site while you roll out from the main checkout; finished work waits and goes in after release (or when a timed hold runs out, default 60 min, max 10080 = 7 days; untilCleared=true has no expiry and lasts until release, with a reminder in your context every turn). release: lift the hold. artifacts {taskId}: the durable evidence folder of a task, outside its worktree."

export const projectWorkspaceToolShape = {
  action: z.enum(["get", "set_base_branch", "hold", "release", "artifacts"]),
  branch: z.string().min(1).max(200).optional().describe("set_base_branch: local branch name."),
  clear: z.boolean().optional().describe("set_base_branch: remove the setting."),
  reason: z.string().max(300).optional().describe("hold: why (shown to the owner)."),
  minutes: z.number().int().min(1).max(HOLD_MAX_MINUTES).optional().describe(`hold: how long, default ${HOLD_DEFAULT_MINUTES}.`),
  untilCleared: z.boolean().optional().describe("hold: no expiry; stays until release (overrides minutes)."),
  taskId: z.string().max(200).optional().describe("artifacts: the task id (default: the folder root of this project)."),
}

const inputSchema = z.object(projectWorkspaceToolShape)

async function checkedOutBranch(repo: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", ["symbolic-ref", "--short", "-q", "HEAD"], { cwd: repo, timeout: 15_000 })
    return stdout.trim() || null
  } catch {
    return null
  }
}

async function branchExists(repo: string, branch: string): Promise<boolean> {
  if (branch.startsWith("-")) return false
  try {
    await execFileAsync("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: repo, timeout: 15_000 })
    return true
  } catch {
    return false
  }
}

function holdView(projectId: string): Record<string, unknown> | null {
  const hold = activeApplyHold(projectId)
  return hold ? { reason: hold.reason, since: new Date(hold.since).toISOString(), until: hold.indefinite ? null : new Date(hold.until).toISOString(), untilCleared: hold.indefinite === true } : null
}

export async function runProjectWorkspaceTool(rawInput: unknown, context: { chatId: string }): Promise<Record<string, unknown>> {
  const input = inputSchema.parse(rawInput)
  const db = getDatabase()
  const projectChat = getProjectChat(context.chatId, db)
  if (!projectChat) return { ok: false, error: "project_workspace is only available in a project chat." }
  const projectId = projectChat.projectId

  switch (input.action) {
    case "get":
      return { ok: true, baseBranch: getProjectBaseBranch(projectId), autoApplyHold: holdView(projectId) }
    case "set_base_branch": {
      if (input.clear) {
        setProjectBaseBranch(projectId, null)
        return { ok: true, baseBranch: null }
      }
      if (!input.branch) return { ok: false, error: "branch is required (or clear=true)." }
      const project = db.select({ path: projects.path }).from(projects).where(eq(projects.id, projectId)).get()
      if (!project) return { ok: false, error: "Project not found." }
      const repo = resolveRepoRoot(project.path)
      if (!(await branchExists(repo, input.branch))) {
        return { ok: false, error: `No local branch "${input.branch}" in the project repository.` }
      }
      setProjectBaseBranch(projectId, input.branch)
      // Finished work is added to the branch checked out in the root: a different base pulls that branch's history into it
      const live = await checkedOutBranch(repo)
      return {
        ok: true,
        baseBranch: input.branch,
        note: "New task worktrees start from it. Tasks already created keep their branch.",
        ...(live && live !== input.branch
          ? { warning: `The project root is on "${live}", and finished work is added there, not to "${input.branch}". Check the root out on "${input.branch}" first.` }
          : {}),
      }
    }
    case "hold": {
      const hold = holdAutoApply(projectId, input.reason ?? "rollout", input.untilCleared ? null : input.minutes)
      // Let an addition that is already running finish: after this no merge into the main checkout is in flight
      const { waitForProjectIdle } = await import("../preview-results/auto-apply")
      // When the hold runs out by itself the waiting work must go in without anyone calling release
      const { kickAutoApply } = await import("../preview-results/auto-apply")
      if (!hold.indefinite) {
        const timer = setTimeout(() => kickAutoApply(), Math.max(0, hold.until - Date.now()) + 2_000)
        timer.unref?.()
      }
      const idle = await waitForProjectIdle(projectId)
      return {
        ok: true,
        autoApplyHold: { reason: hold.reason, until: hold.indefinite ? null : new Date(hold.until).toISOString(), untilCleared: hold.indefinite === true },
        idle,
        note: idle
          ? "Auto-apply is paused for this project; finished work queues. Call release when the rollout is done."
          : "Auto-apply is paused, but an addition was still running after 60 s: check the main checkout before you start.",
      }
    }
    case "release": {
      const had = releaseAutoApply(projectId)
      const { kickAutoApply } = await import("../preview-results/auto-apply")
      kickAutoApply()
      return { ok: true, released: had, note: had ? "Queued finished work goes in now." : "There was no active hold." }
    }
    case "artifacts": {
      const task = input.taskId ? getTask(input.taskId, db) : null
      if (input.taskId && (!task || task.orchestratorChatId !== projectChat.id)) return { ok: false, error: "Unknown task." }
      const dir = ensureTaskArtifactsDir(projectId, task ? task.taskChatId : projectChat.id)
      return dir ? { ok: true, path: dir } : { ok: false, error: "The artifacts folder is not available here." }
    }
  }
}
