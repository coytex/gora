import { WidgetType, type EditorView } from "@codemirror/view"
import { ensureSyntaxTree } from "@codemirror/language"
import { Transaction } from "@codemirror/state"
import { translate } from "../../lib/i18n"
import { isolateHistory, undo, redo } from "@codemirror/commands"
import { parseMarkdownTable, editMarkdownTableCell, addMarkdownTableRow, addMarkdownTableColumn, type TableEdit } from "./markdown-table"

type Context = { view: EditorView; from: number; text: string; onSource?: (view: EditorView, from: number) => void }
const contexts = new WeakMap<HTMLElement, Context>()
// Only the originating input skips normalization during its synchronous commit.
// Undo and external transactions still refresh a focused cell from source.
const ownCommits = new WeakMap<HTMLElement, HTMLInputElement>()
function latest(root: HTMLElement): Context | null {
  const context = contexts.get(root)
  if (!context) return null
  const { view, from, text } = context
  if (from < 0 || from + text.length > view.state.doc.length || view.state.sliceDoc(from, from + text.length) !== text) return null
  const tree = ensureSyntaxTree(view.state, from + text.length, 25)
  let node = tree?.resolveInner(from, 1) ?? null
  while (node && node.name !== "Table") node = node.parent
  if (!node || node.from !== from || node.to !== from + text.length) return null
  return context
}
function dispatchEdit(root: HTMLElement, edit: TableEdit | null): boolean {
  const context = latest(root)
  if (!context || !edit) return false
  if (edit.from < 0 || edit.to < edit.from || edit.to > context.text.length) return false
  const text = context.text.slice(0, edit.from) + edit.insert + context.text.slice(edit.to)
  if (!parseMarkdownTable(text)) return false
  // Install the updated source before synchronous view updates call updateDOM.
  contexts.set(root, { ...context, text })
  context.view.dispatch({ changes: { from: context.from + edit.from, to: context.from + edit.to, insert: edit.insert },
    annotations: [Transaction.userEvent.of("input.table"), isolateHistory.of("full")] })
  return true
}
function focusCell(root: HTMLElement, row: number, column: number) {
  queueMicrotask(() => {
    const input = root.querySelector<HTMLInputElement>(`input[data-row="${row}"][data-column="${column}"]`)
    input?.focus(); input?.select()
  })
}
function leaveTable(root: HTMLElement, end: boolean) {
  const context = latest(root)
  if (!context) return
  const position = context.from + (end ? context.text.length : 0)
  // Leave on a separate paragraph, so subsequent typing cannot corrupt the last row.
  const needsParagraph = end && context.view.state.sliceDoc(position, position + 2) !== "\n\n"
  context.view.dispatch({
    ...(needsParagraph ? { changes: { from: position, insert: "\n\n" }, annotations: [Transaction.userEvent.of("input.table"), isolateHistory.of("full")] } : {}),
    selection: { anchor: position + (end ? 2 : 0) }, scrollIntoView: true,
  })
  context.view.focus()
}
function commitCell(root: HTMLElement, input: HTMLInputElement) {
  const context = latest(root)
  if (!context) return
  ownCommits.set(root, input)
  try {
    dispatchEdit(root, editMarkdownTableCell(context.text, Number(input.dataset.row), Number(input.dataset.column), input.value))
  } finally {
    ownCommits.delete(root)
  }
}
function makeInput(root: HTMLElement, row: number, column: number): HTMLInputElement {
  const input = document.createElement("input")
  input.type = "text"; input.className = "cm-md-table-cell"
  input.dataset.row = String(row); input.dataset.column = String(column)
  input.setAttribute("aria-label", translate("notesEditor.tableWidget.cellLabel", { where: row === 0 ? translate("notesEditor.tableWidget.header") : translate("notesEditor.tableWidget.row", { row }), column: column + 1 }))
  input.addEventListener("input", () => { if (input.dataset.composing !== "true") commitCell(root, input) })
  input.addEventListener("compositionstart", () => { input.dataset.composing = "true" })
  input.addEventListener("compositionend", () => { delete input.dataset.composing; commitCell(root, input) })
  input.addEventListener("keydown", event => {
    if (event.isComposing) return
    if ((event.metaKey || event.ctrlKey) && !event.altKey &&
        (event.key.toLowerCase() === "z" || event.key.toLowerCase() === "y")) {
      event.preventDefault(); event.stopPropagation()
      const context = latest(root)
      if (context) {
        const command = event.key.toLowerCase() === "y" || event.shiftKey ? redo : undo
        command(context.view)
        if (!input.isConnected) context.view.focus()
      }
      return
    }
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); leaveTable(root, true); return }
    if (event.key !== "Tab" && event.key !== "Enter") return
    const context = latest(root), table = context && parseMarkdownTable(context.text)
    if (!context || !table) return
    event.preventDefault(); event.stopPropagation()
    const rows = table.cells.length, columns = table.header.length
    let targetRow = row, targetColumn = column
    if (event.key === "Enter") targetRow += event.shiftKey ? -1 : 1
    else {
      const index = row * columns + column + (event.shiftKey ? -1 : 1)
      targetRow = Math.floor(index / columns); targetColumn = (index + columns) % columns
    }
    if (targetRow < 0) { leaveTable(root, false); return }
    if (targetRow >= rows && !dispatchEdit(root, addMarkdownTableRow(context.text))) return
    focusCell(root, targetRow, targetColumn)
  })
  return input
}
function syncDOM(root: HTMLElement, context: Context) {
  contexts.set(root, context)
  const table = parseMarkdownTable(context.text)
  if (!table) return
  const element = root.querySelector("table")!
  let head = element.tHead
  if (!head) head = element.createTHead()
  let body = element.tBodies[0]
  if (!body) body = element.createTBody()
  for (let row = 0; row < table.cells.length; row++) {
    const section = row === 0 ? head : body, sectionRow = row === 0 ? 0 : row - 1
    const tr = section.rows[sectionRow] ?? section.insertRow()
    for (let column = 0; column < table.header.length; column++) {
      let cell = tr.cells[column]
      if (!cell) { cell = document.createElement(row === 0 ? "th" : "td"); tr.append(cell) }
      let input = cell.querySelector("input")
      if (!input) { input = makeInput(root, row, column); cell.append(input) }
      cell.style.textAlign = table.alignments[column] ?? "left"
      input.style.textAlign = table.alignments[column] ?? "left"
      const value = table.cells[row][column].value
      if (input.value !== value && input.dataset.composing !== "true" && ownCommits.get(root) !== input) {
        const start = input.selectionStart, end = input.selectionEnd, focused = document.activeElement === input
        input.value = value
        if (focused && start !== null && end !== null) input.setSelectionRange(Math.min(start, value.length), Math.min(end, value.length))
      }
    }
    while (tr.cells.length > table.header.length) tr.deleteCell(-1)
  }
  while (body.rows.length > table.rows.length) body.deleteRow(-1)
}
export class MarkdownTableWidget extends WidgetType {
  constructor(readonly text: string, readonly from: number, readonly onSource?: (view: EditorView, from: number) => void) { super() }
  eq(other: MarkdownTableWidget) { return this.text === other.text && this.from === other.from && this.onSource === other.onSource }
  toDOM(view: EditorView): HTMLElement {
    const root = document.createElement("div"); root.className = "cm-md-table"; root.contentEditable = "false"
    const scroll = document.createElement("div"); scroll.className = "cm-md-table-scroll"
    const table = document.createElement("table"); scroll.append(table); root.append(scroll)
    const toolbar = document.createElement("div"); toolbar.className = "cm-md-table-toolbar"
    const actions = [["row", translate("notesEditor.tableWidget.addRow")], ["column", translate("notesEditor.tableWidget.addColumn")], ["source", translate("notesEditor.tableWidget.source")]] as const
    for (const [action, label] of actions) {
      const button = document.createElement("button"); button.type = "button"; button.className = "cm-md-table-action"; button.dataset.action = action; button.textContent = label
      button.addEventListener("click", () => {
        const context = latest(root), parsed = context && parseMarkdownTable(context.text)
        if (!context || !parsed) return
        if (action === "source") context.onSource?.(context.view, context.from)
        else if (action === "row") { if (dispatchEdit(root, addMarkdownTableRow(context.text))) focusCell(root, parsed.cells.length, 0) }
        else if (dispatchEdit(root, addMarkdownTableColumn(context.text))) focusCell(root, 0, parsed.header.length)
      })
      toolbar.append(button)
    }
    root.append(toolbar)
    syncDOM(root, { view, from: this.from, text: this.text, onSource: this.onSource })
    return root
  }
  updateDOM(dom: HTMLElement, view: EditorView): boolean {
    if (!dom.classList.contains("cm-md-table")) return false
    syncDOM(dom, { view, from: this.from, text: this.text, onSource: this.onSource })
    return true
  }
  ignoreEvent() { return true }
  destroy(dom: HTMLElement) { contexts.delete(dom); ownCommits.delete(dom) }
}
