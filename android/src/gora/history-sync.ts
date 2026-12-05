import type {ChatView, TranscriptMessage} from './contracts';

/**
 * 2.0.0-beta.60 chat sync. One source of truth per chat: the server's `messageRevision` of the sub-chat (it grows with every transcript write).
 * The phone holds the revision of the newest page it shows (`ChatView.historyRevision`); a cheap `chats.getMeta` (no transcript) tells the
 * server's current one. A different number means the transcript moved on without this phone (another device, the desktop, a task, the
 * orchestrator) and the newest page is read again (`bridge.refreshHistory`). Pure helpers, so the rules are testable.
 */

/** `chats.getMeta` row: only what the phone reads. */
export interface ChatMeta {subChats?: Array<{id: string; messageRevision?: number | null}>}

/** The server's revision of one sub-chat from a `getMeta` answer; null when the server did not say (no such sub-chat, old server). */
export function metaRevision(meta: ChatMeta | null | undefined, subChatId: string): number | null {
  const value = meta?.subChats?.find(sub => sub.id === subChatId)?.messageRevision;
  return typeof value === 'number' ? value : null;
}

/** Without a revision to compare (an old server), the newest page is re-read every this many idle polls (the old, heavier safety net). */
export const BLIND_REFRESH_TICKS = 8;

/**
 * Should an idle chat re-read its newest page? `revision` is what the server reports now (null: not known). A chat that has its own turn or
 * run is never refreshed here (the run re-reads history when it settles, and a page swapped under a streaming answer would flicker).
 */
export function historyStale(view: ChatView, revision: number | null, ticks: number): boolean {
  if (!view.subChatId || view.pending || view.runId) return false;
  if (revision !== null && view.historyRevision !== undefined) return view.historyRevision !== revision;
  return ticks % BLIND_REFRESH_TICKS === 0;
}

/**
 * Loaded older pages stay valid after the newest page moved on (new turns only append; paging by index stays right), but not after a rewrite
 * (rewind, edit, compaction). A revision change alone cannot tell the two apart, the messages can: every loaded message that the newest page
 * also holds must sit at the same index with the same id, and the loaded range must not reach past the end of the transcript.
 */
export function olderStillValid(older: readonly TranscriptMessage[], start: number, history: readonly TranscriptMessage[], newestStart: number | undefined): boolean {
  if (!older.length) return true;
  if (newestStart === undefined) return false;
  const loadedEnd = start + older.length, total = newestStart + history.length;
  if (loadedEnd > total) return false;
  for (let index = Math.max(start, newestStart); index < loadedEnd; index++) {
    if (older[index - start].id !== history[index - newestStart].id) return false;
  }
  return true;
}
