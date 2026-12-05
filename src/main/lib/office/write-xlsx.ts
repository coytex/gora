/** xlsx writer (exceljs): sheets of rows/cells, explicit formulas, column formats, freeze, filter, merges, styles. */
import ExcelJS from "exceljs"
import { z } from "zod"
import { assertSafeFormula, parseRange, parseRef, refOf } from "./cells"
import { OFFICE_LIMITS, OfficeError } from "./limits"

const scalar = z.union([z.string().max(32767), z.number(), z.boolean(), z.null()])
export const xlsxValueShape = z.union([
  scalar,
  z.object({ f: z.string().max(8000), v: z.union([z.string(), z.number(), z.boolean()]).optional() }).strict(),
  z.object({ date: z.string().max(40) }).strict(),
])
export type XlsxValue = z.infer<typeof xlsxValueShape>

export const xlsxStyleShape = z.object({
  bold: z.boolean().optional(), italic: z.boolean().optional(), color: z.string().regex(/^#?[0-9a-fA-F]{6}$/).optional(), fill: z.string().regex(/^#?[0-9a-fA-F]{6}$/).optional(),
  align: z.enum(["left", "center", "right"]).optional(), wrap: z.boolean().optional(), numFmt: z.string().max(80).optional(), border: z.boolean().optional(), size: z.number().min(6).max(72).optional(),
}).strict()
export type XlsxStyle = z.infer<typeof xlsxStyleShape>

export const xlsxSheetShape = z.object({
  name: z.string().min(1).max(31),
  rows: z.array(z.array(xlsxValueShape).max(1000)).max(100_000).optional(),
  cells: z.array(z.object({ ref: z.string().max(12), value: xlsxValueShape })).max(100_000).optional(),
  columns: z.array(z.object({ width: z.number().min(1).max(255).optional(), numFmt: z.string().max(80).optional() })).max(200).optional(),
  headerRow: z.boolean().optional().describe("Bold, shaded first row"),
  freeze: z.object({ rows: z.number().int().min(0).max(100).optional(), cols: z.number().int().min(0).max(100).optional() }).optional(),
  autofilter: z.string().max(30).optional(),
  merges: z.array(z.string().max(30)).max(500).optional(),
  styles: z.array(xlsxStyleShape.extend({ range: z.string().max(30) })).max(500).optional(),
}).strict()
export type XlsxSheetSpec = z.infer<typeof xlsxSheetShape>

const BAD_SHEET = /[\[\]:*?\/\\]/
const argb = (c: string) => `FF${c.replace(/^#/, "").toUpperCase()}`

export function applyStyle(cell: ExcelJS.Cell, style: XlsxStyle): void {
  if (style.bold !== undefined || style.italic !== undefined || style.color || style.size) {
    cell.font = { ...(cell.font ?? {}), ...(style.bold !== undefined ? { bold: style.bold } : {}), ...(style.italic !== undefined ? { italic: style.italic } : {}), ...(style.color ? { color: { argb: argb(style.color) } } : {}), ...(style.size ? { size: style.size } : {}) }
  }
  if (style.fill) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: argb(style.fill) } }
  if (style.align || style.wrap !== undefined) cell.alignment = { ...(cell.alignment ?? {}), ...(style.align ? { horizontal: style.align } : {}), ...(style.wrap !== undefined ? { wrapText: style.wrap, vertical: "top" } : {}) }
  if (style.numFmt) cell.numFmt = style.numFmt
  if (style.border) { const side = { style: "thin" as const, color: { argb: "FFBFBFBF" } }; cell.border = { top: side, left: side, bottom: side, right: side } }
}

export function toCellValue(value: XlsxValue): ExcelJS.CellValue {
  if (value === null) return null
  if (typeof value === "object") {
    if ("f" in value) { const f = assertSafeFormula(value.f); return { formula: f, result: value.v } as ExcelJS.CellFormulaValue }
    const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value.date) ? `${value.date}T00:00:00Z` : value.date)
    if (Number.isNaN(d.getTime())) throw new OfficeError(`Bad date "${value.date}" (use YYYY-MM-DD)`)
    return d
  }
  return value // strings stay text even when they start with "="
}

export function fillSheet(ws: ExcelJS.Worksheet, spec: XlsxSheetSpec, counter: { cells: number }): void {
  const set = (row: number, col: number, value: XlsxValue) => {
    if (value === null) return
    if (++counter.cells > OFFICE_LIMITS.writeCells) throw new OfficeError(`Too many cells (limit ${OFFICE_LIMITS.writeCells})`)
    const cell = ws.getCell(row, col)
    cell.value = toCellValue(value)
    if (typeof value === "object" && "date" in value) cell.numFmt = "yyyy-mm-dd"
  }
  spec.rows?.forEach((r, ri) => r.forEach((v, ci) => set(ri + 1, ci + 1, v)))
  for (const c of spec.cells ?? []) { const p = parseRef(c.ref); set(p.row, p.col, c.value) }
  spec.columns?.forEach((c, i) => {
    const col = ws.getColumn(i + 1)
    if (c.width) col.width = c.width
    if (c.numFmt) ws.eachRow({ includeEmpty: false }, (row, n) => { if (!(spec.headerRow && n === 1)) { const cell = row.getCell(i + 1); if (typeof cell.value === "number" || (cell.value && typeof cell.value === "object" && !(cell.value instanceof Date))) cell.numFmt = c.numFmt! } })
  })
  if (spec.headerRow) ws.getRow(1).eachCell({ includeEmpty: false }, (cell) => applyStyle(cell, { bold: true, fill: "E8EBF5", border: true }))
  if (spec.freeze && (spec.freeze.rows || spec.freeze.cols)) ws.views = [{ state: "frozen", ySplit: spec.freeze.rows ?? 0, xSplit: spec.freeze.cols ?? 0 }]
  if (spec.autofilter) { parseRange(spec.autofilter); ws.autoFilter = spec.autofilter }
  for (const m of spec.merges ?? []) { parseRange(m); ws.mergeCells(m) }
  for (const s of spec.styles ?? []) {
    const { range, ...style } = s
    const r = parseRange(range)
    if ((r.bottom - r.top + 1) * (r.right - r.left + 1) > 50_000) throw new OfficeError(`Style range ${range} is too large`)
    for (let row = r.top; row <= r.bottom; row++) for (let col = r.left; col <= r.right; col++) applyStyle(ws.getCell(refOf(row, col)), style)
  }
}

export async function writeXlsx(sheets: XlsxSheetSpec[]): Promise<Buffer> {
  if (!sheets.length) throw new OfficeError("Provide at least one sheet")
  if (sheets.length > OFFICE_LIMITS.writeSheets) throw new OfficeError(`Too many sheets (limit ${OFFICE_LIMITS.writeSheets})`)
  const wb = new ExcelJS.Workbook()
  wb.creator = "Gora"
  wb.created = new Date()
  wb.calcProperties.fullCalcOnLoad = true
  const names = new Set<string>()
  const counter = { cells: 0 }
  for (const spec of sheets) {
    if (BAD_SHEET.test(spec.name) || spec.name.startsWith("'") || spec.name.endsWith("'")) throw new OfficeError(`Bad sheet name "${spec.name}" (no []:*?/\\ and no edge apostrophes)`)
    if (names.has(spec.name.toLowerCase())) throw new OfficeError(`Duplicate sheet name "${spec.name}"`)
    names.add(spec.name.toLowerCase())
    fillSheet(wb.addWorksheet(spec.name), spec, counter)
  }
  const buffer = Buffer.from(await wb.xlsx.writeBuffer())
  if (buffer.length > OFFICE_LIMITS.writeBytes) throw new OfficeError(`Result is over ${OFFICE_LIMITS.writeBytes / 1048576} MB`, "too_large")
  return buffer
}
