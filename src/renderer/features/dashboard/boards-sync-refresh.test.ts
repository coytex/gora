import { describe, expect, it } from "vitest"
import {
  boardRefreshDisposition,
  isBoardInteractionActive,
} from "./boards-sync-refresh"

describe("CAPTURE board automatic refresh gating", () => {
  it("defers a same-board sync event while task editing is active", () => {
    const interactionActive = isBoardInteractionActive({
      addingTaskFor: null,
      editingTaskId: "task-1",
      taskFormOpen: true,
      draggingTaskId: null,
    })
    expect(interactionActive).toBe(true)
    expect(boardRefreshDisposition({
      eventBoardId: "board-a",
      selectedBoardId: "board-a",
      interactionActive,
    })).toBe("defer")
  })

  it("defers during drag and refreshes as soon as interaction ends", () => {
    expect(isBoardInteractionActive({
      addingTaskFor: null,
      editingTaskId: null,
      taskFormOpen: false,
      draggingTaskId: "task-1",
    })).toBe(true)
    expect(boardRefreshDisposition({
      eventBoardId: "board-a",
      selectedBoardId: "board-a",
      interactionActive: false,
    })).toBe("refresh")
  })

  it("does not refresh another selected board", () => {
    expect(boardRefreshDisposition({
      eventBoardId: "board-b",
      selectedBoardId: "board-a",
      interactionActive: false,
    })).toBe("ignore")
  })

  it("defers refresh while column or board drafts are open", () => {
    expect(isBoardInteractionActive({
      addingTaskFor: null,
      editingTaskId: null,
      taskFormOpen: false,
      draggingTaskId: null,
      editingColumnId: "column-1",
    })).toBe(true)
    expect(isBoardInteractionActive({
      addingTaskFor: null,
      editingTaskId: null,
      taskFormOpen: false,
      draggingTaskId: null,
      editingBoardTitle: true,
    })).toBe(true)
  })
})
