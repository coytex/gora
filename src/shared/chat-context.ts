/**
 * What the owner removed from a chat's context. One module for the server and the clients, so they never disagree
 * about which messages an agent may see.
 *
 * A message with `metadata.contextExcluded === true` stays in the transcript (the owner still reads it, dimmed) but is
 * never handed to an agent: not in a replayed history, not in a handoff to a fresh session. «Начать заново» is the same
 * mark on every message. Deleting a message takes it out of the transcript altogether.
 */

export const CONTEXT_EXCLUDED_KEY = "contextExcluded"

/**
 * Metadata that lets an engine resume the provider session that produced an answer. When the history changes
 * (a message deleted or taken out of the context) these are dropped from every message, so the next turn cannot
 * resume a session that still holds what the owner removed: it starts a fresh one from the remaining transcript.
 */
export const SESSION_ANCHOR_KEYS = ["sessionId", "shouldResume", "shouldForkResume"] as const

export function isContextExcluded(message: unknown): boolean {
  const metadata = (message as { metadata?: unknown } | null | undefined)?.metadata
  return !!metadata && typeof metadata === "object" && (metadata as Record<string, unknown>)[CONTEXT_EXCLUDED_KEY] === true
}

/** Gora's own note that a turn failed (`metadata.runError`): shown to the owner, never replayed to an agent as something it said. */
export function isRunErrorNote(message: unknown): boolean {
  const metadata = (message as { metadata?: unknown } | null | undefined)?.metadata
  return !!metadata && typeof metadata === "object" && typeof (metadata as Record<string, unknown>).runError === "string"
}

/** The messages an agent may see, in order. */
export function inContext<T>(messages: readonly T[]): T[] {
  return messages.some((m) => isContextExcluded(m) || isRunErrorNote(m)) ? messages.filter((message) => !isContextExcluded(message) && !isRunErrorNote(message)) : [...messages]
}

type Roled = { role?: unknown }

/**
 * The turn a message belongs to: the owner message that opened it, every answer it produced, up to the next owner
 * message. A message before the first owner message (a note nobody answered) is a turn of its own.
 * Returns the index range `[start, end)`; null when `index` is outside the list.
 */
export function turnRange(messages: readonly Roled[], index: number): { start: number; end: number } | null {
  if (!Number.isInteger(index) || index < 0 || index >= messages.length) return null
  let start = index
  while (start > 0 && messages[start]?.role !== "user") start -= 1
  // An assistant message with no owner message before it opens its own turn.
  if (messages[start]?.role !== "user") start = 0
  let end = Math.max(index, start) + 1
  while (end < messages.length && messages[end]?.role !== "user") end += 1
  return { start, end }
}

/** Key/value marker: the owner emptied this sub-chat on purpose (a sweep of empty chats must keep it). */
export const clearedMarkerKey = (subChatId: string): string => `chat_history_cleared:${subChatId}`
