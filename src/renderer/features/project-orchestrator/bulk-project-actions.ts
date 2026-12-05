/**
 * Bulk actions on the projects selected in the Projects sidebar. Like bulk-chat-actions.ts the flows take their
 * effects as arguments (the archive set, toasts, the ⌘Z stack, the server call), so the section wires them and the
 * tests drive them.
 *
 * Archiving a project is a sidebar preference (project-prefs.ts): nothing on the server changes, so the undo is
 * exact. Deleting goes through the delete dialog (delete-projects-dialog.tsx) and `projects.deleteMany`.
 */

export interface BulkProjectArchiveDeps {
  isArchived: (projectId: string) => boolean
  setArchived: (projectId: string, archived: boolean) => void
  /** Pushes the batch onto the ⌘Z stack (expires with the toast); returns its removal */
  pushUndo: (projectIds: string[]) => () => void
  showUndoToast: (count: number, undo: () => void) => void
}

/** Archive the projects that are not archived yet: one toast, one ⌘Z entry; either restores the whole batch, once. */
export function archiveProjectsInBulk(projectIds: readonly string[], deps: BulkProjectArchiveDeps): string[] {
  const ids = [...new Set(projectIds)].filter((id) => !deps.isArchived(id))
  if (ids.length === 0) return []
  for (const id of ids) deps.setArchived(id, true)
  let undone = false
  const removeUndo = deps.pushUndo(ids)
  deps.showUndoToast(ids.length, () => {
    if (undone) return
    undone = true
    removeUndo()
    for (const id of ids) deps.setArchived(id, false)
  })
  return ids
}

/** «Вернуть из архива» for the archived projects of the selection. */
export function restoreProjectsInBulk(projectIds: readonly string[], deps: Pick<BulkProjectArchiveDeps, "isArchived" | "setArchived">): string[] {
  const ids = [...new Set(projectIds)].filter((id) => deps.isArchived(id))
  for (const id of ids) deps.setArchived(id, false)
  return ids
}

/** One result of `projects.deleteMany` (src/main/lib/projects/delete.ts), as the sidebar reads it. */
export interface ProjectDeleteResultLike {
  id: string
  name: string | null
  status: "deleted" | "busy" | "not_found" | "failed"
  folder: "trashed" | "kept" | "outside" | "missing" | "refused" | null
  worktreesKept: number
  busy?: { tasks: string[]; chats: string[] }
}

export interface ProjectDeleteSummary {
  /** Projects removed from Gora (also those that were already gone) */
  deletedIds: string[]
  /** Folders moved to the Files trash */
  trashedCount: number
  /** Names of projects whose folder stayed on disk although folders were to be deleted (outside Files, refused) */
  keptOnDisk: string[]
  worktreesKept: number
  /** Names of projects left alone because tasks or runs are going */
  busy: string[]
  failed: string[]
}

export function summarizeProjectDeletes(results: readonly ProjectDeleteResultLike[], deleteFolders: boolean): ProjectDeleteSummary {
  const name = (result: ProjectDeleteResultLike) => result.name ?? result.id
  const deleted = results.filter((result) => result.status === "deleted" || result.status === "not_found")
  return {
    deletedIds: deleted.map((result) => result.id),
    trashedCount: results.filter((result) => result.folder === "trashed").length,
    keptOnDisk: deleteFolders ? results.filter((result) => result.folder === "outside" || result.folder === "refused").map(name) : [],
    worktreesKept: deleteFolders ? results.reduce((sum, result) => sum + (result.status === "deleted" ? result.worktreesKept : 0), 0) : 0,
    busy: results.filter((result) => result.status === "busy").map(name),
    failed: results.filter((result) => result.status === "failed").map(name),
  }
}
