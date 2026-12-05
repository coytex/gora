export interface BoardInteractionState {
  addingTaskFor: string | null
  editingTaskId: string | null
  taskFormOpen: boolean
  draggingTaskId: string | null
  editingBoardTitle?: boolean
  editingColumnId?: string | null
  columnFormOpen?: boolean
}

export type BoardRefreshDisposition = "ignore" | "defer" | "refresh"

export function isBoardInteractionActive(state: BoardInteractionState): boolean {
  return state.addingTaskFor !== null
    || state.editingTaskId !== null
    || state.taskFormOpen
    || state.draggingTaskId !== null
    || state.editingBoardTitle === true
    || Boolean(state.editingColumnId)
    || state.columnFormOpen === true
}

export function boardRefreshDisposition(input: {
  eventBoardId: string
  selectedBoardId: string | null
  interactionActive: boolean
}): BoardRefreshDisposition {
  if (!input.selectedBoardId || input.eventBoardId !== input.selectedBoardId) {
    return "ignore"
  }
  return input.interactionActive ? "defer" : "refresh"
}
