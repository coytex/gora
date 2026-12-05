/** A1 reference helpers shared by the xlsx reader, writer and editor. */
import { OfficeError } from "./limits"

export function colToNumber(letters: string): number {
  let n = 0
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n
}
export function numberToCol(n: number): string {
  let out = ""
  for (let v = n; v > 0; v = Math.floor((v - 1) / 26)) out = String.fromCharCode(65 + ((v - 1) % 26)) + out
  return out
}
export function parseRef(ref: string): { row: number; col: number } {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(ref.trim())
  if (!m) throw new OfficeError(`Bad cell reference "${ref}" (expected like B7)`)
  return { col: colToNumber(m[1]!), row: Number(m[2]) }
}
export function parseRange(range: string): { top: number; left: number; bottom: number; right: number } {
  const [a, b] = range.split(":")
  const from = parseRef(a!), to = parseRef(b ?? a!)
  return { top: Math.min(from.row, to.row), left: Math.min(from.col, to.col), bottom: Math.max(from.row, to.row), right: Math.max(from.col, to.col) }
}
export const refOf = (row: number, col: number) => `${numberToCol(col)}${row}`

/** Formulas that reach outside the workbook or run a program are refused. */
const FORBIDDEN_FORMULA = [/\[[^\]]*\]/, /WEBSERVICE\s*\(/i, /\bDDE\b/i, /\|\s*['"]?\s*(cmd|powershell|bash|sh|mshta|calc)\b/i, /\b(cmd|powershell|mshta)\s*\|/i, /\bEXEC\s*\(/i, /\bCALL\s*\(/i, /\bREGISTER\s*\(/i, /\bHYPERLINK\s*\(\s*["']?\s*(file|\\\\)/i, /\bSHELL\s*\(/i, /\bRTD\s*\(/i, /\bFILTERXML\s*\(/i]
export function assertSafeFormula(formula: string): string {
  const f = formula.replace(/^=/, "")
  if (f.length > 8000) throw new OfficeError("Formula is longer than 8000 characters")
  for (const re of FORBIDDEN_FORMULA) {
    if (re.test(f)) throw new OfficeError(`Formula "${f.slice(0, 60)}" is refused (external workbook reference, WEBSERVICE, DDE or command call)`, "formula")
  }
  return f
}
