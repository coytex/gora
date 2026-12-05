/**
 * A chat the person just created is selected before the chat list has been fetched again, so it is not in the list yet.
 * The stale-selection check must not read that as «the chat is gone» and drop back to the empty «Новый чат» page (the
 * first message then seemed to vanish until the chat was opened from the sidebar).
 */
const PENDING_MS = 20_000
const created = new Map<string, number>()

export function markChatCreated(chatId: string, now: number = Date.now()): void {
  created.set(chatId, now)
}

/** Ids created within the last seconds that the list may not know yet. Expired ones are forgotten. */
export function pendingCreatedChatIds(now: number = Date.now()): string[] {
  for (const [id, at] of created) if (now - at > PENDING_MS) created.delete(id)
  return [...created.keys()]
}

export function resetCreatedChatsForTests(): void {
  created.clear()
}
