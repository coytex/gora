/**
 * Bulk archive and bulk delete of the chats selected in the Projects sidebar. The flows take their effects as
 * arguments (server calls, dialogs, toasts, the ⌘Z stack), so the sidebar wires them and the tests drive them.
 *
 * They keep the rules of the single-chat actions: a project's main chat and its task chats are never touched,
 * archiving asks first when terminals are running or a worktree is involved, the batch goes on the ⌘Z stack,
 * and deleting keeps the worktree folders on disk.
 */

export interface WorktreeStatus {
  hasWorktree: boolean
  uncommittedCount: number
}

/** Only the user's chats: main chats and task chats are filtered out. */
export function bulkActionChatIds(
  chatIds: readonly string[],
  mainChatIds: ReadonlySet<string>,
  taskChatIds: ReadonlySet<string>,
): string[] {
  return [...new Set(chatIds)].filter((id) => !mainChatIds.has(id) && !taskChatIds.has(id))
}

export interface ArchiveRisk {
  /** Terminal sessions that archiving kills (worktree chats only, as for one chat) */
  processCount: number
  /** Chats with a worktree folder */
  worktreeCount: number
  /** Uncommitted files over all worktrees */
  uncommittedCount: number
  /** Chats whose state could not be read */
  uncheckedCount: number
}

export interface ArchiveCheck {
  sessionCount: number
  worktree: WorktreeStatus
  /** The check failed: treat the chat as risky */
  unchecked?: boolean
}

export function summarizeArchiveRisk(checks: readonly ArchiveCheck[]): ArchiveRisk {
  return checks.reduce<ArchiveRisk>((risk, check) => ({
    processCount: risk.processCount + check.sessionCount,
    worktreeCount: risk.worktreeCount + (check.worktree.hasWorktree ? 1 : 0),
    uncommittedCount: risk.uncommittedCount + check.worktree.uncommittedCount,
    uncheckedCount: risk.uncheckedCount + (check.unchecked ? 1 : 0),
  }), { processCount: 0, worktreeCount: 0, uncommittedCount: 0, uncheckedCount: 0 })
}

/** Same rule as the single archive: running terminals or a worktree ask first. */
export function archiveNeedsConfirmation(risk: ArchiveRisk): boolean {
  return risk.processCount > 0 || risk.worktreeCount > 0 || risk.uncommittedCount > 0 || risk.uncheckedCount > 0
}

export type AutoAdvanceTarget = "next" | "previous" | "close" | string

/**
 * Where the open chat goes when it is archived with others: the auto-advance setting of the single archive,
 * skipping every chat of the batch. undefined: the open chat is not in the batch, nothing changes.
 */
export function chatAfterArchive(args: {
  order: readonly string[]
  archived: ReadonlySet<string>
  selectedChatId: string | null
  previousChatId: string | null
  target: AutoAdvanceTarget
}): string | null | undefined {
  const { order, archived, selectedChatId, previousChatId, target } = args
  if (!selectedChatId || !archived.has(selectedChatId)) return undefined
  if (target === "next") {
    const index = order.indexOf(selectedChatId)
    return order.find((id, i) => i > index && !archived.has(id)) ?? null
  }
  if (target === "previous") {
    return previousChatId && !archived.has(previousChatId) && order.includes(previousChatId) ? previousChatId : null
  }
  return null
}

export interface BulkArchiveDeps {
  mainChatIds: ReadonlySet<string>
  taskChatIds: ReadonlySet<string>
  /** A worktree-mode chat (has a branch): its terminals are killed on archive */
  isWorktreeChat: (chatId: string) => boolean
  fetchSessionCount: (chatId: string) => Promise<number>
  fetchWorktreeStatus: (chatId: string) => Promise<WorktreeStatus>
  confirm: (risk: ArchiveRisk, count: number) => Promise<boolean>
  archiveBatch: (chatIds: string[]) => Promise<unknown>
  onFailed: (error: unknown) => void
  /** After the server archived them: caches, auto-advance of the open chat */
  onArchived: (chatIds: string[]) => void
  restore: (chatIds: string[]) => Promise<unknown>
  /** Pushes the batch onto the ⌘Z stack (expires with the toast); returns its removal */
  pushUndo: (chatIds: string[]) => () => void
  showUndoToast: (count: number, undo: () => void) => void
}

export type BulkArchiveResult = "archived" | "cancelled" | "failed" | "empty"

export async function archiveChatsInBulk(chatIds: readonly string[], deps: BulkArchiveDeps): Promise<BulkArchiveResult> {
  const ids = bulkActionChatIds(chatIds, deps.mainChatIds, deps.taskChatIds)
  if (ids.length === 0) return "empty"

  const checks = await Promise.all(ids.map(async (id): Promise<ArchiveCheck> => {
    try {
      const [sessionCount, worktree] = await Promise.all([
        // Local mode: terminals are shared and are not killed on archive
        deps.isWorktreeChat(id) ? deps.fetchSessionCount(id) : Promise.resolve(0),
        deps.fetchWorktreeStatus(id),
      ])
      return { sessionCount, worktree }
    } catch {
      return { sessionCount: 0, worktree: { hasWorktree: false, uncommittedCount: 0 }, unchecked: true }
    }
  }))
  const risk = summarizeArchiveRisk(checks)
  if (archiveNeedsConfirmation(risk) && !(await deps.confirm(risk, ids.length))) return "cancelled"

  try {
    await deps.archiveBatch(ids)
  } catch (error) {
    deps.onFailed(error)
    return "failed"
  }
  deps.onArchived(ids)

  // One entry on the ⌘Z stack and one toast; either restores the whole batch, once
  let undone = false
  const removeUndo = deps.pushUndo(ids)
  deps.showUndoToast(ids.length, () => {
    if (undone) return
    undone = true
    removeUndo()
    void deps.restore(ids)
  })
  return "archived"
}

export interface BulkDeleteDeps {
  mainChatIds: ReadonlySet<string>
  taskChatIds: ReadonlySet<string>
  isWorktreeChat: (chatId: string) => boolean
  confirm: (count: number, worktreeCount: number) => Promise<boolean>
  /** Navigates away from a deleted open chat and hides the chats while the undo window runs */
  onHidden: (chatIds: string[]) => void
  /** Deletes after the undo window; the worktree folders stay on disk (deleteFiles: false) */
  scheduleDelete: (chatIds: string[]) => void
}

export async function deleteChatsInBulk(chatIds: readonly string[], deps: BulkDeleteDeps): Promise<boolean> {
  const ids = bulkActionChatIds(chatIds, deps.mainChatIds, deps.taskChatIds)
  if (ids.length === 0) return false
  const worktreeCount = ids.filter((id) => deps.isWorktreeChat(id)).length
  if (!(await deps.confirm(ids.length, worktreeCount))) return false
  deps.onHidden(ids)
  deps.scheduleDelete(ids)
  return true
}
