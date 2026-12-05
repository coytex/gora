import "./markdown-editor.css"
import { tags } from "@lezer/highlight"
import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { EditorState, Compartment, type Extension, type TransactionSpec } from "@codemirror/state"
import { EditorView, keymap, lineNumbers, placeholder, drawSelection, highlightActiveLine, dropCursor } from "@codemirror/view"
import { markdown, markdownLanguage } from "@codemirror/lang-markdown"
import { defaultKeymap, history, historyKeymap, undo, redo, undoDepth, redoDepth, indentWithTab } from "@codemirror/commands"
import { syntaxHighlighting, HighlightStyle, syntaxTree, foldGutter, foldKeymap, bracketMatching, indentOnInput } from "@codemirror/language"
import { search, searchKeymap, highlightSelectionMatches, openSearchPanel } from "@codemirror/search"
import { autocompletion, closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete"
import { SpacesIcon } from "./spaces-icons"
import { Bold, Italic, Link, List, ListOrdered, ListChecks, Quote, Code, Undo2, Redo2, Strikethrough, ChevronDown, Plus, Image, Minus, FileCode, Table } from "../../icons/gora"
import { IconAction } from "../../components/ui/icon-action"
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from "../../components/ui/dropdown-menu"
import { translate, useT } from "../../lib/i18n"
import { MarkdownPreview, safeMarkdownUrl } from "./markdown-preview"
import { markdownHeadings } from "./markdown-navigation"
import { slashCompletion, selectedMarkdown, editorCommands, commandTransaction, type MarkdownSelection } from "./editor-commands"
import { toggleInline, setHeading, toggleLineBlock, insertMarkdownLink, insertFencedCode, insertMarkdownTable, insertHorizontalRule } from "./markdown-formatting"
import { markdownLivePreview } from "./markdown-live-preview"
import { wikiCompletion } from "./markdown-completion"
import { restoreEditorState, saveEditorState } from "./editor-state-cache"
import { externalUpdate } from "./editor-external-update"

export type EditorMode = "live" | "source" | "read"
type Props = { documentId: string; cacheKey: string; value: string; mode: EditorMode; onModeChange: (mode: EditorMode) => void;
  onChange: (value: string) => void; onSelection: (selection: { from: number; to: number }) => void; onSave: () => void;
  entries: Array<{ id: string; title: string }>; onOpenLink: (target: string) => void; scrollTo?: number; scrollRequest?: number;
  formatting?: boolean; resetHistoryToken?: number;
  onAskSelection?: (text: string) => void; onCommentSelection?: (selection: MarkdownSelection) => void
  /** Extra CodeMirror extensions (paste handlers, image resolver, input rules); read once per cacheKey. */
  extensions?: Extension[]; placeholderText?: string }

type Tools = { heading: number; bold: boolean; italic: boolean; strike: boolean; code: boolean; undo: boolean; redo: boolean }
const emptyTools: Tools = { heading: 0, bold: false, italic: false, strike: false, code: false, undo: false, redo: false }
const theme = EditorView.theme({
  "&": { backgroundColor: "transparent", color: "hsl(var(--foreground))", minHeight: "320px" },
  ".cm-content": { caretColor: "hsl(var(--foreground))" },
  ".cm-scroller": { overflow: "visible" },
  "&.cm-focused": { outline: "none" },
  ".cm-cursor": { borderLeftColor: "hsl(var(--foreground))" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": { backgroundColor: "hsl(var(--primary) / .2) !important" },
  ".cm-gutters": { backgroundColor: "transparent", color: "hsl(var(--muted-foreground))", border: "none" },
  ".cm-panels, .cm-tooltip": { backgroundColor: "hsl(var(--popover))", color: "hsl(var(--popover-foreground))", borderColor: "hsl(var(--border))" },
})
const highlighting = syntaxHighlighting(HighlightStyle.define([
  { tag: tags.heading, fontWeight: "600" }, { tag: tags.strong, fontWeight: "700" }, { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" }, { tag: tags.monospace, fontFamily: "ui-monospace, SFMono-Regular, monospace" },
  { tag: tags.link, color: "hsl(var(--primary))" }, { tag: tags.processingInstruction, color: "hsl(var(--muted-foreground))" },
]))
const phrases = () => EditorState.phrases.of({ "Find": translate("notesEditor.editor.phrases.find"), "Replace": translate("notesEditor.editor.phrases.replace"), "next": translate("notesEditor.editor.phrases.next"), "previous": translate("notesEditor.editor.phrases.previous"), "all": translate("notesEditor.editor.phrases.all"), "match case": translate("notesEditor.editor.phrases.matchCase"), "regexp": translate("notesEditor.editor.phrases.regexp"), "by word": translate("notesEditor.editor.phrases.byWord"), "replace": translate("notesEditor.editor.phrases.replaceLower"), "replace all": translate("notesEditor.editor.phrases.replaceAll"), "close": translate("notesEditor.editor.phrases.close"), "current match": translate("notesEditor.editor.phrases.currentMatch"), "replaced $ matches": translate("notesEditor.editor.phrases.replacedMatches"), "No matches found": translate("notesEditor.editor.phrases.noMatches"), "Fold line": translate("notesEditor.editor.phrases.foldLine"), "Unfold line": translate("notesEditor.editor.phrases.unfoldLine"), "to": translate("notesEditor.editor.phrases.to") })
function toolsFor(state: EditorState): Tools {
  const tools = { ...emptyTools, undo: undoDepth(state) > 0, redo: redoDepth(state) > 0 }
  const heading = /^(?: {0,3})(#{1,6})\s/.exec(state.doc.lineAt(state.selection.main.head).text)
  tools.heading = heading?.[1].length ?? 0
  for (let node = syntaxTree(state).resolveInner(state.selection.main.from, 1); node; node = node.parent!) {
    if (node.name === "StrongEmphasis") tools.bold = true
    if (node.name === "Emphasis") tools.italic = true
    if (node.name === "Strikethrough") tools.strike = true
    if (node.name === "InlineCode") tools.code = true
  }
  return tools
}

export function MarkdownEditor(props: Props) {
  const t = useT()
  const root = useRef<HTMLDivElement>(null), parent = useRef<HTMLDivElement>(null), view = useRef<EditorView | null>(null)
  const current = useRef(props); current.current = props
  const rendering = useRef(new Compartment()), historySlot = useRef(new Compartment())
  const live = useRef<ReturnType<typeof markdownLivePreview> | null>(null)
  const previousMode = useRef(props.mode)
  const previousEditingMode = useRef<EditorMode>(props.mode === "read" ? "live" : props.mode)
  const resetToken = useRef(props.resetHistoryToken)
  const [selection, setSelection] = useState<MarkdownSelection | null>(null)
  const [bubble, setBubble] = useState<{ x: number; y: number } | null>(null)
  const [tools, setTools] = useState<Tools>(emptyTools)
  const modeExtensions = (mode: EditorMode) => [EditorState.readOnly.of(mode === "read"), EditorView.editable.of(mode !== "read"),
    ...(mode === "source" ? [lineNumbers(), foldGutter(), highlightActiveLine()] : mode === "live" && live.current ? [live.current, foldGutter()] : [])]
  const locateBubble = () => {
    const editor = view.current
    if (!editor || current.current.mode === "read" || !editor.hasFocus || editor.state.selection.main.empty) { setBubble(null); return }
    const { from, to } = editor.state.selection.main, start = editor.coordsAtPos(from), end = editor.coordsAtPos(to)
    const frame = root.current?.closest(".diary-document-scroller")?.getBoundingClientRect() ?? root.current?.getBoundingClientRect()
    if (!start || !end || !frame || end.bottom < frame.top || start.top > frame.bottom) { setBubble(null); return }
    setBubble({ x: Math.max(8, Math.min(window.innerWidth - 268, start.left)), y: Math.max(frame.top + 42, Math.min(start.top - 42, window.innerHeight - 48)) })
  }
  useEffect(() => {
    if (!parent.current) return
    live.current = markdownLivePreview((editor, from) => {
      current.current.onModeChange("source")
      editor.dispatch({ selection: { anchor: from }, effects: EditorView.scrollIntoView(from, { y: "nearest" }) })
    })
    const editor = new EditorView({ parent: parent.current, state: restoreEditorState(props.cacheKey, current.current.value, [
      markdown({ base: markdownLanguage }), historySlot.current.of(history()), drawSelection(), dropCursor(), closeBrackets(), bracketMatching(), indentOnInput(),
      placeholder(current.current.placeholderText ?? translate("notesEditor.editor.placeholder")),
      ...(current.current.extensions ?? []),
      search({ top: true }), highlightSelectionMatches(), highlighting, theme, phrases(), EditorView.lineWrapping,
      EditorView.contentAttributes.of({ "aria-label": translate("notesEditor.editor.contentLabel"), spellcheck: "true", autocapitalize: "sentences" }),
      rendering.current.of(modeExtensions(current.current.mode)),
      autocompletion({ override: [wikiCompletion(() => current.current.entries), slashCompletion], defaultKeymap: true }),
      keymap.of([
        { key: "Mod-b", run: v => { v.dispatch(toggleInline(v.state, "**")); return true } },
        { key: "Mod-i", run: v => { v.dispatch(toggleInline(v.state, "*")); return true } },
        { key: "Mod-Shift-x", run: v => { v.dispatch(toggleInline(v.state, "~~")); return true } },
        { key: "Mod-k", run: v => { v.dispatch(insertMarkdownLink(v.state)); return true } },
        { key: "Mod-s", run: () => { current.current.onSave(); return true } },
        { key: "Mod-Shift-7", run: v => { v.dispatch(toggleLineBlock(v.state, "ordered")); return true } },
        { key: "Mod-Shift-8", run: v => { v.dispatch(toggleLineBlock(v.state, "bullet")); return true } },
        ...closeBracketsKeymap, indentWithTab, ...defaultKeymap, ...historyKeymap, ...searchKeymap, ...foldKeymap,
      ]),
      EditorView.updateListener.of(update => {
        if (update.docChanged) current.current.onChange(update.state.doc.toString())
        if (update.selectionSet || update.docChanged) {
          current.current.onSelection({ from: update.state.selection.main.from, to: update.state.selection.main.to })
          const next = selectedMarkdown(update.state)
          setSelection(previous => previous?.from === next?.from && previous?.to === next?.to && previous?.text === next?.text ? previous : next)
        }
        if (update.selectionSet || update.docChanged || update.transactions.length) {
          const next = toolsFor(update.state)
          setTools(previous => Object.keys(next).every(key => next[key as keyof Tools] === previous[key as keyof Tools]) ? previous : next)
        }
        if (update.selectionSet || update.docChanged || update.focusChanged || update.geometryChanged) requestAnimationFrame(locateBubble)
      }),
      EditorView.domEventHandlers({ click(event) {
        const target = (event.target as Element)?.closest?.("[data-md-href], [data-md-wiki]")
        if (!target || (!event.metaKey && !event.ctrlKey)) return false
        event.preventDefault()
        const wiki = target.getAttribute("data-md-wiki"), href = safeMarkdownUrl(target.getAttribute("data-md-href") ?? "")
        if (wiki) current.current.onOpenLink(wiki)
        else if (/^(https?:|mailto:)/i.test(href)) void window.desktopApi.openExternal(href)
        else if (href.startsWith("#")) {
          const heading = markdownHeadings(editor.state.doc.toString()).find(h => h.text.toLocaleLowerCase().replace(/\s+/g, "-") === decodeURIComponent(href.slice(1)).toLocaleLowerCase())
          if (heading) editor.dispatch({ selection: { anchor: heading.from }, effects: EditorView.scrollIntoView(heading.from, { y: "start" }) })
        } else if (href) current.current.onOpenLink(decodeURIComponent(href).replace(/\.md$/i, ""))
        return true
      } }),
    ]) })
    view.current = editor
    current.current.onSelection({ from: editor.state.selection.main.from, to: editor.state.selection.main.to })
    setSelection(selectedMarkdown(editor.state)); setTools(toolsFor(editor.state))
    window.addEventListener("scroll", locateBubble, true); window.addEventListener("resize", locateBubble)
    return () => {
      window.removeEventListener("scroll", locateBubble, true); window.removeEventListener("resize", locateBubble)
      saveEditorState(props.cacheKey, editor.state); editor.destroy(); view.current = null
    }
  }, [props.cacheKey])
  useEffect(() => {
    const editor = view.current
    if (!editor) return
    const update = externalUpdate(editor.state, props.value)
    // A new authoritative version must not be mixed with inverse edits from an older version.
    // Local save acknowledgements have identical source and retain the full undo history.
    const reset = !!update || resetToken.current !== props.resetHistoryToken
    if (reset) { editor.dispatch({ effects: historySlot.current.reconfigure([]) }); resetToken.current = props.resetHistoryToken }
    if (update) editor.dispatch(update)
    if (reset) editor.dispatch({ effects: historySlot.current.reconfigure(history()) })
  }, [props.value, props.resetHistoryToken])
  useEffect(() => {
    const editor = view.current
    if (!editor) return
    editor.dispatch({ effects: rendering.current.reconfigure(modeExtensions(props.mode)) })
    editor.requestMeasure()
    if (props.mode !== "read") {
      previousEditingMode.current = props.mode
      if (previousMode.current !== props.mode) requestAnimationFrame(() => view.current?.focus())
    } else {
      setBubble(null)
      if (previousMode.current !== props.mode) root.current?.querySelector<HTMLElement>(".markdown-read-view")?.focus()
    }
    previousMode.current = props.mode
  }, [props.mode])
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return
      const documentPage = root.current?.closest(".diary-document-page")
      if (!documentPage?.contains(event.target as Node)) return
      const key = /^Key[ESF]$/.test(event.code) ? event.code.slice(3).toLowerCase() : event.key.toLowerCase()
      if (key === "s") { event.preventDefault(); event.stopImmediatePropagation(); current.current.onSave(); return }
      if (key === "f" && current.current.mode !== "read" && root.current?.contains(event.target as Node)) {
        event.preventDefault(); event.stopImmediatePropagation(); if (view.current) openSearchPanel(view.current); return
      }
      if (key !== "e") return
      event.preventDefault(); event.stopImmediatePropagation()
      current.current.onModeChange(event.shiftKey ? (current.current.mode === "source" ? "live" : "source") : current.current.mode === "read" ? previousEditingMode.current : "read")
      requestAnimationFrame(() => { if (current.current.mode !== "read") view.current?.focus() })
    }
    window.addEventListener("keydown", handler, true)
    return () => window.removeEventListener("keydown", handler, true)
  }, [])
  useEffect(() => {
    if (props.scrollTo == null || !view.current || props.mode === "read") return
    const pos = Math.min(props.scrollTo, view.current.state.doc.length)
    view.current.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "start" }) }); view.current.focus()
  }, [props.scrollTo, props.scrollRequest])
  const apply = (command: (state: EditorState) => TransactionSpec) => { if (view.current) { view.current.dispatch(command(view.current.state)); view.current.focus() } }
  const button = (label: string, Icon: typeof Bold, action: () => unknown, pressed?: boolean, disabled = false) => <button type="button" title={label} aria-label={label} aria-pressed={pressed} disabled={disabled} className="markdown-format-button" onMouseDown={event => event.preventDefault()} onClick={action}><Icon size={15} strokeWidth={1.65} /></button>
  const actOnSelection = (action: "ask" | "comment") => {
    const selected = view.current && selectedMarkdown(view.current.state)
    if (!selected) return
    if (action === "ask") current.current.onAskSelection?.(selected.text)
    else current.current.onCommentSelection?.(selected)
  }
  return <div ref={root} className="markdown-editor" data-mode={props.mode}>
    {props.mode !== "read" && props.formatting && <div role="toolbar" aria-label={t("notesEditor.editor.formatting")} className="markdown-formatbar" data-active={selection ? "" : undefined}>
      <div className="markdown-format-group"><DropdownMenu><DropdownMenuTrigger asChild><button className="markdown-block-select" aria-label={t("notesEditor.editor.paragraphStyle")}>{tools.heading ? t("notesEditor.editor.heading", { n: tools.heading }) : t("notesEditor.editor.text")}<ChevronDown size={12} /></button></DropdownMenuTrigger><DropdownMenuContent align="start" onCloseAutoFocus={event => { event.preventDefault(); view.current?.focus() }}>
        <DropdownMenuItem onSelect={() => apply(state => setHeading(state, 0))}>{t("notesEditor.editor.plain")}</DropdownMenuItem>
        {[1,2,3,4,5,6].map(n => <DropdownMenuItem key={n} onSelect={() => apply(state => setHeading(state, n as 1|2|3|4|5|6))}>{t("notesEditor.editor.heading", { n })}</DropdownMenuItem>)}
      </DropdownMenuContent></DropdownMenu></div>
      <span className="markdown-format-divider" />
      <div className="markdown-format-group">{button(t("notesEditor.editor.bold"), Bold, () => apply(state => toggleInline(state, "**")), tools.bold)}{button(t("notesEditor.editor.italic"), Italic, () => apply(state => toggleInline(state, "*")), tools.italic)}{button(t("notesEditor.editor.strike"), Strikethrough, () => apply(state => toggleInline(state, "~~")), tools.strike)}{button(t("notesEditor.editor.inlineCode"), Code, () => apply(state => toggleInline(state, "`")), tools.code)}{button(t("notesEditor.editor.link"), Link, () => apply(insertMarkdownLink))}</div>
      <span className="markdown-format-divider" />
      <div className="markdown-format-group">{button(t("notesEditor.editor.bullets"), List, () => apply(state => toggleLineBlock(state, "bullet")))}{button(t("notesEditor.editor.numbered"), ListOrdered, () => apply(state => toggleLineBlock(state, "ordered")))}{button(t("notesEditor.commands.checklist.label"), ListChecks, () => apply(state => toggleLineBlock(state, "task")))}{button(t("notesEditor.commands.quote.label"), Quote, () => apply(state => toggleLineBlock(state, "quote")))}</div>
      <div className="markdown-format-group"><DropdownMenu><DropdownMenuTrigger asChild><button className="markdown-format-button" title={t("notesEditor.editor.insertBlockTitle")} aria-label={t("notesEditor.editor.insertBlock")}><Plus size={16} /></button></DropdownMenuTrigger><DropdownMenuContent align="start" onCloseAutoFocus={event => { event.preventDefault(); view.current?.focus() }}>
        <DropdownMenuItem onSelect={() => apply(insertMarkdownTable)}><Table size={15} />{t("notesEditor.commands.table.label")}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => apply(insertFencedCode)}><FileCode size={15} />{t("notesEditor.commands.code.label")}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => apply(state => { const s = state.selection.main; return commandTransaction(editorCommands.find(c => c.id === "image")!, s.from, s.to) })}><Image size={15} />{t("notesEditor.commands.image.label")}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => apply(insertHorizontalRule)}><Minus size={15} />{t("notesEditor.commands.divider.label")}</DropdownMenuItem>
        <DropdownMenuSeparator /><DropdownMenuItem onSelect={() => { if (view.current) openSearchPanel(view.current) }}><SpacesIcon.findReplace size={15} />{t("notesEditor.editor.findReplace")}</DropdownMenuItem>
      </DropdownMenuContent></DropdownMenu></div>
      <span className="markdown-format-divider" />
      <div className="markdown-format-group">{button(t("notesEditor.editor.undo"), Undo2, () => { if (view.current) { undo(view.current); view.current.focus() } }, undefined, !tools.undo)}{button(t("notesEditor.editor.redo"), Redo2, () => { if (view.current) { redo(view.current); view.current.focus() } }, undefined, !tools.redo)}{button(t("notesEditor.editor.findReplaceShortcut"), SpacesIcon.findReplace, () => { if (view.current) openSearchPanel(view.current) })}</div>
    </div>}
    <div ref={parent} hidden={props.mode === "read"} />
    {props.mode === "read" && <div className="markdown-read-view" tabIndex={0} aria-label={t("notesEditor.editor.readView")}><MarkdownPreview source={props.value} onOpenLink={props.onOpenLink} /></div>}
    {props.mode !== "read" && selection && bubble && (props.onAskSelection || props.onCommentSelection) && createPortal(<div role="toolbar" aria-label={t("notesEditor.editor.selectionActions")} className="markdown-selection-menu" style={{ left: bubble.x, top: bubble.y }} onMouseDown={event => event.preventDefault()}>
      {props.onAskSelection && <IconAction bare label={t("notesEditor.editor.askAi")} side="top" onClick={() => actOnSelection("ask")}><SpacesIcon.assistant size={14} /></IconAction>}
      {props.onCommentSelection && <IconAction bare label={t("notesEditor.editor.comment")} side="top" onClick={() => actOnSelection("comment")}><SpacesIcon.comments size={14} /></IconAction>}
    </div>, document.body)}
  </div>
}
