/**
 * Which projects of the sidebar have their chat list collapsed, remembered in localStorage. `null` means nothing
 * was saved yet: every project starts collapsed except the one of the open chat.
 */
export const COLLAPSED_STORAGE_KEY = "project-orchestrator:collapsed-projects"

export function readCollapsed(): Set<string> | null {
  try {
    const saved = localStorage.getItem(COLLAPSED_STORAGE_KEY)
    if (!saved) return null
    const ids: unknown = JSON.parse(saved)
    return Array.isArray(ids) ? new Set(ids.filter((id): id is string => typeof id === "string")) : null
  } catch { return null }
}

export function writeCollapsed(ids: ReadonlySet<string>): void {
  try { localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify([...ids])) } catch { /* Keep in-memory navigation when storage is unavailable. */ }
}

/** True when a project's chat list is collapsed (unsaved state: collapsed). */
export function isCollapsed(collapsed: ReadonlySet<string> | null, projectId: string): boolean {
  return collapsed?.has(projectId) ?? true
}

/** One project toggled; with no saved state yet, all `knownIds` start collapsed. */
export function toggleCollapsed(previous: ReadonlySet<string> | null, projectId: string, knownIds: readonly string[]): Set<string> {
  const next = new Set(previous ?? knownIds)
  if (next.has(projectId)) next.delete(projectId); else next.add(projectId)
  return next
}

/**
 * «Свернуть все» / «Развернуть все»: every project in `projectIds` collapsed (or expanded). The state of
 * projects not listed (an archived project while «Архив» is closed) is kept.
 */
export function setAllCollapsed(previous: ReadonlySet<string> | null, projectIds: readonly string[], collapse: boolean): Set<string> {
  const next = new Set(previous ?? projectIds)
  for (const id of projectIds) {
    if (collapse) next.add(id); else next.delete(id)
  }
  return next
}

/** Whether the shared control should offer «Развернуть все»: no listed project is open. */
export function everyCollapsed(collapsed: ReadonlySet<string> | null, projectIds: readonly string[]): boolean {
  return projectIds.every((id) => isCollapsed(collapsed, id))
}

/** The «Приватные» section of the sidebar folded or open (open until the owner folds it), remembered in localStorage. */
export const PRIVATE_COLLAPSED_STORAGE_KEY = "project-orchestrator:private-section-collapsed"

export function readPrivateCollapsed(): boolean {
  try { return localStorage.getItem(PRIVATE_COLLAPSED_STORAGE_KEY) === "1" } catch { return false }
}

export function writePrivateCollapsed(collapsed: boolean): void {
  try { localStorage.setItem(PRIVATE_COLLAPSED_STORAGE_KEY, collapsed ? "1" : "0") } catch { /* Keep in-memory state when storage is unavailable. */ }
}
