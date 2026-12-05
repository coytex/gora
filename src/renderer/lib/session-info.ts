import type { SessionInfo } from "./atoms"

/**
 * What the agent reported at the start of a sub-chat's session (MCP servers,
 * tools, plugins, skills), kept per sub-chat: a chat must never show the MCP
 * servers of another chat's session (another project, another provider).
 */
export type SessionInfoBySubChat = Record<string, SessionInfo & { updatedAt?: number }>

/** Kept entries: the newest sessions only, localStorage is not an archive. */
export const SESSION_INFO_LIMIT = 50

function asMap(value: unknown): SessionInfoBySubChat {
  return value && typeof value === "object" && !Array.isArray(value) ? value as SessionInfoBySubChat : {}
}

/** The session info of one sub-chat, or null when it has not started a session yet. */
export function sessionInfoFor(map: unknown, subChatId: string | null | undefined): SessionInfo | null {
  if (!subChatId) return null
  const entry = asMap(map)[subChatId]
  return entry && typeof entry === "object" && Array.isArray(entry.mcpServers) ? entry : null
}

/** The map with this sub-chat's info replaced (or derived from its previous info), oldest entries dropped. */
export function withSubChatSessionInfo(
  map: unknown,
  subChatId: string,
  next: SessionInfo | ((previous: SessionInfo | null) => SessionInfo),
  now: number = Date.now(),
): SessionInfoBySubChat {
  const current = asMap(map)
  const info = typeof next === "function" ? next(sessionInfoFor(current, subChatId)) : next
  const entries = Object.entries({ ...current, [subChatId]: { ...info, updatedAt: now } })
  if (entries.length <= SESSION_INFO_LIMIT) return Object.fromEntries(entries)
  entries.sort(([, a], [, b]) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
  return Object.fromEntries(entries.slice(0, SESSION_INFO_LIMIT))
}
