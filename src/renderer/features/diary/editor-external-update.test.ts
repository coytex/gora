import { expect, it } from "vitest"
import { EditorSelection, EditorState } from "@codemirror/state"
import { history, undo, undoDepth } from "@codemirror/commands"
import { externalUpdate } from "./editor-external-update"

it("does nothing for identical source", () => {
  expect(externalUpdate(EditorState.create({ doc: "same" }), "same")).toBeNull()
})
it("preserves selection and unaffected undo across an external append", () => {
  let state = EditorState.create({ doc: "Original words", selection: { anchor: 5 }, extensions: [history()] })
  state = state.update({ changes: { from: 0, to: 8, insert: "Local" } }).state
  state = state.update({ selection: { anchor: 1, head: 4 } }).state
  state = state.update(externalUpdate(state, "Local words appended")!).state
  expect(state.selection.main.anchor).toBe(1)
  expect(state.selection.main.head).toBe(4)
  expect(undoDepth(state)).toBe(1)
  expect(undo({ state, dispatch: tr => { state = tr.state } })).toBe(true)
  expect(state.doc.toString()).toBe("Original words appended")
})
it("maps reversed and multiple selections around a minimal replacement", () => {
  let state = EditorState.create({ doc: "a middle z", selection: EditorSelection.create([EditorSelection.range(8, 2), EditorSelection.cursor(10)]), extensions: [EditorState.allowMultipleSelections.of(true)] })
  state = state.update(externalUpdate(state, "a M z")!).state
  expect(state.selection.ranges.map(r => [r.anchor, r.head])).toEqual([[3, 2], [5, 5]])
})
it("preserves authoritative text when overlapping Undo restores a prior local deletion", () => {
  let state = EditorState.create({ doc: "before", extensions: [history()] })
  state = state.update({ changes: { from: 0, to: 6, insert: "local" } }).state
  state = state.update(externalUpdate(state, "remote")!).state
  undo({ state, dispatch: tr => { state = tr.state } })
  // CodeMirror maps the inverse local replacement to an insertion after the remote text.
  // This deliberately documents its conflict semantics; it must not undo the remote edit.
  expect(state.doc.toString()).toBe("remotebefore")
})
it("handles empty source and emoji without corrupting text", () => {
  for (const [before, after] of [["", "😀"], ["😀", ""], ["a😀z", "a😁z"]]) {
    const state = EditorState.create({ doc: before })
    expect(state.update(externalUpdate(state, after)!).state.doc.toString()).toBe(after)
  }
})
