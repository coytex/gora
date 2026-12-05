import { EditorSelection, Transaction, type ChangeSpec, type EditorState, type TransactionSpec } from "@codemirror/state"

import { isolateHistory } from "@codemirror/commands"
import { translate } from "../../lib/i18n"

const annotation = [Transaction.userEvent.of("input.format"), isolateHistory.of("full")]
function replaceSelection(state: EditorState, from: number, to: number, insert: string, selectedFrom: number, selectedTo: number): TransactionSpec {
  const changes = state.changes({ from, to, insert })
  const reverse = state.selection.main.anchor > state.selection.main.head
  const range = EditorSelection.range(reverse ? selectedTo : selectedFrom, reverse ? selectedFrom : selectedTo)
  const ranges = state.selection.map(changes).ranges.slice()
  ranges[state.selection.mainIndex] = range
  return { changes, selection: EditorSelection.create(ranges, state.selection.mainIndex), annotations: annotation, scrollIntoView: true }
}
export function toggleInline(state: EditorState, marker: "**" | "*" | "~~" | "`"): TransactionSpec {
  const { from, to } = state.selection.main, text = state.sliceDoc(from, to), n = marker.length
  // A selected whole token or just its inner text both toggle cleanly.
  const selectedItalic = marker !== "*" || ((text.match(/^\*+/)?.[0].length ?? 0) % 2 === 1 && (text.match(/\*+$/)?.[0].length ?? 0) % 2 === 1)
  if (selectedItalic && text.length >= 2 * n && text.startsWith(marker) && text.endsWith(marker)) {
    const inner = text.slice(n, -n)
    return replaceSelection(state, from, to, inner, from, from + inner.length)
  }
  const surroundingItalic = marker !== "*" || ((state.sliceDoc(0,from).match(/\*+$/)?.[0].length ?? 0) % 2 === 1 && (state.sliceDoc(to).match(/^\*+/)?.[0].length ?? 0) % 2 === 1)
  if (surroundingItalic && from >= n && state.sliceDoc(from - n, from) === marker && state.sliceDoc(to, to + n) === marker) {
    return replaceSelection(state, from - n, to + n, text, from - n, from - n + text.length)
  }
  const inner = text || (marker === "`" ? translate("notesEditor.formatting.code") : translate("notesEditor.formatting.text"))
  return replaceSelection(state, from, to, marker + inner + marker, from + n, from + n + inner.length)
}
function selectedLines(state: EditorState) {
  const numbers = new Set<number>()
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from).number
    const last = state.doc.lineAt(range.to > range.from && state.doc.lineAt(range.to).from === range.to ? range.to - 1 : range.to).number
    for (let number = first; number <= last; number++) numbers.add(number)
  }
  return [...numbers].sort((a, b) => a - b).map(number => state.doc.line(number))
}
function lineChanges(state: EditorState, edits: ChangeSpec[]): TransactionSpec {
  const changes = state.changes(edits)
  return { changes, selection: state.selection.map(changes), annotations: annotation, scrollIntoView: true }
}
export function setHeading(state: EditorState, level: 0 | 1 | 2 | 3 | 4 | 5 | 6): TransactionSpec {
  return lineChanges(state, selectedLines(state).map(line => {
    const indent = line.text.match(/^\s*/)?.[0] ?? ""
    const heading = line.text.slice(indent.length).match(/^#{1,6}(?:[ \t]+|$)/)?.[0] ?? ""
    return { from: line.from + indent.length, to: line.from + indent.length + heading.length, insert: level ? "#".repeat(level) + " " : "" }
  }))
}
export function toggleLineBlock(state: EditorState, kind: "bullet" | "ordered" | "task" | "quote"): TransactionSpec {
  const lines = selectedLines(state)
  const patterns = { bullet: /^[-+*][ \t]+(?![ \t]*\[[ xX]\][ \t]+)/, ordered: /^\d+[.)]\s+/, task: /^[-+*]\s+\[[ xX]\]\s+/, quote: /^>\s?/ }
  const remove = lines.every(line => patterns[kind].test(line.text.trimStart()))
  const edits = lines.map((line, index) => {
    const indent = line.text.match(/^[ \t]*/)?.[0] ?? ""
    const body = line.text.slice(indent.length)
    const prefix = body.match(/^(?:[-+*]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+|>\s?)/)?.[0] ?? ""
    const insert = remove ? "" : kind === "ordered" ? `${index + 1}. ` : kind === "task" ? "- [ ] " : kind === "quote" ? "> " : "- "
    return { from: line.from + indent.length, to: line.from + indent.length + prefix.length, insert }
  })
  return lineChanges(state, edits)
}
export function insertMarkdownLink(state: EditorState): TransactionSpec {
  const { from, to } = state.selection.main, selected = state.sliceDoc(from, to)
  const existing = from > 0 && state.sliceDoc(from - 1, from) === "[" ? state.sliceDoc(to).match(/^\]\(([^)\n]*)\)/) : null
  if (existing) {
    const start = to + 2
    return replaceSelection(state, from, to, selected, start, start + existing[1].length)
  }
  const label = (selected || translate("notesEditor.formatting.text")).replace(/([\\\[\]])/g, "\\$1"), url = "https://example.com"
  const insert = `[${label}](${url})`, start = selected ? from + label.length + 3 : from + 1
  return replaceSelection(state, from, to, insert, start, start + (selected ? url.length : label.length))
}
export function insertFencedCode(state: EditorState): TransactionSpec {
  const { from, to } = state.selection.main, selected = state.sliceDoc(from, to)
  const beforeFence = state.sliceDoc(0, from).match(/(`{3,})[^\n]*\n$/)
  const afterFence = state.sliceDoc(to).match(/^\n(`{3,})(?=\n|$)/)
  if (beforeFence && afterFence && beforeFence[1] === afterFence[1]) {
    const start = from - beforeFence[0].length
    return replaceSelection(state, start, to + afterFence[0].length, selected, start, start + selected.length)
  }
  const fenced = selected.match(/^(`{3,})[^\n]*\n([\s\S]*?)\n\1$/)
  if (fenced) return replaceSelection(state, from, to, fenced[2], from, from + fenced[2].length)
  const content = selected || translate("notesEditor.formatting.code"), runs = content.match(/`+/g) ?? []
  const fence = "`".repeat(Math.max(3, ...runs.map(run => run.length + 1)))
  const before = from > state.doc.lineAt(from).from ? "\n" : ""
  const after = to < state.doc.length && state.sliceDoc(to, to + 1) !== "\n" ? "\n" : ""
  const insert = `${before}${fence}\n${content}${content.endsWith("\n") ? "" : "\n"}${fence}${after}`
  const start = from + before.length + fence.length + 1
  return replaceSelection(state, from, to, insert, start, start + content.length)
}
export function insertMarkdownTable(state: EditorState): TransactionSpec {
  const { from, to } = state.selection.main
  const before = from > state.doc.lineAt(from).from ? "\n" : ""
  const after = to < state.doc.length && state.sliceDoc(to, to + 1) !== "\n" ? "\n" : ""
  const table = translate("notesEditor.formatting.tableHeader")
  const start = from + before.length + 2
  return replaceSelection(state, from, to, before + table + after, start, start + translate("notesEditor.formatting.tableFirstColumn").length)
}
export function insertHorizontalRule(state: EditorState): TransactionSpec {
  const { from, to } = state.selection.main
  const before = from ? "\n\n" : "", after = to < state.doc.length ? "\n\n" : "\n"
  const insert = before + "---" + after, position = from + insert.length
  return replaceSelection(state, from, to, insert, position, position)
}
