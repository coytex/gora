/**
 * Multi-select of chat rows in the Projects sidebar, as in Finder: ⌘-click (Ctrl-click off the Mac) toggles a
 * row, Shift-click adds the range from the anchor to the clicked row, a plain click opens the chat.
 * From the keyboard: Space toggles the focused row, Shift+↑/↓ extends the range, Enter opens the chat.
 */
export interface ChatSelection {
  ids: ReadonlySet<string>
  /** The row a Shift-click range starts from: the last row toggled. */
  anchor: string | null
}

export interface SelectionModifiers {
  /** ⌘ (Mac) or Ctrl: toggle one row */
  toggle: boolean
  /** Shift: select a range */
  range: boolean
}

export const EMPTY_SELECTION: ChatSelection = { ids: new Set(), anchor: null }

/**
 * The selection after a click on `clickedId`, or null for a plain click (the row opens its chat).
 * `orderedIds` are the selectable rows in display order; `openChatId` is the open chat, the range anchor when
 * nothing was toggled yet.
 */
export function applySelectionClick(
  selection: ChatSelection,
  clickedId: string,
  modifiers: SelectionModifiers,
  orderedIds: readonly string[],
  openChatId: string | null = null,
): ChatSelection | null {
  if (!modifiers.toggle && !modifiers.range) return null
  if (!orderedIds.includes(clickedId)) return selection

  if (modifiers.range) {
    const anchor = [selection.anchor, openChatId].find((id): id is string => !!id && orderedIds.includes(id))
    if (!anchor) return { ids: new Set([...selection.ids, clickedId]), anchor: clickedId }
    const from = orderedIds.indexOf(anchor)
    const to = orderedIds.indexOf(clickedId)
    const ids = new Set(selection.ids)
    for (let i = Math.min(from, to); i <= Math.max(from, to); i++) ids.add(orderedIds[i]!)
    return { ids, anchor }
  }

  return toggleSelection(selection, clickedId)
}

/** The checkbox of a row: toggle it and make it the range anchor. */
export function toggleSelection(selection: ChatSelection, chatId: string): ChatSelection {
  const ids = new Set(selection.ids)
  if (ids.has(chatId)) ids.delete(chatId); else ids.add(chatId)
  return { ids, anchor: chatId }
}

/** The selected ids that are still listed, in display order (the bulk actions only touch these). */
export function selectedInOrder(selection: ReadonlySet<string>, orderedIds: readonly string[]): string[] {
  return orderedIds.filter((id) => selection.has(id))
}

/** The rows between two listed rows, both included. */
function rangeBetween(orderedIds: readonly string[], a: string, b: string): string[] {
  const from = orderedIds.indexOf(a)
  const to = orderedIds.indexOf(b)
  if (from < 0 || to < 0) return []
  return orderedIds.slice(Math.min(from, to), Math.max(from, to) + 1)
}

/**
 * Shift+↑/↓ on the focused row: the range from the anchor (the focused row when nothing was selected yet) moves
 * to the next row up or down, shrinking when it goes back towards the anchor, as in Finder. Rows toggled outside
 * the range stay selected. Null when the focused row cannot be selected or there is no row in that direction.
 */
export function extendSelectionByStep(
  selection: ChatSelection,
  focusedId: string,
  step: -1 | 1,
  orderedIds: readonly string[],
): { selection: ChatSelection; focusId: string } | null {
  const index = orderedIds.indexOf(focusedId)
  if (index < 0) return null
  const nextId = orderedIds[index + step]
  if (!nextId) return null
  const anchor = selection.anchor && orderedIds.includes(selection.anchor) && selection.ids.size > 0 ? selection.anchor : focusedId
  const ids = new Set(selection.ids)
  for (const id of rangeBetween(orderedIds, anchor, focusedId)) ids.delete(id)
  for (const id of rangeBetween(orderedIds, anchor, nextId)) ids.add(id)
  return { selection: { ids, anchor }, focusId: nextId }
}

/** Only the rows still listed stay selected (a collapsed project, a search, an archived chat drop theirs). */
export function pruneSelection(selection: ChatSelection, listed: ReadonlySet<string>): ChatSelection {
  if ([...selection.ids].every((id) => listed.has(id)) && (!selection.anchor || listed.has(selection.anchor))) return selection
  const ids = new Set([...selection.ids].filter((id) => listed.has(id)))
  return { ids, anchor: selection.anchor && listed.has(selection.anchor) ? selection.anchor : null }
}
