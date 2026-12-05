/**
 * Private projects: per-id and per-path assertions for every procedure a non-owner caller reaches (a
 * restricted device, an agent token, a Hub-side internal caller). The input is walked once; every project,
 * chat, sub-chat, task and run id it names must belong to a project the caller may see, and every absolute
 * path must lie outside the private projects the caller may not see. The answer is NOT_FOUND: it must not
 * confirm that a hidden project exists.
 *
 * The owner's devices and the local window never get here (`viewerOf` is the owner for them).
 */
import { TRPCError } from "@trpc/server"
import { eq, inArray } from "drizzle-orm"
import { getDatabase, isDatabaseOpen, projects, runs } from "../db"
import { getJson } from "../db/kv"
import {
  canSeeProject,
  hasPrivateProjects,
  isPathHiddenFrom,
  projectIdOfChat,
  projectIdOfSubChat,
  projectIdOfTask,
  type Viewer,
} from "../project-visibility"

const MAX_DEPTH = 8
const MAX_KEYS = 20_000
const MAX_IDS = 2_000

const PATH_KEY = /^(path|paths|cwd|dir|dirPath|directory|folder|root|projectPath|worktreePath|workspacePath|filePath|filePaths|absolutePath|newPath|oldPath|sourcePath|targetPath|target|destination|dest|from|to)$/i

interface Refs {
  projectIds: Set<string>
  chatIds: Set<string>
  subChatIds: Set<string>
  taskIds: Set<string>
  runIds: Set<string>
  /** Top-level `id` / `ids`: a project, chat, sub-chat, task or run id depending on the procedure (ids are unique across kinds). */
  anyIds: Set<string>
  /** Result cards (kv `preview.results`) and passport question cards (kv `passport.needs`). */
  cardIds: Set<string>
  needIds: Set<string>
  paths: Set<string>
}

class TooLarge extends Error {}

const isId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length < 200

function addAll(target: Set<string>, value: unknown): void {
  if (isId(value)) target.add(value)
  else if (Array.isArray(value)) {
    if (value.length > MAX_IDS) throw new TooLarge()
    for (const item of value) if (isId(item)) target.add(item)
  }
}

function walk(value: unknown, refs: Refs, depth: number, budget: { left: number }): void {
  if (!value || typeof value !== "object") return
  if (depth > MAX_DEPTH) throw new TooLarge()
  if (Array.isArray(value)) {
    if (value.length > MAX_IDS) throw new TooLarge()
    for (const item of value) walk(item, refs, depth + 1, budget)
    return
  }
  const entries = Object.entries(value as Record<string, unknown>)
  budget.left -= entries.length
  if (budget.left < 0) throw new TooLarge()
  for (const [key, item] of entries) {
    // Any key that ends in a kind of id names that kind of thing (`chatId`, `openSubChatIds`, `orchestratorChatId` ...).
    const lower = key.toLowerCase()
    const kind = /subchatids?$/.test(lower) ? refs.subChatIds
      : /chatids?$/.test(lower) ? refs.chatIds
      : /projectids?$/.test(lower) ? refs.projectIds
      : /taskids?$/.test(lower) ? refs.taskIds
      : /runids?$/.test(lower) ? refs.runIds
      : /cardids?$/.test(lower) ? refs.cardIds
      : /needids?$/.test(lower) ? refs.needIds
      : null
    if (kind) addAll(kind, item)
    else if (PATH_KEY.test(key)) {
      const strings = typeof item === "string" ? [item] : Array.isArray(item) && item.every((entry) => typeof entry === "string") ? (item as string[]) : []
      if (strings.length > MAX_IDS) throw new TooLarge()
      for (const text of strings) if (text.startsWith("/")) refs.paths.add(text)
    }
    if (item && typeof item === "object") walk(item, refs, depth + 1, budget)
  }
}

function notFound(): TRPCError {
  return new TRPCError({ code: "NOT_FOUND", message: "Not found" })
}

/** Throws NOT_FOUND when the input of `path` names something the viewer may not see. */
export function assertVisibleInput(viewer: Viewer, path: string, input: unknown): void {
  if (viewer.owner) return
  // No private project exists (production today): nothing can be hidden, so the input is not even walked.
  try { if (viewer.memberId === undefined && !hasPrivateProjects()) return } catch { /* no database, or cannot tell: check the input */ }
  const refs: Refs = { projectIds: new Set(), chatIds: new Set(), subChatIds: new Set(), taskIds: new Set(), runIds: new Set(), anyIds: new Set(), cardIds: new Set(), needIds: new Set(), paths: new Set() }
  try {
    walk(input, refs, 0, { left: MAX_KEYS })
  } catch (error) {
    if (error instanceof TooLarge) throw notFound()
    throw error
  }
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const record = input as { id?: unknown; ids?: unknown }
    addAll(refs.anyIds, record.id)
    addAll(refs.anyIds, record.ids)
  }
  const nothing = !refs.projectIds.size && !refs.chatIds.size && !refs.subChatIds.size && !refs.taskIds.size && !refs.runIds.size
    && !refs.anyIds.size && !refs.cardIds.size && !refs.needIds.size && !refs.paths.size
  // Nothing named, or no profile database open (a bare transport): no private project can be reached.
  if (nothing || !isDatabaseOpen()) return
  try {
    const db = getDatabase()
    const ok = (projectId: string | null) => canSeeProject(viewer, projectId, db)
    for (const id of refs.projectIds) if (!ok(id)) throw notFound()
    for (const id of refs.chatIds) if (!ok(projectIdOfChat(id, db))) throw notFound()
    for (const id of refs.subChatIds) if (!ok(projectIdOfSubChat(id, db))) throw notFound()
    for (const id of refs.taskIds) if (!ok(projectIdOfTask(id, db))) throw notFound()
    if (refs.cardIds.size) {
      const cards = getJson<Record<string, { chatId?: string }>>("preview.results") ?? {}
      for (const id of refs.cardIds) if (cards[id]?.chatId && !ok(projectIdOfChat(cards[id]!.chatId!, db))) throw notFound()
    }
    if (refs.needIds.size) {
      const needs = getJson<Record<string, { projectId?: string }>>("passport.needs") ?? {}
      for (const id of refs.needIds) if (needs[id]?.projectId && !ok(needs[id]!.projectId!)) throw notFound()
    }
    for (const id of refs.anyIds) {
      if ((db.select({ id: projects.id }).from(projects).where(eq(projects.id, id)).get() && !ok(id)) || !ok(projectIdOfChat(id, db)) || !ok(projectIdOfSubChat(id, db)) || !ok(projectIdOfTask(id, db))) throw notFound()
      const run = db.select({ chatId: runs.chatId }).from(runs).where(eq(runs.id, id)).get()
      if (run && !ok(projectIdOfChat(run.chatId, db))) throw notFound()
    }
    if (refs.runIds.size) {
      for (const row of db.select({ chatId: runs.chatId }).from(runs).where(inArray(runs.id, [...refs.runIds])).all()) {
        if (!ok(projectIdOfChat(row.chatId, db))) throw notFound()
      }
    }
    for (const absolute of refs.paths) if (isPathHiddenFrom(viewer, absolute, db)) throw notFound()
  } catch (error) {
    if (error instanceof TRPCError) throw error
    // Fail closed: a check that cannot run must not wave the call through.
    throw notFound()
  }
}
