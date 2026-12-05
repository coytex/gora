import { EditorState, StateEffect, type Extension } from "@codemirror/state"
import { externalUpdate } from "./editor-external-update"

export const EDITOR_STATE_CACHE_LIMIT = 30
const states = new Map<string, EditorState>()

/** The caller must provide a profile-qualified document key, never a bare entry ID. */
export function saveEditorState(cacheKey: string, state: EditorState) {
  states.delete(cacheKey)
  states.set(cacheKey, state)
  while (states.size > EDITOR_STATE_CACHE_LIMIT) states.delete(states.keys().next().value!)
}

export function restoreEditorState(cacheKey: string, doc: string, extensions: Extension[]): EditorState {
  const cached = states.get(cacheKey)
  if (!cached) return EditorState.create({ doc, extensions })
  const update = externalUpdate(cached, doc)
  // Authoritative text changed while this document was unmounted. Map its selection,
  // but start fresh history so Undo cannot reintroduce stale deleted text.
  const state = update
    ? EditorState.create({ doc, selection: cached.update(update).newSelection, extensions })
    : cached.update({ effects: StateEffect.reconfigure.of(extensions) }).state
  saveEditorState(cacheKey, state)
  return state
}
