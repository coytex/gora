import type { EditorState, TransactionSpec } from "@codemirror/state"
import { isolateHistory } from "@codemirror/commands"
import { syntaxTree } from "@codemirror/language"
import { translate } from "../../lib/i18n"
import type { Completion, CompletionContext, CompletionResult } from "@codemirror/autocomplete"

export type MarkdownSelection = { from: number; to: number; text: string }
export type EditorInsertCommand = { id: string; label: string; aliases: string[]; markdown: string; field?: string }
const tr = (key: string) => translate(`notesEditor.commands.${key}`)
/** Texts are read through getters so they follow the interface language. */
export const editorCommands: EditorInsertCommand[] = [
  { id: "heading", get label() { return tr("heading.label") }, get aliases() { return ["heading", "h", ...tr("heading.aliases").split(",")] }, get markdown() { return tr("heading.markdown") }, get field() { return tr("heading.field") } },
  { id: "checklist", get label() { return tr("checklist.label") }, get aliases() { return ["checklist", "todo", ...tr("checklist.aliases").split(",")] }, get markdown() { return tr("checklist.markdown") }, get field() { return tr("checklist.field") } },
  { id: "table", get label() { return tr("table.label") }, get aliases() { return ["table", ...tr("table.aliases").split(",")] }, get markdown() { return tr("table.markdown") }, get field() { return tr("table.field") } },
  { id: "code", get label() { return tr("code.label") }, get aliases() { return ["code", ...tr("code.aliases").split(",")] }, get markdown() { return tr("code.markdown") }, get field() { return tr("code.field") } },
  { id: "quote", get label() { return tr("quote.label") }, get aliases() { return ["quote", ...tr("quote.aliases").split(",")] }, get markdown() { return tr("quote.markdown") }, get field() { return tr("quote.field") } },
  { id: "divider", get label() { return tr("divider.label") }, get aliases() { return ["divider", ...tr("divider.aliases").split(",")] }, get markdown() { return tr("divider.markdown") } },
  { id: "link", get label() { return tr("link.label") }, get aliases() { return ["link", ...tr("link.aliases").split(",")] }, get markdown() { return tr("link.markdown") }, get field() { return tr("link.field") } },
  { id: "image", get label() { return tr("image.label") }, get aliases() { return ["image", ...tr("image.aliases").split(",")] }, get markdown() { return tr("image.markdown") }, field: "https://" },
]

export function selectedMarkdown(state: EditorState): MarkdownSelection | null {
  const { from, to } = state.selection.main
  if (from === to) return null
  const text = state.doc.sliceString(from, to)
  return text.trim() ? { from, to, text } : null
}

export function slashQuery(state: EditorState, pos: number): { from: number; to: number; query: string } | null {
  if (!state.selection.main.empty) return null
  const line = state.doc.lineAt(pos)
  if (state.doc.sliceString(pos, line.to).trim()) return null
  const match = /^( {0,3})\/([\p{L}\p{N}_-]*)$/u.exec(state.doc.sliceString(line.from, pos))
  if (!match) return null
  for (let node = syntaxTree(state).resolveInner(Math.max(line.from, pos - 1), -1); node; node = node.parent!) {
    if (/^(FencedCode|CodeBlock|InlineCode|Link|Image)$/.test(node.name)) return null
  }
  return { from: line.from + match[1].length, to: pos, query: match[2] }
}

export function commandTransaction(command: EditorInsertCommand, from: number, to: number): TransactionSpec {
  const fieldStart = command.field ? command.markdown.indexOf(command.field) : command.markdown.length
  return {
    changes: { from, to, insert: command.markdown },
    selection: { anchor: from + fieldStart, head: from + fieldStart + (command.field?.length ?? 0) },
    userEvent: "input.complete",
    annotations: isolateHistory.of("full"),
    scrollIntoView: true,
  }
}

export function slashCompletion(context: CompletionContext): CompletionResult | null {
  const query = slashQuery(context.state, context.pos)
  if (!query) return null
  const search = query.query.toLocaleLowerCase()
  return {
    from: query.from, to: query.to, filter: false,
    options: editorCommands.filter(command => command.aliases.some(alias => alias.startsWith(search))).map((command): Completion => ({
      label: command.label, detail: `/${command.id}`, type: "text",
      apply: (view, _completion, from, to) => { view.dispatch(commandTransaction(command, from, to)); view.focus() },
    })),
  }
}
