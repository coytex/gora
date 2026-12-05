/**
 * Pinned projects: the ids the owner pinned, in pin order (the first pinned stays first). They live in the profile's
 * key/value store (`hub_runtime`, key `projects.pinned`), on the runtime that owns the projects, so every device that
 * talks to it shows the same pins.
 */
import { getJson, setJson, type KvSqlite } from "../db/kv"

export const PINNED_PROJECTS_KEY = "projects.pinned"
/** More pins than this would not be pins any more. */
export const MAX_PINNED_PROJECTS = 100

export function readPinnedProjects(sqlite?: KvSqlite): string[] {
  const value = getJson<unknown>(PINNED_PROJECTS_KEY, sqlite)
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((id): id is string => typeof id === "string" && id.length > 0))]
}

/**
 * Pins or unpins one project and returns the new list. A project pinned again keeps its place; `existing`, when given,
 * drops the ids of projects that are gone.
 */
export function setProjectPinned(id: string, pinned: boolean, options: { existing?: ReadonlySet<string>; sqlite?: KvSqlite } = {}): string[] {
  let ids = readPinnedProjects(options.sqlite)
  if (options.existing) ids = ids.filter((item) => options.existing!.has(item) || item === id)
  if (pinned) { if (!ids.includes(id)) ids = [...ids, id].slice(-MAX_PINNED_PROJECTS) }
  else ids = ids.filter((item) => item !== id)
  setJson(PINNED_PROJECTS_KEY, ids, options.sqlite)
  return ids
}
