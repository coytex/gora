import { EditorSelection, EditorState } from "@codemirror/state"
import { expect, it } from "vitest"
import { toggleInline, setHeading, toggleLineBlock, insertMarkdownLink, insertFencedCode, insertMarkdownTable, insertHorizontalRule } from "./markdown-formatting"
const state=(doc:string,anchor=0,head=anchor)=>EditorState.create({doc,selection:EditorSelection.single(anchor,head)})
it("wraps reverse selections and removes surrounding inline markers without duplication",()=>{
 let s=state("hello",5,0);s=s.update(toggleInline(s,"**")).state
 expect(s.doc.toString()).toBe("**hello**");expect(s.selection.main.anchor).toBe(7);expect(s.selection.main.head).toBe(2)
 s=s.update(toggleInline(s,"**")).state;expect(s.doc.toString()).toBe("hello");expect(s.selection.main.anchor).toBe(5);expect(s.selection.main.head).toBe(0)
})
it("removes selected inline delimiters and selects a placeholder for an empty selection",()=>{
 let s=state("~~old~~",0,7);s=s.update(toggleInline(s,"~~")).state;expect(s.doc.toString()).toBe("old")
 s=state("",0);s=s.update(toggleInline(s,"`")).state;expect(s.doc.toString()).toBe("`код`");expect(s.sliceDoc(s.selection.main.from,s.selection.main.to)).toBe("код")
})
it("sets headings at line starts for every selected line and retains indentation",()=>{
 let s=state("  ## one\ntwo\nthree",4,12);s=s.update(setHeading(s,3)).state
 expect(s.doc.toString()).toBe("  ### one\n### two\nthree")
 s=s.update(setHeading(s,0)).state;expect(s.doc.toString()).toBe("  one\ntwo\nthree")
})
it("toggles block prefixes from a caret midline and converts competing list kinds",()=>{
 let s=state("  item",4);s=s.update(toggleLineBlock(s,"task")).state;expect(s.doc.toString()).toBe("  - [ ] item")
 s=s.update(toggleLineBlock(s,"task")).state;expect(s.doc.toString()).toBe("  item")
 s=state("- a\n- b",0,7);s=s.update(toggleLineBlock(s,"ordered")).state;expect(s.doc.toString()).toBe("1. a\n2. b")
 s=s.update(toggleLineBlock(s,"ordered")).state;expect(s.doc.toString()).toBe("a\nb")
})
it("does not modify a line when selection ends exactly at its start",()=>{
 const s=state("a\nb",0,2).update(toggleLineBlock(state("a\nb",0,2),"quote")).state
 expect(s.doc.toString()).toBe("> a\nb")
})
it("inserts a link with the URL selected when a label is selected",()=>{
 const s=state("label",0,5).update(insertMarkdownLink(state("label",0,5))).state
 expect(s.doc.toString()).toBe("[label](https://example.com)")
 expect(s.sliceDoc(s.selection.main.from,s.selection.main.to)).toBe("https://example.com")
})
it("fences multiple selected lines as a standalone block and selects its content",()=>{
 const initial=state("before x\ny after",7,10),s=initial.update(insertFencedCode(initial)).state
 expect(s.doc.toString()).toBe("before \n```\nx\ny\n```\n after")
 expect(s.sliceDoc(s.selection.main.from,s.selection.main.to)).toBe("x\ny")
})
it("inserts standalone tables and horizontal rules without joining surrounding text",()=>{
 const initial=state("ab",1),table=initial.update(insertMarkdownTable(initial)).state
 expect(table.doc.toString()).toMatch(/^a\n\| Колонка 1/)
 expect(table.doc.toString()).toMatch(/\nb$/)
 const rule=initial.update(insertHorizontalRule(initial)).state;expect(rule.doc.toString()).toBe("a\n\n---\n\nb")
})
it("does not remove bold delimiters when toggling italic and keeps bold while removing italic",()=>{
 let s=state("**word**",2,6);s=s.update(toggleInline(s,"*")).state
 expect(s.doc.toString()).toBe("***word***")
 s=s.update(toggleInline(s,"*")).state;expect(s.doc.toString()).toBe("**word**")
})
it("retains reversed block selections and handles multiple selected ranges",()=>{
 const initial=EditorState.create({doc:"a\nb\nc",selection:EditorSelection.create([EditorSelection.range(1,0),EditorSelection.range(5,4)],1),extensions:EditorState.allowMultipleSelections.of(true)})
 const s=initial.update(toggleLineBlock(initial,"quote")).state
 expect(s.doc.toString()).toBe("> a\nb\n> c")
 expect(s.selection.main.anchor).toBeGreaterThan(s.selection.main.head)
})
it("gives each formatting action its own undo step",async()=>{
 const {history,undoDepth}=await import("@codemirror/commands")
 let s=EditorState.create({doc:"word",selection:EditorSelection.single(0,4),extensions:history()})
 s=s.update(toggleInline(s,"**")).state;s=s.update(toggleInline(s,"~~")).state
 expect(undoDepth(s)).toBe(2)
})
it("reuses an existing link instead of nesting one and toggles code fences around their selected body",()=>{
 let s=state("[label](https://example.com)",1,6);s=s.update(insertMarkdownLink(s)).state
 expect(s.doc.toString()).toBe("[label](https://example.com)")
 expect(s.sliceDoc(s.selection.main.from,s.selection.main.to)).toBe("https://example.com")
 s=state("x\ny",0,3);s=s.update(insertFencedCode(s)).state;s=s.update(insertFencedCode(s)).state
 expect(s.doc.toString()).toBe("x\ny")
})
