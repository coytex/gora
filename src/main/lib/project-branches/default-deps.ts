/** The branch operations wired to the profile database and the real git. */
import { eq } from "drizzle-orm"
import { chats, getDatabase, projects } from "../db"
import { appliedFor } from "../preview-results/apply-state"
import { getTaskByChat } from "../project-orchestrator/repository"
import { forgetMainFacts } from "../preview-version/git"
import { runGit } from "./git-repos"
import type { BranchActionDeps } from "./service"

export function defaultBranchDeps(): BranchActionDeps {
  return {
    run: runGit,
    project: (projectId) => getDatabase().select({ id: projects.id, name: projects.name, path: projects.path }).from(projects).where(eq(projects.id, projectId)).get() ?? null,
    chats: (projectId) => getDatabase().select({ id: chats.id, name: chats.name, worktreePath: chats.worktreePath, branch: chats.branch, kind: chats.kind }).from(chats).where(eq(chats.projectId, projectId)).all(),
    taskOf: (chatId) => {
      try {
        const task = getTaskByChat(chatId)
        return task ? { id: task.id, title: task.title, status: task.status } : null
      } catch {
        return null
      }
    },
    appliedOf: (chatId) => {
      try {
        const record = appliedFor(chatId)
        return !!record && !record.undoneAt
      } catch {
        return false
      }
    },
    now: () => Date.now(),
    onMainMoved: () => forgetMainFacts(),
  }
}
