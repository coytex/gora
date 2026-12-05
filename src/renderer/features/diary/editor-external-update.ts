import { Transaction, type EditorState, type TransactionSpec } from "@codemirror/state"

/** Apply authoritative source without replacing unchanged text or recording a local undo step. */
export function externalUpdate(state: EditorState, value: string): TransactionSpec | null {
  const previous = state.doc.toString()
  if (previous === value) return null
  let from = 0
  const limit = Math.min(previous.length, value.length)
  while (from < limit && previous.charCodeAt(from) === value.charCodeAt(from)) from++
  // Keep UTF-16 surrogate pairs together when two emoji share their high surrogate.
  if (from > 0 && isHighSurrogate(previous.charCodeAt(from - 1))) from--
  let oldTo = previous.length
  let newTo = value.length
  while (oldTo > from && newTo > from && previous.charCodeAt(oldTo - 1) === value.charCodeAt(newTo - 1)) {
    oldTo--
    newTo--
  }
  if (oldTo < previous.length && isLowSurrogate(previous.charCodeAt(oldTo))) {
    oldTo++
    newTo++
  }
  // CodeMirror maps every selection and existing history through this small change.
  // An overlapping inverse deletion may become an insertion beside the authoritative text;
  // callers wanting a clean history after explicit conflict resolution should create a fresh state.
  return {
    changes: { from, to: oldTo, insert: value.slice(from, newTo) },
    annotations: Transaction.addToHistory.of(false),
  }
}

function isHighSurrogate(code: number) { return code >= 0xd800 && code <= 0xdbff }
function isLowSurrogate(code: number) { return code >= 0xdc00 && code <= 0xdfff }
