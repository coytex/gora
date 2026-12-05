import { Facet, StateField, type EditorState, type Range } from "@codemirror/state"
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view"
import { syntaxTree } from "@codemirror/language"
import { translate } from "../../lib/i18n"
import { safeMarkdownUrl } from "./markdown-url"
import { parseMarkdownTable } from "./markdown-table"
import { MarkdownTableWidget } from "./markdown-table-widget"

type SourceAction = (view: EditorView, from: number) => void

/** Maps an image URL from the markdown to the URL the <img> loads (e.g. a note-relative file). */
export const markdownImageResolver = Facet.define<(url: string) => string, (url: string) => string>({
  combine: (values) => values[0] ?? ((url) => url),
})
type Preview = { decorations: DecorationSet; atomic: DecorationSet }
const activeLines = (state: EditorState) => state.selection.ranges.map(r => `${state.doc.lineAt(r.from).number}:${state.doc.lineAt(r.to).number}`).join(",")

export function buildLivePreview(state: EditorState, onSource?: SourceAction): Preview {
  const ranges: Range<Decoration>[] = [], atomic: Range<Decoration>[] = []
  const code: Array<{ from: number; to: number }> = []
  const styledLines = new Set<string>()
  const inactive = (from: number, to: number) => !state.selection.ranges.some(r =>
    state.doc.lineAt(r.from).number <= state.doc.lineAt(to).number && state.doc.lineAt(r.to).number >= state.doc.lineAt(from).number)
  const lineStyle = (from: number, className: string) => {
    const start = state.doc.lineAt(from).from, key = `${start}:${className}`
    if (!styledLines.has(key)) { ranges.push(Decoration.line({ class: className }).range(start)); styledLines.add(key) }
  }
  const hide = (from: number, to: number) => { if (to > from) ranges.push(Decoration.replace({}).range(from, to)) }
  const replace = (from: number, to: number, widget: WidgetType, block = false) => {
    const range = Decoration.replace({ widget, block }).range(from, to)
    ranges.push(range); atomic.push(range)
  }
  syntaxTree(state).iterate({ enter(node) {
    const line = state.doc.lineAt(node.from)
    if (node.name === "Table") {
      const text = state.sliceDoc(node.from, node.to)
      code.push({ from: node.from, to: node.to })
      // Complex nested tables remain editable source rather than disappearing.
      if (parseMarkdownTable(text)) replace(node.from, node.to, new MarkdownTableWidget(text, node.from, onSource), true)
      return false
    }
    if (node.name === "FencedCode" || node.name === "CodeBlock") {
      code.push({ from: node.from, to: node.to })
      const last = state.doc.lineAt(node.to).number
      for (let n = line.number; n <= last; n++) {
        lineStyle(state.doc.line(n).from, "cm-md-code")
        if (n === line.number) lineStyle(state.doc.line(n).from, "cm-md-code-first")
        if (n === last) lineStyle(state.doc.line(n).from, "cm-md-code-last")
      }
      return false
    }
    if (node.name === "InlineCode") {
      code.push({ from: node.from, to: node.to })
      ranges.push(Decoration.mark({ class: "cm-md-inline-code" }).range(node.from, node.to))
    }
    if (node.name === "Image") {
      code.push({ from: node.from, to: node.to })
      const raw = state.sliceDoc(node.from, node.to), image = /^!\[([^\]]*)\]\((?:<([^>]+)>|([^\s)]+))(?:\s+"[^"]*")?\)$/.exec(raw)
      if (image && inactive(node.from, node.to) && safeMarkdownUrl(image[2] || image[3], true)) {
        replace(node.from, node.to, new ImageWidget(image[2] || image[3], image[1], node.from))
      }
      return false
    }
    if (node.name === "TaskMarker") {
      replace(node.from, node.to, new TaskWidget(state.sliceDoc(node.from, node.to).toLowerCase() === "[x]", node.from))
      return false
    }
    if (/^(?:ATX|Setext)Heading[1-6]$/.test(node.name)) lineStyle(node.from, `cm-md-heading-${node.name.slice(-1)}`)
    if (node.name === "Blockquote") {
      for (let n = line.number; n <= state.doc.lineAt(node.to).number; n++) lineStyle(state.doc.line(n).from, "cm-md-quote")
    }
    const inline = { StrongEmphasis: "cm-md-strong", Emphasis: "cm-md-emphasis", Strikethrough: "cm-md-strike" }[node.name]
    if (inline) ranges.push(Decoration.mark({ class: inline }).range(node.from, node.to))
    if (node.name === "Link") {
      code.push({ from: node.from, to: node.to })
      const urlNode = node.node.getChild("URL")
      const close = node.node.getChildren("LinkMark").find(child => state.sliceDoc(child.from, child.to) === "]")
      if (urlNode && close) {
        const href = safeMarkdownUrl(state.sliceDoc(urlNode.from, urlNode.to).replace(/^<|>$/g, ""))
        if (href) ranges.push(Decoration.mark({ class: "cm-md-link", attributes: { "data-md-href": href, title: translate("notesEditor.livePreview.openLink") } }).range(node.from, node.to))
        if (inactive(node.from, node.to)) { hide(node.from, node.from + 1); hide(close.from, node.to) }
      }
      return false
    }
    if (["HeaderMark", "EmphasisMark", "StrikethroughMark", "CodeMark", "QuoteMark"].includes(node.name) && inactive(node.from, node.to)) {
      const trailingSpace = ["HeaderMark", "QuoteMark"].includes(node.name) && state.sliceDoc(node.to, node.to + 1) === " " ? 1 : 0
      hide(node.from, node.to + trailingSpace)
    }
    if (node.name === "ListMark") {
      lineStyle(node.from, "cm-md-list-line")
      const task = /^[-+*]\s+\[[ xX]\]/.test(line.text.trimStart())
      if (task) hide(node.from, node.to + (state.sliceDoc(node.to, node.to + 1) === " " ? 1 : 0))
      else if (inactive(node.from, node.to) && /^[-+*]$/.test(state.sliceDoc(node.from, node.to))) replace(node.from, node.to, new BulletWidget())
    }
    if (node.name === "HorizontalRule" && inactive(node.from, node.to)) replace(node.from, node.to, new RuleWidget(node.from))
  } })
  // Wikilinks are an Obsidian extension; exclude all parsed code ranges.
  const source = state.doc.toString()
  for (const match of source.matchAll(/\[\[([^\]\n]+)\]\]/g)) {
    const from = match.index!, to = from + match[0].length
    if (code.some(range => range.from <= from && range.to >= to) || (source.slice(0, from).match(/\\+$/)?.[0].length ?? 0) % 2 === 1) continue
    const separator = match[1].indexOf("|"), target = (separator < 0 ? match[1] : match[1].slice(0, separator)).trim()
    ranges.push(Decoration.mark({ class: "cm-md-link", attributes: { "data-md-wiki": target, title: translate("notesEditor.livePreview.openNote") } }).range(from, to))
    if (inactive(from, to)) { hide(from, from + 2 + (separator < 0 ? 0 : separator + 1)); hide(to - 2, to) }
  }
  return { decorations: Decoration.set(ranges, true), atomic: Decoration.set(atomic, true) }
}

export function markdownLivePreview(onSource?: SourceAction) {
  return StateField.define<Preview>({
    create: state => buildLivePreview(state, onSource),
    update: (value, transaction) => transaction.docChanged || activeLines(transaction.startState) !== activeLines(transaction.state)
      || syntaxTree(transaction.startState) !== syntaxTree(transaction.state) ? buildLivePreview(transaction.state, onSource) : value,
    provide: field => [EditorView.decorations.from(field, value => value.decorations), EditorView.atomicRanges.of(view => view.state.field(field).atomic)],
  })
}

class BulletWidget extends WidgetType {
  eq() { return true }
  toDOM() { const span = document.createElement("span"); span.className = "cm-md-list-marker"; span.textContent = "•"; span.setAttribute("aria-hidden", "true"); return span }
  ignoreEvent() { return false }
}
class RuleWidget extends WidgetType {
  constructor(readonly from: number) { super() }
  eq(other: RuleWidget) { return other.from === this.from }
  toDOM(view: EditorView) {
    const span = document.createElement("span"); span.className = "cm-md-rule"
    span.addEventListener("mousedown", event => { event.preventDefault(); view.dispatch({ selection: { anchor: this.from } }); view.focus() })
    return span
  }
  ignoreEvent() { return false }
}
class ImageWidget extends WidgetType {
  constructor(readonly url: string, readonly alt: string, readonly from: number) { super() }
  eq(other: ImageWidget) { return other.url === this.url && other.alt === this.alt && other.from === this.from }
  toDOM(view: EditorView) {
    const img = document.createElement("img")
    img.src = view.state.facet(markdownImageResolver)(safeMarkdownUrl(this.url, true)); img.alt = this.alt; img.loading = "lazy"; img.className = "cm-md-image"
    img.addEventListener("load", () => view.requestMeasure())
    img.addEventListener("mousedown", event => { event.preventDefault(); view.dispatch({ selection: { anchor: this.from } }); view.focus() })
    return img
  }
  ignoreEvent() { return false }
}
class TaskWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly from: number) { super() }
  eq(other: TaskWidget) { return other.checked === this.checked && other.from === this.from }
  toDOM(view: EditorView) {
    const checkbox = document.createElement("input")
    checkbox.type = "checkbox"; checkbox.checked = this.checked; checkbox.className = "cm-md-task"; checkbox.setAttribute("aria-label", translate("notesEditor.livePreview.checkTask"))
    checkbox.addEventListener("mousedown", event => event.stopPropagation())
    checkbox.addEventListener("change", () => {
      if (/^\[[ xX]\]$/.test(view.state.sliceDoc(this.from, this.from + 3))) view.dispatch({ changes: { from: this.from + 1, to: this.from + 2, insert: checkbox.checked ? "x" : " " }, userEvent: "input" })
    })
    return checkbox
  }
}
