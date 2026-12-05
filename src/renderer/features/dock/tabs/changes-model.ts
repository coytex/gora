import { translate } from "../../../lib/i18n"

/** The pure part of the «Изменения» tab: paths, status, the commit selection and the buttons' state. */

export interface DiffFileLike {
  key: string
  oldPath: string
  newPath: string
  isNewFile?: boolean
  isDeletedFile?: boolean
}

export type ChangeStatus = "added" | "modified" | "deleted" | "renamed"

/** The path to show: the new one, or the old one for a deleted file (its new path is /dev/null). */
export function getDisplayPath(file: Pick<DiffFileLike, "oldPath" | "newPath">): string {
  if (file.newPath && file.newPath !== "/dev/null") return file.newPath
  if (file.oldPath && file.oldPath !== "/dev/null") return file.oldPath
  return file.newPath || file.oldPath
}

export function getFileStatus(file: DiffFileLike): ChangeStatus {
  if (file.isNewFile) return "added"
  if (file.isDeletedFile) return "deleted"
  if (
    file.oldPath &&
    file.newPath &&
    file.oldPath !== "/dev/null" &&
    file.newPath !== "/dev/null" &&
    file.oldPath !== file.newPath
  ) {
    return "renamed"
  }
  return "modified"
}

// ---------------------------------------------------------------------------
// Selection for commit
// ---------------------------------------------------------------------------

export interface CommitSelection {
  selected: ReadonlySet<string>
  /** Every path seen so far; null before the first list arrives */
  known: ReadonlySet<string> | null
}

export const EMPTY_SELECTION: CommitSelection = { selected: new Set(), known: null }

/**
 * Everything is selected when the list first arrives; a file that appears later is selected too, and a file
 * the owner unchecked stays unchecked. An empty list resets the selection.
 */
export function reconcileSelection(prev: CommitSelection, paths: readonly string[]): CommitSelection {
  if (paths.length === 0) return prev.known === null && prev.selected.size === 0 ? prev : EMPTY_SELECTION
  const all = new Set(paths)
  if (prev.known === null) return { selected: all, known: all }
  const selected = new Set<string>()
  for (const path of prev.selected) if (all.has(path)) selected.add(path)
  for (const path of all) if (!prev.known.has(path)) selected.add(path)
  return { selected, known: all }
}

export function toggleSelected(selection: CommitSelection, path: string): CommitSelection {
  const selected = new Set(selection.selected)
  if (selected.has(path)) selected.delete(path)
  else selected.add(path)
  return { ...selection, selected }
}

export function toggleAll(selection: CommitSelection, paths: readonly string[]): CommitSelection {
  const allSelected = paths.length > 0 && paths.every((path) => selection.selected.has(path))
  return { ...selection, selected: allSelected ? new Set() : new Set(paths) }
}

/** The selected paths in list order. */
export function selectedPathsOf(selection: CommitSelection, paths: readonly string[]): string[] {
  return paths.filter((path) => selection.selected.has(path))
}

export function selectionLabel(selectedCount: number, total: number): string {
  if (total === 0) return ""
  if (selectedCount === total) return total === 1 ? "" : translate("macDock.changes.selection.all", { count: total })
  if (selectedCount === 0) return translate("macDock.changes.selection.none")
  return translate("macDock.changes.selection.some", { selected: selectedCount, count: total })
}

// ---------------------------------------------------------------------------
// The file shown in the diff
// ---------------------------------------------------------------------------

/** The selected file when the list still has it, else the first file, else null. */
export function pickSelectedFile(paths: readonly string[], selected: string | null): string | null {
  if (selected && paths.includes(selected)) return selected
  return paths[0] ?? null
}

/** ↑ / ↓ in the file list: the neighbour of the shown file, the first one when none is shown. */
export function steppedPath(paths: readonly string[], current: string | null, delta: -1 | 1): string | null {
  if (paths.length === 0) return null
  const index = current ? paths.indexOf(current) : -1
  if (index === -1) return paths[0]
  return paths[Math.min(Math.max(index + delta, 0), paths.length - 1)]
}

// ---------------------------------------------------------------------------
// Highlight (⇧-click) and discard
// ---------------------------------------------------------------------------

/** ⇧-click: the paths from the shown file to the clicked one, inclusive; just the clicked one without an anchor. */
export function highlightRange(paths: readonly string[], anchor: string | null, clicked: string): Set<string> {
  const to = paths.indexOf(clicked)
  if (to === -1) return new Set()
  const from = anchor ? paths.indexOf(anchor) : -1
  if (from === -1) return new Set([clicked])
  const [start, end] = from <= to ? [from, to] : [to, from]
  return new Set(paths.slice(start, end + 1))
}

/** The highlight after the list changed: only paths that are still there. */
export function reconcileHighlight(highlight: ReadonlySet<string>, paths: readonly string[]): ReadonlySet<string> {
  if (highlight.size === 0) return highlight
  const all = new Set(paths)
  const next = new Set([...highlight].filter((path) => all.has(path)))
  return next.size === highlight.size ? highlight : next
}

export interface DiscardTarget {
  path: string
  /** A new file: discarding deletes it */
  isNew: boolean
}

/**
 * What «Отменить изменения…» on a row acts on: every highlighted file when the row is part of a ⇧-click range of
 * more than one, else the row alone.
 */
export function discardTargets(
  files: readonly DiffFileLike[],
  rowPath: string,
  highlight: ReadonlySet<string>,
): DiscardTarget[] {
  const useRange = highlight.size > 1 && highlight.has(rowPath)
  return files
    .filter((file) => (useRange ? highlight.has(getDisplayPath(file)) : getDisplayPath(file) === rowPath))
    .map((file) => ({ path: getDisplayPath(file), isNew: !!file.isNewFile }))
}

/** Checked out (tracked files) and deleted (new files), as two batches. */
export function splitDiscard(targets: readonly DiscardTarget[]): { tracked: string[]; untracked: string[] } {
  return {
    tracked: targets.filter((t) => !t.isNew).map((t) => t.path),
    untracked: targets.filter((t) => t.isNew).map((t) => t.path),
  }
}

/** The confirmation's wording for one file or many. */
export function discardDialogText(targets: readonly DiscardTarget[]): { title: string; body: string; action: string } {
  if (targets.length === 1) {
    const [target] = targets
    const name = target.path.split("/").pop() ?? target.path
    return target.isNew
      ? { title: translate("macDock.changes.discard.deleteTitle", { name }), body: translate("macDock.changes.discard.deleteBody"), action: translate("macDock.changes.discard.delete") }
      : {
          title: translate("macDock.changes.discard.oneTitle", { name }),
          body: translate("macDock.changes.discard.oneBody"),
          action: translate("macDock.changes.discard.action"),
        }
  }
  return {
    title: translate("macDock.changes.discard.manyTitle", { count: targets.length }),
    body: translate("macDock.changes.discard.manyBody"),
    action: translate("macDock.changes.discard.action"),
  }
}

/** «Отметить просмотренным» from the list: the same per-chat record the diff writes. */
export function toggleViewed<T extends { viewed: boolean; contentHash: string }>(
  viewed: Readonly<Record<string, T>>,
  key: string,
): Record<string, { viewed: boolean; contentHash: string }> {
  const current = viewed[key]
  return { ...viewed, [key]: { viewed: !current?.viewed, contentHash: current?.contentHash ?? "" } }
}

// ---------------------------------------------------------------------------
// Commit buttons
// ---------------------------------------------------------------------------

export type SyncKind = "loading" | "publish" | "pull" | "push" | "none"

export interface CommitButtonState {
  commit: { disabled: boolean; hint: string | null }
  commitAndPush: { disabled: boolean; hint: string | null }
}

/**
 * «Сохранить версию» needs a selection. «Сохранить и отправить» also needs the branch to be pushable: while the remote is ahead
 * (the owner has to pull first) or the status is still loading, it waits.
 */
export function commitButtonState(input: {
  selectedCount: number
  isBusy: boolean
  syncKind: SyncKind
  messageEmpty: boolean
}): CommitButtonState {
  const noSelection = input.selectedCount === 0
  const base = noSelection ? translate("macDock.changes.commit.noSelection") : input.messageEmpty ? translate("macDock.changes.commit.agentWrites") : null
  const pushBlock =
    input.syncKind === "pull"
      ? translate("macDock.changes.commit.pullFirst")
      : input.syncKind === "loading"
        ? translate("macDock.changes.commit.checkingBranch")
        : null
  return {
    commit: { disabled: noSelection || input.isBusy, hint: base },
    commitAndPush: { disabled: noSelection || input.isBusy || pushBlock !== null, hint: noSelection ? base : (pushBlock ?? base) },
  }
}

// ---------------------------------------------------------------------------
// Branch line
// ---------------------------------------------------------------------------

export interface BranchLine {
  branch: string
  /** «↑2»: commits not pushed, null when none */
  up: string | null
  /** «↓1»: commits to pull, null when none */
  down: string | null
  /** The branch has no upstream yet */
  unpublished: boolean
  folder: string
}

export function branchLine(input: {
  branch: string
  pushCount?: number
  pullCount?: number
  hasUpstream?: boolean
  worktreePath: string
}): BranchLine {
  const hasUpstream = input.hasUpstream ?? true
  return {
    branch: input.branch || translate("macDock.changes.noBranch"),
    up: hasUpstream && (input.pushCount ?? 0) > 0 ? `↑${input.pushCount}` : null,
    down: hasUpstream && (input.pullCount ?? 0) > 0 ? `↓${input.pullCount}` : null,
    unpublished: !hasUpstream,
    folder: input.worktreePath.split("/").filter(Boolean).pop() ?? "",
  }
}
