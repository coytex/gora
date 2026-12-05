/**
 * ACP engines (Kimi, Codex …) have no hooks: the one thing Gora sees before a built-in tool runs is the
 * `session/request_permission` request. Engines that never send one (auto-approve) are NOT covered.
 */
import { eq } from "drizzle-orm"
import { chatRoots } from "../chat-files/roots"
import { getDatabase, subChats } from "../db"
import { denyReason } from "./guard"
import { guardContextFor } from "./hooks"
import { privateProjectIds } from "../project-visibility"

const PATH_KEYS = ["path", "file_path", "filepath", "filePath", "absolute_path", "absolutePath", "notebook_path"]

/** Why the tool call must not run, or null. `input` is the call's rawInput; `title` the engine's label for it. */
export function acpToolDenyReason(subChatId: string, input: unknown, title?: string | null): string | null {
  try {
    const args = (input && typeof input === "object" ? input : {}) as Record<string, unknown>
    const chatId = getDatabase().select({ chatId: subChats.chatId }).from(subChats).where(eq(subChats.id, subChatId)).get()?.chatId
    if (!chatId) return null
    const cwd = chatRoots(chatId)[0] ?? process.cwd()
    const ctx = guardContextFor(chatId, cwd)
    const command = typeof args.command === "string" ? args.command : Array.isArray(args.command) ? args.command.join(" ") : null
    if (command) {
      const hit = denyReason("Bash", { command }, ctx)
      if (hit) return hit
    }
    for (const key of PATH_KEYS) {
      const value = args[key]
      if (typeof value === "string" && value) {
        const hit = denyReason("Read", { file_path: value }, ctx)
        if (hit) return hit
      }
    }
    // No arguments announced: the label may carry the command ("Shell: cat .env").
    if (!command && Object.keys(args).length === 0 && title) return denyReason("Bash", { command: title.replace(/^[A-Za-z ]+:\s*/, "") }, ctx)
    return null
  } catch {
    // Fail closed once a private project exists; with none (or no database) there is nothing to protect.
    try { return privateProjectIds().size > 0 ? "Gora blocks this call: the project access guard could not check it." : null } catch { return null }
  }
}
