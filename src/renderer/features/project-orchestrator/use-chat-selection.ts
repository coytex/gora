import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react"
import {
  applySelectionClick,
  EMPTY_SELECTION,
  extendSelectionByStep,
  pruneSelection,
  selectedInOrder,
  toggleSelection,
  type ChatSelection,
  type SelectionModifiers,
} from "./chat-selection"

/** A key pressed on a chat row, as the row reports it. */
export interface SelectionKey {
  key: string
  shift: boolean
  /** ⌘ or Ctrl */
  toggle: boolean
  alt: boolean
}

/** Overlays keep their own Esc (the same list as the screen-level Esc of agents-hotkeys-manager). */
const ESC_OVERLAY = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]'

/**
 * The multi-select of the Projects sidebar. Its own state, not the beta Kanban's selection atom: a selection
 * here never turns Kanban card clicks into toggles.
 *
 * - Only listed rows stay selected: collapsing a project, a search or an archive drops the rows it hides, so a
 *   hidden selection never comes back with the next Archive or Delete.
 * - Opening anything (another chat, the main chat, a task chat, a draft, a new chat, by click, hotkey or search)
 *   ends the selection.
 * - Esc ends it only with the focus in the projects list (Rule 12: the chat and the docks keep their Esc).
 */
export function useChatSelection(args: {
  /** The selectable rows in display order */
  selectableIds: readonly string[]
  selectedChatId: string | null
  selectedDraftId: string | null
  /** The projects list: Shift+↑/↓ moves the focus to rows inside it */
  containerRef: RefObject<HTMLElement | null>
  /** The attribute naming a row's id (`data-chat-id`; project headings use `data-project-id`) */
  rowAttribute?: string
  /** Where a Shift range starts when nothing was toggled yet (default: the open chat) */
  rangeStartId?: string | null
}) {
  const { selectableIds, selectedChatId, selectedDraftId, containerRef, rowAttribute = "data-chat-id" } = args
  const rangeStartId = args.rangeStartId === undefined ? selectedChatId : args.rangeStartId
  const [selection, setSelection] = useState<ChatSelection>(EMPTY_SELECTION)
  const selectableSet = useMemo(() => new Set(selectableIds), [selectableIds])

  useEffect(() => {
    setSelection((previous) => pruneSelection(previous, selectableSet))
  }, [selectableSet])

  const clear = useCallback(() => {
    setSelection((previous) => (previous.ids.size === 0 && !previous.anchor ? previous : EMPTY_SELECTION))
  }, [])

  const openRef = useRef({ chat: selectedChatId, draft: selectedDraftId })
  useEffect(() => {
    const open = openRef.current
    if (open.chat === selectedChatId && open.draft === selectedDraftId) return
    openRef.current = { chat: selectedChatId, draft: selectedDraftId }
    clear()
  }, [selectedChatId, selectedDraftId, clear])

  const selectedList = useMemo(() => selectedInOrder(selection.ids, selectableIds), [selection.ids, selectableIds])
  const selectedIds = useMemo(() => new Set(selectedList), [selectedList])
  const selectionMode = selectedList.length > 0

  /** A click on a chat row; true when it changed the selection instead of opening the chat. */
  const handleSelectClick = useCallback((chatId: string, modifiers: SelectionModifiers) => {
    const next = applySelectionClick(selection, chatId, modifiers, selectableIds, rangeStartId)
    // A plain click (or a modified click on a row that cannot be selected) opens the chat and ends the selection
    if (!next || !selectableSet.has(chatId)) {
      clear()
      return false
    }
    setSelection(next)
    return true
  }, [selection, selectableIds, selectableSet, rangeStartId, clear])

  const handleToggleChecked = useCallback((chatId: string) => {
    if (!selectableSet.has(chatId)) return
    setSelection((previous) => toggleSelection(previous, chatId))
  }, [selectableSet])

  /** A key on a chat row: Space toggles it, Shift+↑/↓ extends the range. True when the key was used. */
  const handleSelectKey = useCallback((chatId: string, key: SelectionKey) => {
    if (!selectableSet.has(chatId) || key.alt) return false
    if (key.key === " " && !key.shift) {
      setSelection((previous) => toggleSelection(previous, chatId))
      return true
    }
    if ((key.key === "ArrowDown" || key.key === "ArrowUp") && key.shift && !key.toggle) {
      const result = extendSelectionByStep(selection, chatId, key.key === "ArrowDown" ? 1 : -1, selectableIds)
      if (!result) return true
      setSelection(result.selection)
      const rows = containerRef.current?.querySelectorAll<HTMLElement>(`[${rowAttribute}]`) ?? []
      Array.from(rows).find((row) => row.getAttribute(rowAttribute) === result.focusId)?.focus()
      return true
    }
    return false
  }, [selection, selectableIds, selectableSet, containerRef, rowAttribute])

  /** onKeyDown of the projects list: Esc ends the selection while the focus is in the list. */
  const handleListKeyDown = useCallback((event: ReactKeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    if (!selectionMode) return
    if (event.target instanceof Element && event.target.closest(ESC_OVERLAY)) return
    event.preventDefault()
    clear()
  }, [selectionMode, clear])

  return {
    selectableSet,
    selectedIds,
    selectedList,
    selectionMode,
    clear,
    handleSelectClick,
    handleToggleChecked,
    handleSelectKey,
    handleListKeyDown,
  }
}
