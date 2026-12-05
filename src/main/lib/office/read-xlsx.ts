/** xlsx -> per-sheet window of values and formulas (Markdown tables or JSON). */
import ExcelJS from "exceljs"
import { OFFICE_LIMITS, OfficeError } from "./limits"
import { numberToCol, parseRange, refOf } from "./cells"
import { openSafeZip } from "./safe-zip"

export interface SheetRead {
  name: string
  hidden: boolean
  used: string
  totalRows: number
  totalCols: number
  from: string
  shownRows: number
  shownCols: number
  rows: Array<Array<string | number | boolean | null>>
  formulas: Array<{ ref: string; formula: string; value: string | number | boolean | null }>
  merges: string[]
  truncated: boolean
}
export interface XlsxRead { sheets: SheetRead[]; sheetNames: string[] }

const pad2 = (n: number) => String(n).padStart(2, "0")
function dateText(d: Date): string {
  const date = `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`
  return d.getUTCHours() || d.getUTCMinutes() || d.getUTCSeconds() ? `${date} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}` : date
}

/** Plain value of a cell value in exceljs' union. */
export function plainValue(value: ExcelJS.CellValue): string | number | boolean | null {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return dateText(value)
  if (typeof value !== "object") return value as string | number | boolean
  const v = value as unknown as Record<string, unknown>
  if ("richText" in v) return (v.richText as Array<{ text: string }>).map((r) => r.text).join("")
  if ("error" in v) return String(v.error)
  if ("formula" in v || "sharedFormula" in v) return plainValue(v.result as ExcelJS.CellValue)
  if ("text" in v) return String(v.text)
  return JSON.stringify(v).slice(0, 200)
}

export async function loadWorkbook(buffer: Uint8Array): Promise<ExcelJS.Workbook> {
  const pkg = await openSafeZip(buffer)
  if (!pkg.names.includes("xl/workbook.xml")) throw new OfficeError("Not an Excel workbook (xl/workbook.xml is missing)", "corrupt")
  const wb = new ExcelJS.Workbook()
  try { await wb.xlsx.load(buffer as unknown as ExcelJS.Buffer) } catch (error) { throw new OfficeError(`Cannot read the workbook: ${error instanceof Error ? error.message : String(error)}`, "corrupt") }
  return wb
}

export function readSheet(ws: ExcelJS.Worksheet, options: { range?: string; maxRows?: number; maxCols?: number } = {}): SheetRead {
  const totalRows = ws.rowCount, totalCols = ws.columnCount
  const win = options.range ? parseRange(options.range) : { top: 1, left: 1, bottom: Math.max(1, totalRows), right: Math.max(1, totalCols) }
  const maxRows = options.maxRows ?? OFFICE_LIMITS.defaultRows, maxCols = options.maxCols ?? OFFICE_LIMITS.defaultCols
  let bottom = Math.min(win.bottom, win.top + maxRows - 1)
  const right = Math.min(win.right, win.left + maxCols - 1)
  let truncated = bottom < win.bottom || right < win.right
  const width = right - win.left + 1
  const maxByCells = Math.max(1, Math.floor(OFFICE_LIMITS.readCellsPerSheet / width))
  if (bottom - win.top + 1 > maxByCells) { bottom = win.top + maxByCells - 1; truncated = true }
  const rows: SheetRead["rows"] = []
  const formulas: SheetRead["formulas"] = []
  for (let r = win.top; r <= bottom; r++) {
    const row: SheetRead["rows"][number] = []
    for (let c = win.left; c <= right; c++) {
      const cell = ws.getCell(r, c)
      const raw = cell.value as unknown as Record<string, unknown> | null
      const formula = raw && typeof raw === "object" && !(raw instanceof Date) ? ((raw.formula ?? raw.sharedFormula) as string | undefined) : undefined
      const value = plainValue(cell.value)
      if (formula || (raw && typeof raw === "object" && "sharedFormula" in raw)) {
        const text = cell.formula ? String(cell.formula) : String(formula ?? "")
        formulas.push({ ref: refOf(r, c), formula: text, value })
        row.push(value ?? `=${text}`)
      } else row.push(value)
    }
    rows.push(row)
  }
  const merges = ((ws.model as unknown as { merges?: string[] }).merges ?? []).slice()
  const hasData = totalRows > 0
  return {
    name: ws.name, hidden: ws.state !== "visible", used: hasData ? `A1:${numberToCol(Math.max(1, totalCols))}${totalRows}` : "empty",
    totalRows, totalCols, from: refOf(win.top, win.left), shownRows: rows.length, shownCols: width, rows, formulas, merges: merges.slice(0, 50), truncated,
  }
}

export async function readXlsx(buffer: Uint8Array, options: { sheet?: string; range?: string; maxRows?: number; maxCols?: number } = {}): Promise<XlsxRead> {
  const wb = await loadWorkbook(buffer)
  const sheetNames = wb.worksheets.map((ws) => ws.name)
  let selected = wb.worksheets
  if (options.sheet) {
    const found = wb.worksheets.find((ws) => ws.name === options.sheet) ?? wb.worksheets.find((ws) => ws.name.toLowerCase() === options.sheet!.toLowerCase())
    if (!found) throw new OfficeError(`No sheet "${options.sheet}". Sheets: ${sheetNames.join(", ")}`, "not_found")
    selected = [found]
  }
  return { sheetNames, sheets: selected.map((ws) => readSheet(ws, options)) }
}

const cellMd = (v: string | number | boolean | null) => (v === null ? "" : String(v)).replace(/\|/g, "\\|").replace(/\r?\n/g, " ")

export function xlsxToMarkdown(read: XlsxRead): string {
  return read.sheets.map((s) => {
    const head = `## Sheet "${s.name}"${s.hidden ? " (hidden)" : ""} — used range ${s.used}${s.truncated ? `; shown ${s.shownRows} of ${s.totalRows} rows, ${s.shownCols} of ${s.totalCols} columns from ${s.from}` : ""}`
    if (!s.rows.length || !s.totalRows) return `${head}\n\n(empty)`
    const width = Math.max(1, s.shownCols)
    const line = (r: Array<string | number | boolean | null>) => `| ${Array.from({ length: width }, (_, i) => cellMd(r[i] ?? null)).join(" | ")} |`
    const lines = [line(s.rows[0]!), `| ${Array.from({ length: width }, () => "---").join(" | ")} |`, ...s.rows.slice(1).map(line)]
    const f = s.formulas.length ? `\n\nFormulas${s.formulas.length > 100 ? " (first 100)" : ""}: ${s.formulas.slice(0, 100).map((x) => `${x.ref} =${x.formula}${x.value === null ? " (no cached value)" : ` → ${x.value}`}`).join("; ")}` : ""
    const m = s.merges.length ? `\n\nMerged: ${s.merges.join(", ")}` : ""
    return `${head}\n\n${lines.join("\n")}${f}${m}`
  }).join("\n\n")
}
