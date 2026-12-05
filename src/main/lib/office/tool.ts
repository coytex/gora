/**
 * Agent tool `office_file`: read, write and edit Word, Excel and PowerPoint files inside the chat's project or
 * working folder. One definition for the Claude MCP server, the ACP and openai-compatible tool maps and the Hub.
 * Never throws: refusals come back as `{ ok:false, error }` with the reason.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { basename, dirname, extname, join } from "node:path"
import { z } from "zod"
import { getChatFiles } from "../chat-files"
import type { ChatFiles } from "../chat-files/service"
import { docxOpShape, editDocx, type DocxOp } from "./edit-docx"
import { editPptx, pptxOpShape, type PptxOp } from "./edit-pptx"
import { editXlsx, xlsxOpShape, type XlsxOp } from "./edit-xlsx"
import { OFFICE_LIMITS, OfficeError, officeKindOf, type OfficeKind } from "./limits"
import { readDocx } from "./read-docx"
import { pptxToMarkdown, readPptx } from "./read-pptx"
import { loadWorkbook, readXlsx, xlsxToMarkdown } from "./read-xlsx"
import { docxBlockShape, writeDocx } from "./write-docx"
import { writeXlsx, xlsxSheetShape } from "./write-xlsx"

export const OFFICE_TOOL_NAME = "office_file"

export const officeToolShape = {
  action: z.enum(["read", "write", "edit"]).describe("read | write (new docx or xlsx) | edit (change an existing docx, xlsx or pptx)"),
  path: z.string().min(1).max(4096).describe("File path in this chat's project or working folder (or the chat scratch folder); relative paths resolve against the project"),
  format: z.enum(["markdown", "json"]).optional().describe("read: output format (default markdown)"),
  sheet: z.string().max(31).optional().describe("read xlsx: one sheet by name"),
  range: z.string().max(30).optional().describe("read xlsx: window like A1:F40 (default: first 200 rows x 50 columns)"),
  maxChars: z.number().int().min(1000).max(OFFICE_LIMITS.maxChars).optional().describe("read: output limit in characters (default 30000, max 120000)"),
  kind: z.enum(["docx", "xlsx"]).optional().describe("write: file type (default from the path extension)"),
  markdown: z.string().max(2_000_000).optional().describe("write docx: the document as Markdown (headings, lists, tables, bold/italic, links)"),
  blocks: z.array(docxBlockShape).max(5000).optional().describe("write docx: typed blocks instead of Markdown: heading{level,text|runs}, paragraph{text|runs,align}, list{ordered,items}, table{header,rows,colWidths}, image{path,width}, pagebreak. runs: [{text,bold,italic,underline,code,color,href}]"),
  page: z.enum(["A4", "Letter"]).optional(), landscape: z.boolean().optional(),
  header: z.string().max(500).optional(), footer: z.string().max(500).optional(), pageNumbers: z.boolean().optional(), title: z.string().max(200).optional(),
  sheets: z.array(xlsxSheetShape).max(OFFICE_LIMITS.writeSheets).optional().describe("write xlsx: sheets[{name, rows:[[value…]], cells:[{ref,value}], columns:[{width,numFmt}], headerRow, freeze:{rows,cols}, autofilter, merges, styles:[{range,bold,fill,color,align,numFmt,border}]}]. A value is a string, number, boolean, null, {f:\"SUM(A1:A9)\", v?: cached result} for a formula, or {date:\"2026-01-31\"}. A string starting with = is stored as text, not a formula."),
  overwrite: z.boolean().optional().describe("write, edit with outPath: replace an existing file (default: refuse)"),
  ops: z.array(z.record(z.unknown())).max(500).optional().describe("edit: operations. docx: replace_text{find,replace,all,matchCase}, append_markdown{markdown}, set_table_cell{table,row,col,text}, add_table_row{table,cells,after}. xlsx: set_cells{sheet,cells:[{ref,value}]}, add_sheet{name,rows}, rename_sheet{from,to}, delete_sheet{sheet}, set_format{sheet,range,style}. pptx: replace_text{find,replace,slide?}. Indexes are 0-based except pptx slide."),
  outPath: z.string().max(4096).optional().describe("edit: where to save (default: '<name> (edited).<ext>' next to the original)"),
  inPlace: z.boolean().optional().describe("edit: overwrite the original after saving a '<name>.bak-<time>' copy"),
}
const inputSchema = z.object(officeToolShape)
export type OfficeToolInput = z.infer<typeof inputSchema>

export const OFFICE_TOOL_DESCRIPTION = `Read, create and edit Word (.docx), Excel (.xlsx) and PowerPoint (.pptx) files in this chat's project or working folder. Macro files (.xlsm/.docm/.pptm) and legacy .doc/.xls/.ppt are refused; files over ${OFFICE_LIMITS.readBytes / 1048576} MB too. Nothing is fetched from the network.
- read {path, format?, sheet?, range?, maxChars?}: docx as Markdown (headings, lists, tables), xlsx as a table per sheet with formulas and cached values (first ${OFFICE_LIMITS.defaultRows} rows x ${OFFICE_LIMITS.defaultCols} columns unless range is given; the answer says "shown N of M"), pptx per slide: title, text, tables, speaker notes.
- write {path, markdown | blocks} creates a .docx; write {path, sheets} creates an .xlsx (formulas only as {f:"..."}; workbooks recalculate when opened; no charts in xlsx). A new .pptx is made with the presentation tool, not here. An existing file is replaced only with overwrite:true.
- edit {path, ops[]}: precise changes, saved as '<name> (edited).<ext>' (a free name: '(edited 2)' and so on; or outPath, refused if it exists unless overwrite:true; or inPlace:true with a .bak copy). Word: replace_text (per paragraph, formatting of the first run is kept), append_markdown, set_table_cell, add_table_row. Excel: set_cells, add_sheet, rename_sheet, delete_sheet, set_format; workbooks with charts, pivot tables or drawings are refused so nothing is lost. PowerPoint: replace_text on slides and notes.
To give the result to the user, call send_file with the returned path. After writing, read the file back if exactness matters.`

type Result = Record<string, unknown>
const fail = (error: string, extra: Result = {}): Result => ({ ok: false, error, ...extra })
const HINT = "Call send_file with this path to give the file to the user."

function fileBytes(files: ChatFiles, chatId: string, path: string): { buffer: Buffer; real: string } {
  const found = files.locate(chatId, path)
  if (!found.ok) throw new OfficeError(`${path}: ${found.message}`, found.error)
  if (found.size > OFFICE_LIMITS.readBytes) throw new OfficeError(`${path}: file is over ${OFFICE_LIMITS.readBytes / 1048576} MB`, "too_large")
  return { buffer: readFileSync(found.real), real: found.real }
}

function outputTarget(files: ChatFiles, chatId: string, path: string, kind: OfficeKind): string {
  const target = files.locateOutput(chatId, path)
  if (!target.ok) throw new OfficeError(`${path}: ${target.message}`, "outside")
  if (officeKindOf(target.path) !== kind) throw new OfficeError(`${path}: extension must be .${kind}`)
  return target.path
}

function cap(text: string, limit: number): { text: string; truncated: boolean } {
  return text.length <= limit ? { text, truncated: false } : { text: `${text.slice(0, limit)}\n\n[truncated: ${limit} of ${text.length} characters; narrow it with sheet/range or raise maxChars]`, truncated: true }
}

function parseOps<T>(schema: z.ZodType<T>, ops: unknown[] | undefined): T[] {
  if (!ops?.length) throw new OfficeError("edit needs ops")
  const issues: string[] = []
  const parsed = ops.map((op, i) => { const r = schema.safeParse(op); if (!r.success) issues.push(`ops[${i}]: ${r.error.issues.map((x) => `${x.path.join(".") || "op"} ${x.message}`).join("; ")}`); return r.success ? r.data : null })
  if (issues.length) throw new OfficeError(issues.slice(0, 5).join(" | "))
  return parsed as T[]
}

async function verify(kind: OfficeKind, buffer: Buffer): Promise<Result> {
  if (kind === "docx") { const d = await readDocx(buffer); return { blocks: d.blocks.length, tables: d.blocks.filter((b) => b.type === "table").length } }
  if (kind === "xlsx") { const wb = await loadWorkbook(buffer); return { sheets: wb.worksheets.map((s) => ({ name: s.name, rows: s.rowCount, cols: s.columnCount })) } }
  return {}
}

export async function runOfficeTool(rawArgs: unknown, context: { chatId: string }, files: ChatFiles = getChatFiles()): Promise<Result> {
  const parsed = inputSchema.safeParse(rawArgs ?? {})
  if (!parsed.success) return fail(parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "))
  const a = parsed.data
  try {
    if (a.action === "read") {
      const kind = officeKindOf(a.path)
      const { buffer, real } = fileBytes(files, context.chatId, a.path)
      const limit = a.maxChars ?? OFFICE_LIMITS.defaultChars
      const json = a.format === "json"
      if (kind === "docx") {
        const d = await readDocx(buffer)
        return json ? { ok: true, path: real, kind, blocks: d.blocks, header: d.header, footer: d.footer } : { ok: true, path: real, kind, ...(({ text, truncated }) => ({ markdown: text, truncated }))(cap(d.markdown, limit)) }
      }
      if (kind === "xlsx") {
        const x = await readXlsx(buffer, { sheet: a.sheet, range: a.range })
        if (json) return { ok: true, path: real, kind, sheetNames: x.sheetNames, sheets: x.sheets }
        const c = cap(xlsxToMarkdown(x), limit)
        return { ok: true, path: real, kind, sheetNames: x.sheetNames, markdown: c.text, truncated: c.truncated || x.sheets.some((s) => s.truncated) }
      }
      const p = await readPptx(buffer)
      if (json) return { ok: true, path: real, kind, ...p }
      const c = cap(pptxToMarkdown(p), limit)
      return { ok: true, path: real, kind, slides: p.slides.length, markdown: c.text, truncated: c.truncated }
    }

    if (a.action === "write") {
      const kind = a.kind ?? officeKindOf(a.path)
      if (kind !== "docx" && kind !== "xlsx") throw new OfficeError("write creates .docx or .xlsx. A .pptx is made with the presentation tool.")
      const target = outputTarget(files, context.chatId, a.path, kind)
      if (existsSync(target) && !a.overwrite) throw new OfficeError(`${target} already exists. Pass overwrite:true to replace it or choose another name.`, "exists")
      const buffer = kind === "docx"
        ? await writeDocx({ markdown: a.markdown, blocks: a.blocks, page: a.page, landscape: a.landscape, header: a.header, footer: a.footer, pageNumbers: a.pageNumbers, title: a.title }, { readImage: (p) => fileBytes(files, context.chatId, p).buffer })
        : await writeXlsx(a.sheets ?? (() => { throw new OfficeError("write xlsx needs sheets") })())
      const summary = await verify(kind, buffer)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, buffer)
      return { ok: true, path: target, kind, bytes: buffer.length, ...summary, hint: HINT }
    }

    // edit
    const kind = officeKindOf(a.path)
    const { buffer, real } = fileBytes(files, context.chatId, a.path)
    const result = kind === "docx" ? await editDocx(buffer, parseOps<DocxOp>(docxOpShape, a.ops))
      : kind === "xlsx" ? await editXlsx(buffer, parseOps<XlsxOp>(xlsxOpShape, a.ops))
      : await editPptx(buffer, parseOps<PptxOp>(pptxOpShape, a.ops))
    const verified = await verify(kind, result.buffer)
    if (a.inPlace) {
      const backup = `${real}.bak-${new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)}`
      const guard = files.locateOutput(context.chatId, backup)
      if (!guard.ok) throw new OfficeError(`${backup}: ${guard.message}`, "outside")
      copyFileSync(real, backup)
      const tmp = join(dirname(real), `.${basename(real)}.tmp-${process.pid}`)
      writeFileSync(tmp, result.buffer)
      renameSync(tmp, real)
      return { ok: true, path: real, backup, kind, bytes: result.buffer.length, applied: result.summary.applied, ...verified, hint: HINT }
    }
    const ext = extname(real)
    let wanted = a.outPath
    if (!wanted) { // the default copy never replaces an earlier edit: '(edited)', '(edited 2)', ...
      for (let n = 1; ; n++) {
        wanted = join(dirname(real), `${basename(real, ext)} (edited${n > 1 ? ` ${n}` : ""})${ext}`)
        if (!existsSync(wanted)) break
        if (n >= 1000) throw new OfficeError("Too many edited copies next to the original; pass outPath")
      }
    }
    const out = outputTarget(files, context.chatId, wanted, kind)
    if (out === real) throw new OfficeError("outPath is the original file. Use inPlace:true to overwrite it (a backup is kept).")
    if (existsSync(out) && !a.overwrite) throw new OfficeError(`${out} already exists. Pass overwrite:true to replace it or choose another outPath.`, "exists")
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, result.buffer)
    return { ok: true, path: out, original: real, kind, bytes: result.buffer.length, applied: result.summary.applied, ...verified, hint: HINT }
  } catch (error) {
    if (error instanceof OfficeError) return fail(error.message, { code: error.code })
    return fail(`Could not process the file: ${error instanceof Error ? error.message : String(error)}`)
  }
}
