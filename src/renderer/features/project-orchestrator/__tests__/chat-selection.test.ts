import { describe, expect, it } from "vitest"
import { applySelectionClick, EMPTY_SELECTION, extendSelectionByStep, pruneSelection, selectedInOrder, toggleSelection } from "../chat-selection"

const ROWS = ["c1", "c2", "c3", "c4", "c5"]
const plain = { toggle: false, range: false }
const cmd = { toggle: true, range: false }
const shift = { toggle: false, range: true }

describe("projects sidebar multi-select", () => {
  it("opens the chat on a plain click", () => {
    expect(applySelectionClick(EMPTY_SELECTION, "c2", plain, ROWS)).toBeNull()
  })

  it("toggles rows with ⌘/Ctrl-click", () => {
    let state = applySelectionClick(EMPTY_SELECTION, "c2", cmd, ROWS)!
    state = applySelectionClick(state, "c4", cmd, ROWS)!
    expect([...state.ids]).toEqual(["c2", "c4"])
    state = applySelectionClick(state, "c2", cmd, ROWS)!
    expect([...state.ids]).toEqual(["c4"])
    expect(state.anchor).toBe("c2")
  })

  it("selects a range from the anchor with Shift-click, in either direction", () => {
    const anchored = applySelectionClick(EMPTY_SELECTION, "c4", cmd, ROWS)!
    const down = applySelectionClick(anchored, "c2", shift, ROWS)!
    expect(selectedInOrder(down.ids, ROWS)).toEqual(["c2", "c3", "c4"])
    expect(down.anchor).toBe("c4")
  })

  it("starts a Shift range at the open chat when nothing was toggled", () => {
    const state = applySelectionClick(EMPTY_SELECTION, "c3", shift, ROWS, "c1")!
    expect(selectedInOrder(state.ids, ROWS)).toEqual(["c1", "c2", "c3"])
    const noAnchor = applySelectionClick(EMPTY_SELECTION, "c3", shift, ROWS, "main-chat")!
    expect([...noAnchor.ids]).toEqual(["c3"])
  })

  it("ignores rows that cannot be selected (main and task chats are not in the list)", () => {
    expect(applySelectionClick(EMPTY_SELECTION, "task-chat", cmd, ROWS)).toBe(EMPTY_SELECTION)
  })

  it("acts only on rows still listed, in display order (what «Архивировать» receives)", () => {
    let state = toggleSelection(EMPTY_SELECTION, "c5")
    state = toggleSelection(state, "c1")
    state = toggleSelection(state, "hidden-in-collapsed-project")
    expect(selectedInOrder(state.ids, ROWS)).toEqual(["c1", "c5"])
  })

  it("extends the range with Shift+↓/↑ from the focused row, and shrinks it going back", () => {
    let step = extendSelectionByStep(EMPTY_SELECTION, "c2", 1, ROWS)!
    expect(selectedInOrder(step.selection.ids, ROWS)).toEqual(["c2", "c3"])
    expect(step.focusId).toBe("c3")
    step = extendSelectionByStep(step.selection, "c3", 1, ROWS)!
    expect(selectedInOrder(step.selection.ids, ROWS)).toEqual(["c2", "c3", "c4"])
    step = extendSelectionByStep(step.selection, "c4", -1, ROWS)!
    expect(selectedInOrder(step.selection.ids, ROWS)).toEqual(["c2", "c3"])
    // Past the anchor the range flips to the other side
    step = extendSelectionByStep(step.selection, "c3", -1, ROWS)!
    step = extendSelectionByStep(step.selection, "c2", -1, ROWS)!
    expect(selectedInOrder(step.selection.ids, ROWS)).toEqual(["c1", "c2"])
    expect(extendSelectionByStep(step.selection, "c1", -1, ROWS)).toBeNull()
    expect(extendSelectionByStep(EMPTY_SELECTION, "task-chat", 1, ROWS)).toBeNull()
  })

  it("keeps rows toggled outside the Shift range", () => {
    const toggled = toggleSelection(EMPTY_SELECTION, "c5")
    const step = extendSelectionByStep({ ids: toggled.ids, anchor: null }, "c1", 1, ROWS)!
    expect(selectedInOrder(step.selection.ids, ROWS)).toEqual(["c1", "c2", "c5"])
  })

  it("drops rows that are no longer listed (collapsed project, search, archive) for good", () => {
    const state = { ids: new Set(["c1", "c4"]), anchor: "c4" }
    const pruned = pruneSelection(state, new Set(["c1", "c2"]))
    expect([...pruned.ids]).toEqual(["c1"])
    expect(pruned.anchor).toBeNull()
    expect(pruneSelection(pruned, new Set(["c1", "c2", "c4"]))).toBe(pruned)
  })
})
