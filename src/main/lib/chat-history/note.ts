/**
 * The line a fresh agent session is told after the owner removed messages from the chat (chat-history/index.ts). It
 * lives in the key/value store from the change until the first answer after it is saved. Kept apart from the service
 * so the run pipeline can read it without importing the engines.
 */
import { kv, type KvSqlite } from "../db/kv"

const NOTE_PREFIX = "chat_history_note:"

export type HistoryNoteKind = "removed" | "restarted"

export function writeHistoryNote(subChatId: string, kind: HistoryNoteKind, at: number, sqlite?: KvSqlite): void {
  kv.setJson(`${NOTE_PREFIX}${subChatId}`, { kind, at }, sqlite)
}

/** The note for the model; null when there is none to tell. */
export function readHistoryNote(subChatId: string, sqlite?: KvSqlite): string | null {
  try {
    const value = kv.getJson<{ kind?: unknown }>(`${NOTE_PREFIX}${subChatId}`, sqlite)
    if (!value) return null
    // i18n-ignore: text sent to the AI model
    return value.kind === "restarted"
      ? "[The owner started this chat over: the earlier messages were cleared from your context.]"
      : "[The owner removed some earlier messages from this chat. They are not in the conversation below: do not rely on or mention them.]"
  } catch {
    return null
  }
}

/** The first saved answer after a change has told the fresh session: the note is spent. */
export function clearHistoryNote(subChatId: string, sqlite?: KvSqlite): void {
  try { kv.remove(`${NOTE_PREFIX}${subChatId}`, sqlite) } catch { /* optional */ }
}
