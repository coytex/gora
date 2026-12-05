/**
 * «Скрыть старые»: result cards the owner took out of the waiting list without accepting or rejecting them. Only the list forgets
 * them; the chat keeps its changes and the card stays reachable from its chat. Key/value store, no migration.
 */
import { getJson, setJson } from "../db/kv"

const KEY = "waiting.hidden"
const MAX = 400

export const hiddenCards = (): Set<string> => new Set(Object.keys(getJson<Record<string, number>>(KEY) ?? {}))

/** Hides these cards; returns how many were not hidden before. */
export function hideCards(ids: string[], now = Date.now()): number {
  const store = getJson<Record<string, number>>(KEY) ?? {}
  let added = 0
  for (const id of ids.slice(0, MAX)) {
    if (typeof id !== "string" || !id || store[id]) continue
    store[id] = now
    added += 1
  }
  const keep = Object.entries(store).sort((a, b) => b[1] - a[1]).slice(0, MAX)
  setJson(KEY, Object.fromEntries(keep))
  return added
}
