/**
 * The renderer's mirror of the preview host's console and network entries (at most 200 each). A plain external
 * store, not React state: a noisy page updates the drawer only, never the dock around it.
 */
import type { ConsoleEntry, NetworkEntry } from "../../../../shared/preview-host"

export type { ConsoleEntry, NetworkEntry }
export const FEED_LIMIT = 200

type Kind = "console" | "network"
type EntryOf<K extends Kind> = K extends "console" ? ConsoleEntry : NetworkEntry

/** Entries by id: an update replaces the entry (a response arriving for a request), a new id is appended; oldest dropped past the limit. */
export function mergeEntries<T extends { id: number }>(current: T[], incoming: T[], limit = FEED_LIMIT): T[] {
  if (!incoming.length) return current
  const byId = new Map(current.map((entry) => [entry.id, entry]))
  for (const entry of incoming) byId.set(entry.id, entry)
  const merged = [...byId.values()].sort((a, b) => a.id - b.id)
  return merged.length > limit ? merged.slice(merged.length - limit) : merged
}

export class PreviewFeed {
  private state: { console: ConsoleEntry[]; network: NetworkEntry[] } = { console: [], network: [] }
  private readonly listeners = new Set<() => void>()

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  get<K extends Kind>(kind: K): EntryOf<K>[] {
    return this.state[kind] as EntryOf<K>[]
  }

  set<K extends Kind>(kind: K, entries: EntryOf<K>[]): void {
    this.state = { ...this.state, [kind]: entries.slice(-FEED_LIMIT) }
    this.emit()
  }

  upsert<K extends Kind>(kind: K, entries: EntryOf<K>[]): void {
    this.state = { ...this.state, [kind]: mergeEntries(this.state[kind] as EntryOf<K>[], entries) }
    this.emit()
  }

  reset(): void {
    this.state = { console: [], network: [] }
    this.emit()
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }
}
