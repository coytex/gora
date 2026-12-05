import { expect, it } from "vitest"
import { history, undo } from "@codemirror/commands"
import { restoreEditorState, saveEditorState } from "./editor-state-cache"

it("keeps undo history with its own document when switching tabs", () => {
  const original = restoreEditorState("A", "First", [history()])
  saveEditorState("A", original.update({ changes: { from: 0, to: 5, insert: "Edited A" } }).state)
  let b = restoreEditorState("B", "Second", [history()])
  expect(undo({ state: b, dispatch: tr => { b = tr.state } })).toBe(false)
  expect(b.doc.toString()).toBe("Second")
  let a = restoreEditorState("A", "Edited A", [history()])
  expect(undo({ state: a, dispatch: tr => { a = tr.state } })).toBe(true)
  expect(a.doc.toString()).toBe("First")
})

it("isolates identical entry IDs and content across profile-qualified keys", () => {
  let a = restoreEditorState("profile-a:shared", "Private A", [history()])
  a = a.update({ changes: { from: 0, to: a.doc.length, insert: "Same" } }).state
  saveEditorState("profile-a:shared", a)
  let b = restoreEditorState("profile-b:shared", "Same", [history()])
  expect(undo({ state: b, dispatch: tr => { b = tr.state } })).toBe(false)
  expect(b.doc.toString()).toBe("Same")
})
it("restores externally appended source with mapped cursor and fresh history", () => {
  let state = restoreEditorState("external", "Original words", [history()])
  state = state.update({ changes: { from: 0, to: 8, insert: "Local" }, selection: { anchor: 3 } }).state
  saveEditorState("external", state)
  state = restoreEditorState("external", "Local words appended", [history()])
  expect(state.selection.main.head).toBe(3)
  expect(undo({ state, dispatch: tr => { state = tr.state } })).toBe(false)
  expect(state.doc.toString()).toBe("Local words appended")
})
it("evicts least recently used snapshots after thirty documents", () => {
  for (let index = 0; index < 30; index++) {
    let state = restoreEditorState(`lru:${index}`, "old", [history()])
    state = state.update({ changes: { from: 0, to: 3, insert: "new" } }).state
    saveEditorState(`lru:${index}`, state)
  }
  restoreEditorState("lru:0", "new", [history()])
  saveEditorState("lru:30", restoreEditorState("lru:30", "new", [history()]))
  let evicted = restoreEditorState("lru:1", "new", [history()])
  expect(undo({ state: evicted, dispatch: tr => { evicted = tr.state } })).toBe(false)
  let retained = restoreEditorState("lru:0", "new", [history()])
  expect(undo({ state: retained, dispatch: tr => { retained = tr.state } })).toBe(true)
})

it("cannot resurrect stale text after an overlapping authoritative replacement", () => {
  let state = restoreEditorState("overlap", "before", [history()])
  state = state.update({ changes: { from: 0, to: 6, insert: "local" }, selection: { anchor: 5, head: 1 } }).state
  saveEditorState("overlap", state)
  state = restoreEditorState("overlap", "remote", [history()])
  expect(undo({ state, dispatch: tr => { state = tr.state } })).toBe(false)
  expect(state.doc.toString()).toBe("remote")
  // The new extensions still record subsequent local edits normally.
  state = state.update({ changes: { from: 6, insert: "!" } }).state
  expect(undo({ state, dispatch: tr => { state = tr.state } })).toBe(true)
  expect(state.doc.toString()).toBe("remote")
})
