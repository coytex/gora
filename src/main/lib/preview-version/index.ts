/**
 * «Версия из этого чата» on the server: which folder a chat works in, the owner's
 * accept/reject marks (key/value store, so they are in the backup and need no
 * migration) and the key under which the preview runner runs the chat's copy.
 * The git side is in ./git.ts and knows nothing of the database.
 */
import { eq } from "drizzle-orm"
import { copyFile, mkdir, access } from "node:fs/promises"
import { dirname, join } from "node:path"
import { PREVIEW_RECIPE_PATH } from "../../../shared/preview-runner"
import { chats, getDatabase, projects } from "../db"
import { getJson, setJson } from "../db/kv"
import { resolveRepoRoot } from "../project-branches/repo-root"
import { hasOwnCopy, type VersionRecord, type VersionStore, type VersionTarget } from "./git"

export * from "./git"

const VERSIONS_KEY = "preview.versions"

/** The runner key of a chat's own copy (the project's own preview keeps the project id). */
export const CHAT_RUNNER_PREFIX = "chat:"
export const chatRunnerKey = (chatId: string): string => `${CHAT_RUNNER_PREFIX}${chatId}`
export const chatIdOfRunnerKey = (key: string): string | null => (key.startsWith(CHAT_RUNNER_PREFIX) ? key.slice(CHAT_RUNNER_PREFIX.length) : null)

export function kvVersionStore(): VersionStore {
  return {
    get: (chatId) => (getJson<Record<string, VersionRecord>>(VERSIONS_KEY) ?? {})[chatId] ?? null,
    set(chatId, record) {
      const all = { ...(getJson<Record<string, VersionRecord>>(VERSIONS_KEY) ?? {}) }
      if (record) all[chatId] = record
      else delete all[chatId]
      setJson(VERSIONS_KEY, all)
    },
  }
}

export interface ChatVersionTarget extends VersionTarget {
  projectId: string
  projectName: string
}

/** The chat's project folder and own copy; null when the chat or its project is not there. */
export function chatVersionTarget(chatId: string): ChatVersionTarget | null {
  const db = getDatabase()
  const chat = db.select({ projectId: chats.projectId, worktreePath: chats.worktreePath }).from(chats).where(eq(chats.id, chatId)).get()
  if (!chat) return null
  const project = db.select({ id: projects.id, path: projects.path, name: projects.name }).from(projects).where(eq(projects.id, chat.projectId)).get()
  if (!project) return null
  // a project whose repository is a sub-folder: git runs there, the project folder stays the site's path
  const root = resolveRepoRoot(project.path)
  const repoRoot = root === project.path ? undefined : root
  const copy = { projectPath: project.path, worktreePath: chat.worktreePath, ...(repoRoot ? { repoRoot } : {}) }
  return { chatId, projectId: project.id, projectName: project.name, projectPath: project.path, ...(repoRoot ? { repoRoot } : {}), worktreePath: hasOwnCopy(copy) ? chat.worktreePath : null }
}

/**
 * A chat's copy only has what git carries. The project's saved way to start the preview (`.gora/preview.json`) is
 * often not committed, so it is copied into the chat's copy before its dev server starts (never over one that is there).
 */
export async function seedChatRecipe(runnerKey: string): Promise<void> {
  const chatId = chatIdOfRunnerKey(runnerKey)
  if (!chatId) return
  const target = chatVersionTarget(chatId)
  if (!target?.worktreePath) return
  const from = join(target.projectPath, PREVIEW_RECIPE_PATH)
  const to = join(target.worktreePath, PREVIEW_RECIPE_PATH)
  try {
    await access(from)
    await access(to).then(
      () => undefined,
      async () => {
        await mkdir(dirname(to), { recursive: true })
        await copyFile(from, to)
      },
    )
  } catch {
    /* no saved recipe: the runner detects one */
  }
}
