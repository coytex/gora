/** docx edits that rewrite the XML in place (nothing else in the package changes): replace text, append Markdown, table cells and rows. */
import { z } from "zod"
import { OFFICE_LIMITS, OfficeError } from "./limits"
import { replaceInParagraphs, topSpans } from "./ooxml-text"
import { openSafeZip } from "./safe-zip"
import { markdownToBlocks, type DocxBlockInput, type RunInput } from "./write-docx"
import { escapeXml } from "./xml"

export const docxOpShape = z.discriminatedUnion("op", [
  z.object({ op: z.literal("replace_text"), find: z.string().min(1).max(5000), replace: z.string().max(20000), all: z.boolean().optional(), matchCase: z.boolean().optional() }),
  z.object({ op: z.literal("append_markdown"), markdown: z.string().min(1).max(500_000) }),
  z.object({ op: z.literal("set_table_cell"), table: z.number().int().min(0), row: z.number().int().min(0), col: z.number().int().min(0), text: z.string().max(20000) }),
  z.object({ op: z.literal("add_table_row"), table: z.number().int().min(0), cells: z.array(z.string().max(20000)).max(100), after: z.number().int().min(0).optional() }),
])
export type DocxOp = z.infer<typeof docxOpShape>

const T = (text: string) => `<w:t xml:space="preserve">${escapeXml(text)}</w:t>`
function runXml(run: RunInput, extra = ""): string {
  const props = `${run.bold || extra.includes("b") ? "<w:b/>" : ""}${run.italic ? "<w:i/>" : ""}${run.underline ? '<w:u w:val="single"/>' : ""}${run.code ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>' : ""}${extra.includes("sz:") ? `<w:sz w:val="${/sz:(\d+)/.exec(extra)![1]}"/>` : ""}`
  const label = run.href ? `${run.text} (${run.href})` : run.text
  const body = label.split("\n").map((line) => T(line)).join("<w:br/>")
  return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}${body}</w:r>`
}
const runs = (b: { runs?: RunInput[]; text?: string }, extra = "") => (b.runs?.length ? b.runs : [{ text: b.text ?? "" }]).map((r) => runXml(r, extra)).join("")

function blockXml(block: DocxBlockInput): string {
  switch (block.type) {
    case "heading": {
      const size = [40, 32, 28, 26, 24, 22][block.level - 1]!
      return `<w:p><w:pPr><w:pStyle w:val="Heading${block.level}"/></w:pPr>${runs(block, `b sz:${size}`)}</w:p>`
    }
    case "paragraph": return `<w:p>${block.align ? `<w:pPr><w:jc w:val="${block.align === "justify" ? "both" : block.align}"/></w:pPr>` : ""}${runs(block)}</w:p>`
    case "list": return block.items.map((item, i) => `<w:p><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr>${runXml({ text: block.ordered ? `${i + 1}. ` : "• " })}${runXml({ text: item })}</w:p>`).join("")
    case "pagebreak": return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>'
    case "image": throw new OfficeError("append_markdown cannot add images; create a new document with an image block instead")
    case "table": {
      const width = Math.max(block.header?.length ?? 0, ...block.rows.map((r) => r.length), 1)
      const dxa = Math.floor(9000 / width)
      const border = ["top", "left", "bottom", "right", "insideH", "insideV"].map((s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`).join("")
      const cell = (text: string, head: boolean) => `<w:tc><w:tcPr><w:tcW w:w="${dxa}" w:type="dxa"/>${head ? '<w:shd w:val="clear" w:color="auto" w:fill="E8EBF5"/>' : ""}</w:tcPr><w:p>${runXml({ text, bold: head })}</w:p></w:tc>`
      const row = (cells: string[], head: boolean) => `<w:tr>${head ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}${Array.from({ length: width }, (_, i) => cell(cells[i] ?? "", head)).join("")}</w:tr>`
      return `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${border}</w:tblBorders></w:tblPr><w:tblGrid>${Array.from({ length: width }, () => `<w:gridCol w:w="${dxa}"/>`).join("")}</w:tblGrid>${block.header ? row(block.header, true) : ""}${block.rows.map((r) => row(r, false)).join("")}</w:tbl><w:p/>`
    }
  }
}

function insertAtBodyEnd(xml: string, fragment: string): string {
  const bodyEnd = xml.lastIndexOf("</w:body>")
  if (bodyEnd < 0) throw new OfficeError("document.xml has no body", "corrupt")
  const sect = xml.lastIndexOf("<w:sectPr", bodyEnd)
  const at = sect >= 0 && !/<\/w:p>/.test(xml.slice(sect, bodyEnd)) ? sect : bodyEnd
  return xml.slice(0, at) + fragment + xml.slice(at)
}

function setCellText(cellXml: string, text: string): string {
  const open = /^<w:tc(?=[ >])[^>]*>(<w:tcPr>[\s\S]*?<\/w:tcPr>|<w:tcPr\/>)?/.exec(cellXml)
  if (!open) throw new OfficeError("Malformed table cell", "corrupt")
  const firstPara = /<w:p(?=[ >])[\s\S]*?<\/w:p>/.exec(cellXml)?.[0] ?? ""
  const pPr = /<w:pPr>[\s\S]*?<\/w:pPr>/.exec(firstPara)?.[0] ?? ""
  const rPr = /<w:r(?=[ >])[^>]*>\s*(<w:rPr>[\s\S]*?<\/w:rPr>)/.exec(firstPara)?.[1] ?? ""
  const run = text ? `<w:r>${rPr}${text.split("\n").map(T).join("<w:br/>")}</w:r>` : ""
  return `${cellXml.slice(0, open[0].length)}<w:p>${pPr}${run}</w:p></w:tc>`
}

function withTable(xml: string, index: number, fn: (inner: string) => string): string {
  const tables = topSpans(xml, "w:tbl")
  const span = tables[index]
  if (!span) throw new OfficeError(`Table ${index} does not exist (the document has ${tables.length})`, "not_found")
  return xml.slice(0, span.start) + fn(xml.slice(span.start, span.end)) + xml.slice(span.end)
}

export interface EditSummary { applied: Array<{ op: string; detail: string }> }

export async function editDocx(buffer: Uint8Array, ops: DocxOp[]): Promise<{ buffer: Buffer; summary: EditSummary }> {
  const pkg = await openSafeZip(buffer)
  if (!pkg.names.includes("word/document.xml")) throw new OfficeError("Not a Word document", "corrupt")
  const parts = new Map<string, string>()
  const load = async (name: string) => { if (!parts.has(name)) parts.set(name, await pkg.readText(name)); return parts.get(name)! }
  const summary: EditSummary = { applied: [] }
  for (const op of ops) {
    if (op.op === "replace_text") {
      let total = 0
      for (const name of pkg.names.filter((n) => /^word\/(document|header\d*|footer\d*)\.xml$/.test(n))) {
        if (!op.all && op.all !== undefined && total > 0) break
        const r = replaceInParagraphs(await load(name), "w", op.find, op.replace, { all: op.all, matchCase: op.matchCase })
        if (r.count) { parts.set(name, r.xml); total += r.count }
      }
      if (!total) throw new OfficeError(`replace_text: "${op.find.slice(0, 60)}" not found (matching is per paragraph)`, "not_found")
      summary.applied.push({ op: op.op, detail: `${total} replacement${total === 1 ? "" : "s"}` })
    } else if (op.op === "append_markdown") {
      const blocks = markdownToBlocks(op.markdown)
      if (!blocks.length) throw new OfficeError("append_markdown: nothing to add")
      parts.set("word/document.xml", insertAtBodyEnd(await load("word/document.xml"), blocks.map(blockXml).join("")))
      summary.applied.push({ op: op.op, detail: `${blocks.length} block${blocks.length === 1 ? "" : "s"}` })
    } else if (op.op === "set_table_cell") {
      parts.set("word/document.xml", withTable(await load("word/document.xml"), op.table, (tbl) => {
        const rows = topSpans(tbl, "w:tr")
        const row = rows[op.row]
        if (!row) throw new OfficeError(`Row ${op.row} does not exist in table ${op.table} (${rows.length} rows)`, "not_found")
        const rowXml = tbl.slice(row.start, row.end)
        const cells = topSpans(rowXml, "w:tc")
        const cell = cells[op.col]
        if (!cell) throw new OfficeError(`Column ${op.col} does not exist in row ${op.row} (${cells.length} cells)`, "not_found")
        const newRow = rowXml.slice(0, cell.start) + setCellText(rowXml.slice(cell.start, cell.end), op.text) + rowXml.slice(cell.end)
        return tbl.slice(0, row.start) + newRow + tbl.slice(row.end)
      }))
      summary.applied.push({ op: op.op, detail: `table ${op.table} r${op.row} c${op.col}` })
    } else {
      parts.set("word/document.xml", withTable(await load("word/document.xml"), op.table, (tbl) => {
        const rows = topSpans(tbl, "w:tr")
        if (!rows.length) throw new OfficeError(`Table ${op.table} has no rows to copy`)
        const at = op.after ?? rows.length - 1
        const template = rows[Math.min(at, rows.length - 1)]!
        if (op.after !== undefined && op.after >= rows.length) throw new OfficeError(`Row ${op.after} does not exist in table ${op.table} (${rows.length} rows)`, "not_found")
        let rowXml = tbl.slice(template.start, template.end).replace(/<w:tblHeader\/>/g, "")
        const cells = topSpans(rowXml, "w:tc")
        for (let i = cells.length - 1; i >= 0; i--) rowXml = rowXml.slice(0, cells[i]!.start) + setCellText(rowXml.slice(cells[i]!.start, cells[i]!.end), op.cells[i] ?? "") + rowXml.slice(cells[i]!.end)
        return tbl.slice(0, template.end) + rowXml + tbl.slice(template.end)
      }))
      summary.applied.push({ op: op.op, detail: `table ${op.table}` })
    }
  }
  for (const [name, xml] of parts) pkg.zip.file(name, xml)
  const out = await pkg.zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" })
  if (out.length > OFFICE_LIMITS.writeBytes) throw new OfficeError(`Result is over ${OFFICE_LIMITS.writeBytes / 1048576} MB`, "too_large")
  return { buffer: out, summary }
}
