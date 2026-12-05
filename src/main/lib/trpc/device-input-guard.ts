/**
 * Input checks every procedure gets for a restricted device (any role but
 * the owner), on top of what each procedure checks itself:
 *
 *  - every absolute path in the input under a path-like key (`cwd`,
 *    `worktreePath`, `projectPath`, `filePath`, `path`, `dirPath`, …), and a
 *    relative `filePath`/`filePaths`/`files[].filePath` joined to its sibling
 *    base path, must lie in the role's file scope (src/main/lib/device-file-scope.ts);
 *    a `.` or `..` segment in such a path is refused outright;
 *  - a chat, sub-chat or run the input names (`chatId`, `subChatId`,
 *    `parentChatId`, `chatIds`, `runId`, or `id` of the procedures that take a
 *    chat / sub-chat id) that belongs to a Hub chat needs the role's `hub`
 *    area (read for reads, full for writes): the Hub's conversation is life
 *    data even though it is reached through `chats.*` and `runs.*`.
 *
 * An input too large or too deep to inspect completely is refused rather than
 * partly checked. The owner, the local renderer and internal callers never
 * get here.
 */
import { eq, inArray } from "drizzle-orm"
import { join } from "node:path"
import type { DeviceRole, ProcedureAccessSpec } from "../../../shared/device-roles"
import { chats, getDatabase, runs, subChats } from "../db"
import { assertDevicePath } from "../device-file-scope"
import type { Context } from "./index"
import { deviceRoleForbidden } from "./device-access"

const PATH_KEY = /^(path|paths|cwd|dir|dirPath|directory|folder|root|projectPath|worktreePath|workspacePath|filePath|filePaths|absolutePath|newPath|oldPath|sourcePath|targetPath|target|destination|dest|from|to)$/i
const RELATIVE_FILE_KEY = /^(filePath|filePaths|path|paths)$/i
const BASE_KEY = /^(worktreePath|projectPath|cwd|workspacePath)$/i
const MAX_DEPTH = 8
const MAX_ITEMS = 2_000
const MAX_KEYS = 20_000

/** Procedures whose top-level `id` is a chat id. */
const CHAT_ID_PROCEDURES = new Set(["chats.get", "chats.rename", "chats.archive", "chats.restore", "chats.delete"])
/** Procedures whose top-level `id` is a sub-chat id. */
const SUB_CHAT_ID_PROCEDURES = new Set([
  "chats.getSubChat",
  "chats.getSubChatMessagesPage",
  "chats.getSubChatToolPart",
  "chats.updateSubChatMessages",
  "chats.deleteSubChat",
  "chats.renameSubChat",
  "chats.updateSubChatMode",
  "chats.updateSubChatSession",
])

type GuardContext = Pick<Context, "identity" | "devicePermissions" | "deviceRoleValue">

interface Found {
  absolute: string[]
  /** Working folders the call operates in (cwd, worktree, project): never the target of a write themselves. */
  bases: string[]
  chatIds: string[]
  subChatIds: string[]
  runIds: string[]
}

/** Thrown inside the walk when the input is too big to inspect completely. */
class TooLarge extends Error {}

const isId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length < 200

function collect(value: unknown, found: Found, depth: number, budget: { left: number }): void {
  if (!value || typeof value !== "object") return
  if (depth > MAX_DEPTH) throw new TooLarge()
  if (Array.isArray(value)) {
    if (value.length > MAX_ITEMS) throw new TooLarge()
    for (const item of value) collect(item, found, depth + 1, budget)
    return
  }
  const record = value as Record<string, unknown>
  const entries = Object.entries(record)
  budget.left -= entries.length
  if (budget.left < 0) throw new TooLarge()
  const base = entries.find(([key, item]) => BASE_KEY.test(key) && typeof item === "string" && item.startsWith("/"))?.[1] as string | undefined
  for (const [key, item] of entries) {
    const strings = typeof item === "string" ? [item] : Array.isArray(item) && item.length > 0 && item.every((entry) => typeof entry === "string") ? (item as string[]) : null
    if (strings && PATH_KEY.test(key)) {
      if (strings.length > MAX_ITEMS) throw new TooLarge()
      for (const text of strings) {
        if (text.startsWith("/")) (BASE_KEY.test(key) ? found.bases : found.absolute).push(text)
        else if (base && RELATIVE_FILE_KEY.test(key) && text.length > 0) found.absolute.push(joinRelative(base, text))
      }
    }
    if (key === "subChatId" && isId(item)) found.subChatIds.push(item)
    else if ((key === "chatId" || key === "parentChatId") && isId(item)) found.chatIds.push(item)
    else if (key === "runId" && isId(item)) found.runIds.push(item)
    else if ((key === "chatIds" || key === "subChatIds") && Array.isArray(item)) {
      if (item.length > MAX_ITEMS) throw new TooLarge()
      for (const id of item) if (isId(id)) (key === "chatIds" ? found.chatIds : found.subChatIds).push(id)
    }
    if (item && typeof item === "object") {
      // Relative file entries (`files: [{ filePath }]`) inherit this object's base.
      if (base && Array.isArray(item)) {
        for (const entry of item) {
          if (!entry || typeof entry !== "object") continue
          for (const [innerKey, innerValue] of Object.entries(entry as Record<string, unknown>)) {
            if (RELATIVE_FILE_KEY.test(innerKey) && typeof innerValue === "string" && innerValue.length > 0 && !innerValue.startsWith("/")) {
              found.absolute.push(joinRelative(base, innerValue))
            }
          }
        }
      }
      collect(item, found, depth + 1, budget)
    }
  }
}

/** Joins a relative file path to its base without letting `.`/`..` disappear (they are refused later). */
function joinRelative(base: string, relativePath: string): string {
  return `${base.replace(/\/+$/, "")}/${relativePath}`
}

/** True when a path string has an empty, `.` or `..` segment (judged before any normalization). */
export function hasDotSegment(path: string): boolean {
  return path.split(/[\\/]+/).slice(1).some((segment) => segment === "." || segment === "..")
}

function namesHubChat(found: Found): boolean {
  if (!found.chatIds.length && !found.subChatIds.length && !found.runIds.length) return false
  try {
    const db = getDatabase()
    const chatIds = new Set(found.chatIds)
    if (found.subChatIds.length) {
      for (const row of db.select({ chatId: subChats.chatId }).from(subChats).where(inArray(subChats.id, found.subChatIds)).all()) chatIds.add(row.chatId)
    }
    if (found.runIds.length) {
      for (const row of db.select({ chatId: runs.chatId }).from(runs).where(inArray(runs.id, found.runIds)).all()) chatIds.add(row.chatId)
    }
    if (!chatIds.size) return false
    return db
      .select({ kind: chats.kind })
      .from(chats)
      .where(inArray(chats.id, [...chatIds]))
      .all()
      .some((row) => row.kind === "hub")
  } catch {
    // No database (tests without one): nothing to look up.
    return false
  }
}

/** True when chat `chatId` is a Hub chat (false when unknown or without a database). */
export function isHubChat(chatId: string | null | undefined): boolean {
  if (!chatId) return false
  try {
    return getDatabase().select({ kind: chats.kind }).from(chats).where(eq(chats.id, chatId)).get()?.kind === "hub"
  } catch {
    return false
  }
}

/**
 * Throws the role error when a restricted device's input names a path
 * outside its scope or a Hub chat its role does not open.
 */
export function assertDeviceInput(ctx: GuardContext, path: string, spec: ProcedureAccessSpec | undefined, input: unknown): void {
  const role = ctx.deviceRoleValue as DeviceRole | undefined
  if (!role || role.preset === "owner" || !ctx.devicePermissions) return
  const found: Found = { absolute: [], bases: [], chatIds: [], subChatIds: [], runIds: [] }
  try {
    collect(input, found, 0, { left: MAX_KEYS })
  } catch (error) {
    if (error instanceof TooLarge) throw deviceRoleForbidden(role, "unclassified", null)
    throw error
  }
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const id = (input as { id?: unknown }).id
    if (isId(id) && CHAT_ID_PROCEDURES.has(path)) found.chatIds.push(id)
    if (isId(id) && SUB_CHAT_ID_PROCEDURES.has(path)) found.subChatIds.push(id)
  }
  const write = spec?.access === "write"
  const terminal = path.startsWith("terminal.")
  for (const [list, writes] of [[found.bases, false], [found.absolute, write]] as const) {
    for (const absolute of list) {
      if (hasDotSegment(absolute)) throw deviceRoleForbidden(role, "path", "files", ctx.devicePermissions.fileScope)
      assertDevicePath(ctx, absolute, { terminal, write: writes })
    }
  }
  if (namesHubChat(found)) {
    const level = ctx.devicePermissions.areas.hub
    if (level === "none") throw deviceRoleForbidden(role, "area", "hub")
    if (write && level !== "full") throw deviceRoleForbidden(role, "read-only", "hub")
  }
}

/** Reads the raw input for the guard; a malformed input is left to the procedure's own parser. */
export async function rawInputOf(getRawInput: () => Promise<unknown>): Promise<unknown> {
  try {
    return await getRawInput()
  } catch {
    return undefined
  }
}
