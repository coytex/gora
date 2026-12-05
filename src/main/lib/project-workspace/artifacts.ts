/**
 * A durable folder per task, outside its worktree: evidence written there survives the worktree being removed
 * (git-excluded folders inside a worktree are lost with it). `<profile>/task-artifacts/<project>/<task chat>`.
 */
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { getRuntime } from "../../runtime"

const SAFE = /[^A-Za-z0-9._-]/g

export function artifactsRoot(profileRoot?: string): string {
  return join(profileRoot ?? getRuntime().host.paths.profileRoot, "task-artifacts")
}

/** A project's whole evidence folder (what its own agents may use; other projects' stay closed to them). */
export function projectArtifactsPath(projectId: string, profileRoot?: string): string {
  return join(artifactsRoot(profileRoot), projectId.replace(SAFE, "_"))
}

/** The folder path for a task chat (not created). */
export function taskArtifactsPath(projectId: string, taskChatId: string, profileRoot?: string): string {
  return join(artifactsRoot(profileRoot), projectId.replace(SAFE, "_"), taskChatId.replace(SAFE, "_"))
}

/** Create the folder (best effort) and return its path; null when the profile is unavailable. */
export function ensureTaskArtifactsDir(projectId: string, taskChatId: string, profileRoot?: string): string | null {
  try {
    const dir = taskArtifactsPath(projectId, taskChatId, profileRoot)
    mkdirSync(dir, { recursive: true })
    return dir
  } catch {
    return null
  }
}
