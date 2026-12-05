/** xlsx edits via exceljs (load, modify, write). Workbooks with charts, pivots, drawings or macros are refused: exceljs would drop them. */
import { z } from "zod"
import { parseRange, parseRef, refOf } from "./cells"
import { OFFICE_LIMITS, OfficeError } from "./limits"
import { openSafeZip } from "./safe-zip"
import { loadWorkbook } from "./read-xlsx"
import { applyStyle, fillSheet, toCellValue, xlsxStyleShape, xlsxValueShape } from "./write-xlsx"
import type { EditSummary } from "./edit-docx"

export const xlsxOpShape = z.discriminatedUnion("op", [
  z.object({ op: z.literal("set_cells"), sheet: z.string().max(31), cells: z.array(z.object({ ref: z.string().max(12), value: xlsxValueShape })).min(1).max(50_000) }),
  z.object({ op: z.literal("add_sheet"), name: z.string().min(1).max(31), rows: z.array(z.array(xlsxValueShape).max(1000)).max(100_000).optional(), headerRow: z.boolean().optional() }),
  z.object({ op: z.literal("rename_sheet"), from: z.string().max(31), to: z.string().min(1).max(31) }),
  z.object({ op: z.literal("delete_sheet"), sheet: z.string().max(31) }),
  z.object({ op: z.literal("set_format"), sheet: z.string().max(31), range: z.string().max(30), style: xlsxStyleShape }),
])
export type XlsxOp = z.infer<typeof xlsxOpShape>

const UNSAFE_PARTS = /^xl\/(charts\/|pivotTables\/|pivotCache\/|drawings\/|slicers\/|embeddings\/|ctrlProps\/|vbaProject)/
const BAD_SHEET = /[\[\]:*?\/\\]/

export async function editXlsx(buffer: Uint8Array, ops: XlsxOp[]): Promise<{ buffer: Buffer; summary: EditSummary }> {
  const pkg = await openSafeZip(buffer)
  const found = [...new Set(pkg.names.filter((n) => UNSAFE_PARTS.test(n)).map((n) => n.split("/")[1]!.replace(/\.bin$/, "")))]
  if (found.length) throw new OfficeError(`This workbook contains ${found.join(", ")}. Editing it here would silently drop them, so nothing was changed. Make a copy with write, or edit it in Excel.`, "unsupported_parts")
  const wb = await loadWorkbook(buffer)
  const summary: EditSummary = { applied: [] }
  const sheet = (name: string) => {
    const ws = wb.getWorksheet(name) ?? wb.worksheets.find((s) => s.name.toLowerCase() === name.toLowerCase())
    if (!ws) throw new OfficeError(`No sheet "${name}". Sheets: ${wb.worksheets.map((s) => s.name).join(", ")}`, "not_found")
    return ws
  }
  for (const op of ops) {
    if (op.op === "set_cells") {
      const ws = sheet(op.sheet)
      for (const c of op.cells) { const p = parseRef(c.ref); const cell = ws.getCell(p.row, p.col); cell.value = toCellValue(c.value); if (typeof c.value === "object" && c.value && "date" in c.value) cell.numFmt = "yyyy-mm-dd" }
      summary.applied.push({ op: op.op, detail: `${op.cells.length} cell${op.cells.length === 1 ? "" : "s"} in ${ws.name}` })
    } else if (op.op === "add_sheet") {
      if (BAD_SHEET.test(op.name)) throw new OfficeError(`Bad sheet name "${op.name}"`)
      if (wb.worksheets.some((s) => s.name.toLowerCase() === op.name.toLowerCase())) throw new OfficeError(`Sheet "${op.name}" already exists`)
      if (wb.worksheets.length >= OFFICE_LIMITS.writeSheets) throw new OfficeError(`Too many sheets (limit ${OFFICE_LIMITS.writeSheets})`)
      fillSheet(wb.addWorksheet(op.name), { name: op.name, rows: op.rows, headerRow: op.headerRow }, { cells: 0 })
      summary.applied.push({ op: op.op, detail: op.name })
    } else if (op.op === "rename_sheet") {
      const ws = sheet(op.from)
      if (BAD_SHEET.test(op.to)) throw new OfficeError(`Bad sheet name "${op.to}"`)
      if (wb.worksheets.some((s) => s !== ws && s.name.toLowerCase() === op.to.toLowerCase())) throw new OfficeError(`Sheet "${op.to}" already exists`)
      ws.name = op.to
      summary.applied.push({ op: op.op, detail: `${op.from} -> ${op.to}` })
    } else if (op.op === "delete_sheet") {
      const ws = sheet(op.sheet)
      if (wb.worksheets.length === 1) throw new OfficeError("Cannot delete the only sheet")
      wb.removeWorksheet(ws.id)
      summary.applied.push({ op: op.op, detail: op.sheet })
    } else {
      const ws = sheet(op.sheet)
      const r = parseRange(op.range)
      if ((r.bottom - r.top + 1) * (r.right - r.left + 1) > 100_000) throw new OfficeError(`Range ${op.range} is too large`)
      for (let row = r.top; row <= r.bottom; row++) for (let col = r.left; col <= r.right; col++) applyStyle(ws.getCell(refOf(row, col)), op.style)
      summary.applied.push({ op: op.op, detail: `${ws.name}!${op.range}` })
    }
  }
  wb.calcProperties.fullCalcOnLoad = true
  const out = Buffer.from(await wb.xlsx.writeBuffer())
  if (out.length > OFFICE_LIMITS.writeBytes) throw new OfficeError(`Result is over ${OFFICE_LIMITS.writeBytes / 1048576} MB`, "too_large")
  return { buffer: out, summary }
}
