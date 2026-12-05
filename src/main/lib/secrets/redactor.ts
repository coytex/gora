/** Per-chat/project redactors built from the vault, cached until the vault changes. */
import { createRedactor, type Redactor } from "../../../shared/secrets/redact"
import { projectIdForChat } from "../servers/scope"
import { resolveAllEntries, resolveAllPluginEntries, resolveEntries } from "./resolve"
import { getSecretsVersion } from "./store"

const NOOP = createRedactor([])
const cache = new Map<string, { version: number; redactor: Redactor }>()

export function getRedactorForProject(projectId: string | null): Redactor {
  try {
    const key = projectId ?? "\0global"
    const version = getSecretsVersion()
    const hit = cache.get(key)
    if (hit && hit.version === version) return hit.redactor
    // The secrets this project can use, and every plugin variable (redacted everywhere, usable nowhere).
    const redactor = createRedactor([...resolveEntries(projectId), ...resolveAllPluginEntries()].map(e => ({ name: e.name, value: e.value })))
    cache.set(key, { version, redactor })
    return redactor
  } catch {
    // The vault is unavailable (no table, locked store): redaction degrades to a no-op, never to a failed turn.
    return NOOP
  }
}

/** Every secret of every project: Gora tool results are not tied to one chat's scope. */
export function getRedactorForAll(): Redactor {
  try {
    const version = getSecretsVersion()
    const hit = cache.get("\0all")
    if (hit && hit.version === version) return hit.redactor
    const redactor = createRedactor(resolveAllEntries().map(e => ({ name: e.name, value: e.value })))
    cache.set("\0all", { version, redactor })
    return redactor
  } catch {
    return NOOP
  }
}

const CHAT_PROJECT_TTL_MS = 10_000
const chatProject = new Map<string, { at: number; projectId: string | null }>()

/** chat -> project is read at most every 10 s: the sink asks for a redactor on every streamed chunk. */
export function getRedactorForChat(chatId: string | null | undefined): Redactor {
  if (!chatId) return getRedactorForProject(null)
  const now = Date.now()
  let hit = chatProject.get(chatId)
  if (!hit || now - hit.at > CHAT_PROJECT_TTL_MS) {
    hit = { at: now, projectId: projectIdForChat(chatId) }
    if (chatProject.size > 500) chatProject.clear()
    chatProject.set(chatId, hit)
  }
  return getRedactorForProject(hit.projectId)
}

/** Tests and profile switches. */
export function resetRedactorCache(): void {
  cache.clear()
  chatProject.clear()
}
