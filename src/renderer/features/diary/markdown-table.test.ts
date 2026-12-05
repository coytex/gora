import { expect, it } from "vitest"
import { parseMarkdownTable, editMarkdownTableCell, addMarkdownTableRow, addMarkdownTableColumn } from "./markdown-table"
const source="| Name | Value |\n| :--- | ---: |\n| 😀 | a\\|b |\n| next | `x|y` |"
const apply=(text:string,edit:{from:number;to:number;insert:string}|null)=>edit?text.slice(0,edit.from)+edit.insert+text.slice(edit.to):text
it("parses escaped pipes, inline code, emoji and alignments",()=>{
 const table=parseMarkdownTable(source)!
 expect(table.header).toEqual(["Name","Value"])
 expect(table.rows).toEqual([["😀","a|b"],["next","`x|y`"]])
 expect(table.alignments).toEqual(["left","right"])
})
it("edits exactly one cell and preserves every other byte",()=>{
 const edit=editMarkdownTableCell(source,1,0,"🎵 song")!
 expect(source.slice(edit.from,edit.to)).toBe("😀")
 const result=apply(source,edit)
 expect(result).toBe(source.replace("😀","🎵 song"))
 expect(parseMarkdownTable(apply(source,editMarkdownTableCell(source,1,1,"x|z")))!.rows[0][1]).toBe("x|z")
})
it("adds rows without changing header, alignment or existing escaped cells",()=>{
 const result=apply(source,addMarkdownTableRow(source))
 expect(result.startsWith(source)).toBe(true)
 expect(parseMarkdownTable(result)!.rows.at(-1)).toEqual(["",""])
 expect(parseMarkdownTable(result)!.alignments).toEqual(["left","right"])
})
it("adds a column preserving raw values and existing alignment",()=>{
 const result=apply(source,addMarkdownTableColumn(source)),table=parseMarkdownTable(result)!
 expect(table.header).toEqual(["Name","Value","Колонка 3"])
 expect(table.alignments).toEqual(["left","right",null])
 expect(table.rows[0]).toEqual(["😀","a|b",""])
 expect(result).toContain("a\\|b");expect(result).toContain("`x|y`")
})
it("supports tables without outer pipes and rejects non-tables or invalid indices",()=>{
 expect(parseMarkdownTable("A | B\n--- | :---:\none | two")!.alignments).toEqual([null,"center"])
 expect(parseMarkdownTable("hello\nworld")).toBeNull()
 expect(editMarkdownTableCell(source,99,0,"no")).toBeNull()
})
it("edits newly added blank cells without consuming separators",()=>{
 const text=apply(source,addMarkdownTableRow(source)),table=parseMarkdownTable(text)!
 const edit=editMarkdownTableCell(text,table.rows.length,1,"new")!
 expect(edit.from).toBeLessThanOrEqual(edit.to)
 expect(parseMarkdownTable(apply(text,edit))!.rows.at(-1)).toEqual(["","new"])
})
it("keeps unmatched backticks literal and fills short GFM rows without losing source",()=>{
 const text="| A | B |\n| - | - |\n| `unfinished | other |\n| short |"
 const table=parseMarkdownTable(text)!
 expect(table.rows[0]).toEqual(["`unfinished","other"])
 expect(table.rows[1]).toEqual(["short",""])
 expect(parseMarkdownTable(apply(text,editMarkdownTableCell(text,2,1,"filled")))!.rows[1]).toEqual(["short","filled"])
})
it("does not mistake an escaped trailing pipe for a table border when adding columns",()=>{
 const text="A | B\n--- | ---\na | tail\\|"
 const parsed=parseMarkdownTable(apply(text,addMarkdownTableColumn(text)))!
 expect(parsed.rows[0]).toEqual(["a","tail|",""])
})
it("preserves trailing typed spaces in the cell edit source before another word",()=>{
 const edit=editMarkdownTableCell(source,1,0,"hello ")!
 expect(edit.insert).toBe("hello ")
 const updated=apply(source,edit)
 const continued=apply(updated,editMarkdownTableCell(updated,1,0,"hello world"))
 expect(parseMarkdownTable(continued)!.rows[0][0]).toBe("hello world")
})
