/** Tables from `CREATE TABLE` statements in .sql files and in SQL strings inside source files; works for any stack. `ALTER TABLE ... ADD COLUMN` extends a table found earlier. */
import { STRUCTURE_LIMITS, tableKey, type CodeItem, type Field } from "../../../../shared/structure"
import { matchBracket, splitTop } from "./py-parse"

export interface SqlSource { rel: string; text: string; isSql: boolean }

const CREATE = /\bcreate\s+(?:(?:global\s+|local\s+)?(?:temp|temporary|unlogged)\s+)?table\s+(?:if\s+not\s+exists\s+)?((?:[`"[]?[\w$]+[`"\]]?\.)*[`"[]?[\w$]+[`"\]]?)\s*\(/gi
const ALTER = /\balter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?((?:[`"[]?[\w$]+[`"\]]?\.)*[`"[]?[\w$]+[`"\]]?)\s+(add\s[^;]*);/gi
const CONSTRAINT = /^(constraint|primary\s+key|foreign\s+key|unique|check|index|key|exclude|like|fulltext|spatial|period)\b/i
const lastName = (raw: string) => (raw.split(".").pop() ?? raw).replace(/[`"[\]]/g, "")
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ")

/** One column definition of a CREATE TABLE body, null for constraints and anything that is not a column. */
export function parseColumnDef(partRaw: string): Field | null {
  const part = partRaw.trim()
  if (!part || CONSTRAINT.test(part)) return null
  const m = /^[`"[]?([A-Za-z_][\w$]*)[`"\]]?\s+([A-Za-z_]\w*(?:\s+(?:precision|varying))?(?:\s*\([^)]*\))?(?:\s*\[\])?)/.exec(part)
  if (!m) return null
  const rest = part.slice(m[0].length)
  const pk = /\bprimary\s+key\b/i.test(rest)
  const notNull = /\bnot\s+null\b/i.test(rest)
  const field: Field = { name: m[1]!.slice(0, 120), type: m[2]!.replace(/\s+/g, " ").toLowerCase().slice(0, 80) }
  if (pk) field.primaryKey = true
  if (/\bunique\b/i.test(rest)) field.unique = true
  if (!notNull && !pk) field.nullable = true
  if (/\bdefault\b|\bauto_?increment\b|\bserial\b/i.test(part)) field.optional = true
  const ref = /\breferences\s+((?:[`"[]?[\w$]+[`"\]]?\.)*[`"[]?[\w$]+[`"\]]?)\s*(?:\(\s*[`"[]?([\w$]+))?/i.exec(rest)
  if (ref) field.ref = `${lastName(ref[1]!)}.${ref[2] ?? "id"}`.slice(0, 200)
  return field
}

/** Table level constraints folded into the columns: PRIMARY KEY (a, b), UNIQUE (a), FOREIGN KEY (a) REFERENCES t(b). */
function applyConstraint(partRaw: string, cols: Field[]) {
  const part = partRaw.trim().replace(/^constraint\s+\S+\s+/i, "")
  const names = (s: string) => s.split(",").map((x) => x.trim().replace(/[`"[\]]/g, ""))
  const byName = (n: string) => cols.find((c) => c.name === n)
  let m = /^primary\s+key\s*\(([^)]*)\)/i.exec(part)
  if (m) { for (const n of names(m[1]!)) { const c = byName(n); if (c) { c.primaryKey = true; delete c.nullable } } return }
  m = /^unique\s*(?:key\s+\S+\s*)?\(([^)]*)\)/i.exec(part)
  if (m) { const ns = names(m[1]!); if (ns.length === 1) { const c = byName(ns[0]!); if (c) c.unique = true } return }
  m = /^foreign\s+key\s*\(([^)]*)\)\s*references\s+((?:[`"[]?[\w$]+[`"\]]?\.)*[`"[]?[\w$]+[`"\]]?)\s*(?:\(\s*[`"[]?([\w$]+))?/i.exec(part)
  if (m) { const c = byName(names(m[1]!)[0]!); if (c && !c.ref) c.ref = `${lastName(m[2]!)}.${m[3] ?? "id"}`.slice(0, 200) }
}

export function extractSqlTables(sources: SqlSource[]): CodeItem[] {
  const tables = new Map<string, CodeItem>()
  const lineOfIn = (text: string, index: number) => { let n = 1; for (let i = text.indexOf("\n"); i >= 0 && i < index; i = text.indexOf("\n", i + 1)) n++; return n }
  for (const src of sources) {
    if (!src.isSql && !/create\s+(?:\w+\s+)?table/i.test(src.text)) continue
    const text = src.isSql ? stripComments(src.text) : src.text
    for (const m of text.matchAll(CREATE)) {
      const open = m.index! + m[0].length - 1
      const close = matchBracket(text, open)
      if (close < 0) continue
      const name = lastName(m[1]!)
      const key = tableKey(name)
      const columns: Field[] = []
      const constraints: string[] = []
      for (const part of splitTop(stripComments(text.slice(open + 1, close)))) {
        const col = parseColumnDef(part)
        if (col) { if (!columns.some((c) => c.name === col.name) && columns.length < STRUCTURE_LIMITS.columns) columns.push(col) }
        else constraints.push(part)
      }
      for (const c of constraints) applyConstraint(c, columns)
      const existing = tables.get(key)
      if (existing) {
        const have = new Set((existing.details?.columns ?? []).map((c) => c.name))
        for (const c of columns) if (!have.has(c.name) && (existing.details!.columns!.length < STRUCTURE_LIMITS.columns)) existing.details!.columns!.push(c)
        continue
      }
      tables.set(key, {
        key, kind: "table", name: name.slice(0, STRUCTURE_LIMITS.name), evidence: [{ file: src.rel, line: lineOfIn(text, m.index!) }],
        confidence: "exact", origin: "extractor", details: { columns },
      })
    }
  }
  for (const src of sources) {
    if (!src.isSql || !/alter\s+table/i.test(src.text)) continue
    for (const m of stripComments(src.text).matchAll(ALTER)) {
      const t = tables.get(tableKey(lastName(m[1]!)))
      if (!t) continue
      const cols = t.details!.columns!
      for (const clause of splitTop(m[2]!)) {
        const add = /^add\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?([\s\S]+)$/i.exec(clause)
        const col = add ? parseColumnDef(add[1]!) : null
        if (col && !cols.some((c) => c.name === col.name) && cols.length < STRUCTURE_LIMITS.columns) cols.push(col)
      }
    }
  }
  return [...tables.values()]
}
