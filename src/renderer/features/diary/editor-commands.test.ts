import { describe, expect, it } from "vitest"
import { EditorState } from "@codemirror/state"
import { markdown } from "@codemirror/lang-markdown"
import { syntaxTree } from "@codemirror/language"
import { history, undo } from "@codemirror/commands"
import { editorCommands, commandTransaction, slashQuery, selectedMarkdown } from "./editor-commands"
const state = (doc: string, pos = doc.length) => EditorState.create({ doc, selection: { anchor: pos }, extensions: [markdown(), history()] })

describe("Markdown slash commands", () => {
  it("recognizes an indented slash query without eating indentation", () => {
    expect(slashQuery(state("Previous\n  /таб"), 15)).toEqual({ from: 11, to: 15, query: "таб" })
  })
  it("never offers insertions inside code, links or ordinary prose", () => {
    for (const doc of ["Text /table", "```md\n/table\n```", "`/table`", "[label](/table)", "    /table"]) {
      const pos = doc.indexOf("/table") + 6
      expect(slashQuery(state(doc, pos), pos), doc).toBeNull()
    }
  })
  it("replaces only the slash query and preserves surrounding Markdown in one undo", () => {
    let current = state("Before\n/table\nAfter", 13)
    const command = editorCommands.find(item => item.id === "table")!
    const change = commandTransaction(command, 7, 13)
    current = current.update(change).state
    expect(current.doc.toString()).toBe(`Before\n${command.markdown}\nAfter`)
    expect(selectedMarkdown(current)?.text).toBe("Колонка 1")
    expect(undo({ state: current, dispatch: transaction => { current = transaction.state } })).toBe(true)
    expect(current.doc.toString()).toBe("Before\n/table\nAfter")
  })
  it("keeps typing after insertion separate from inserting the construct", () => {
    let current = state("/heading")
    current = current.update(commandTransaction(editorCommands[0], 0, 8)).state
    const inserted = current.doc.toString()
    const { from, to } = current.selection.main
    current = current.update({ changes: { from, to, insert: "My title" }, userEvent: "input.type" }).state
    undo({ state: current, dispatch: transaction => { current = transaction.state } })
    expect(current.doc.toString()).toBe(inserted)
  })
  it("inserts a divider after prose without converting the prose into a heading", () => {
    const command = editorCommands.find(item => item.id === "divider")!
    const result = state("Paragraph\n/divider").update(commandTransaction(command, 10, 18)).state
    const nodes: string[] = []
    syntaxTree(result).iterate({ enter: node => { nodes.push(node.name) } })
    expect(nodes).toContain("HorizontalRule")
    expect(nodes).not.toContain("SetextHeading2")
  })
  it("offers all eight requested constructs with a valid editable selection", () => {
    expect(editorCommands.map(command => command.id)).toEqual(["heading", "checklist", "table", "code", "quote", "divider", "link", "image"])
    for (const command of editorCommands) {
      const result = state("/").update(commandTransaction(command, 0, 1)).state
      expect(result.doc.toString()).toBe(command.markdown)
      expect(result.selection.main.to).toBeLessThanOrEqual(result.doc.length)
    }
  })
  it("returns the exact selected source including whitespace, but no empty actions", () => {
    const doc = EditorState.create({ doc: "A\n **selected** \nB", selection: { anchor: 2, head: 16 } })
    expect(selectedMarkdown(doc)).toEqual({ from: 2, to: 16, text: " **selected** " })
    expect(selectedMarkdown(state("text"))).toBeNull()
  })
})
