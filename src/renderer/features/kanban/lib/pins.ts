/**
 * Pinned board chats: kept per project in the window's profile storage (`agent-pinned-chats-<projectId>`, the key the
 * board always used). The board reads every project's list, so «По проектам» shows pins of all lanes, and tells the
 * server (`kanban.syncPins`) because the auto-archive never takes a pinned chat.
 */
export const pinnedKey = (projectId: string): string => `agent-pinned-chats-${projectId}`

type Read = (key: string) => string | null
type Write = (key: string, value: string) => void

function parse(raw: string | null): string[] {
  try {
    const value = raw ? JSON.parse(raw) : []
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []
  } catch {
    return []
  }
}

/** Every pinned chat id of the given projects. */
export function readPinnedChats(projectIds: readonly string[], read: Read): Set<string> {
  const all = new Set<string>()
  for (const projectId of projectIds) for (const id of parse(read(pinnedKey(projectId)))) all.add(id)
  return all
}

/** Pin or unpin one chat in its project's list; returns whether it is pinned now. */
export function togglePinnedChat(projectId: string, chatId: string, read: Read, write: Write): boolean {
  const ids = new Set(parse(read(pinnedKey(projectId))))
  const pinned = !ids.has(chatId)
  if (pinned) ids.add(chatId)
  else ids.delete(chatId)
  write(pinnedKey(projectId), JSON.stringify([...ids]))
  return pinned
}
