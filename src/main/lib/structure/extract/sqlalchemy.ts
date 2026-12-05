/** SQLAlchemy tables: declarative classes with `__tablename__` (Column / mapped_column) and `Table("name", metadata, Column(...))`. */
import { STRUCTURE_LIMITS, tableKey, type CodeItem, type Field } from "../../../../shared/structure"
import { matchBracket, resolveStr, splitArgs, splitTop, type PyFile } from "./py-parse"

export interface SaTable { item: CodeItem; className?: string }

const TYPE_ALIASES: Record<string, string> = { int: "integer", str: "string", bool: "boolean", float: "float", bytes: "binary", dict: "json", list: "array" }
const typeName = (expr: string) => {
  const base = expr.replace(/\(.*$/s, "").split(".").pop()!.trim()
  return (TYPE_ALIASES[base] ?? base).toLowerCase().slice(0, 80)
}

/** A `Column(...)` / `mapped_column(...)` argument list (and the optional `Mapped[...]` annotation) as a field. */
function columnField(attr: string, args: string, annotation: string | undefined, file: PyFile): Field | null {
  const a = splitArgs(args)
  let name = attr
  let type: string | null = null
  let fk: string | null = null
  for (const p of a.pos) {
    const lit = resolveStr(p, file.consts)
    if (lit !== null) { if (type === null && name === attr) name = lit; continue }
    const fkm = /ForeignKey\(\s*(?:"([^"]+)"|'([^']+)')/.exec(p)
    if (/^(?:\w+\.)*ForeignKey\(/.test(p)) { fk = fkm?.[1] ?? fkm?.[2] ?? null; continue }
    if (type === null) type = typeName(p)
  }
  let optionalAnn = false
  if (type === null && annotation) {
    const inner = /^Mapped\[\s*([\s\S]+)\]$/.exec(annotation.trim())?.[1] ?? annotation
    const opt = /^Optional\[\s*([\s\S]+)\]$/.exec(inner.trim())
    optionalAnn = !!opt || /\|\s*None\b/.test(inner)
    type = typeName((opt?.[1] ?? inner).replace(/\s*\|\s*None\b/, ""))
  }
  const field: Field = { name: name.slice(0, 120), type: type ?? "unknown" }
  if (/^True$/.test(a.kw.get("primary_key") ?? "")) field.primaryKey = true
  if (/^True$/.test(a.kw.get("unique") ?? "")) field.unique = true
  const nullable = a.kw.get("nullable")
  if (!field.primaryKey && (nullable === "True" || (nullable === undefined && (annotation ? optionalAnn : true)))) field.nullable = true
  if (a.kw.has("default") || a.kw.has("server_default")) field.optional = true
  if (fk) field.ref = fk.slice(0, 200)
  return field
}

const COLUMN_CALL = /^(?:\w+\.)*(?:Column|mapped_column)\s*\(/

export function extractSqlalchemy(files: PyFile[]): SaTable[] {
  const out: SaTable[] = []
  for (const file of files) {
    if (!/__tablename__|\bTable\s*\(/.test(file.text)) continue
    const lineStart = (i: number) => { let o = 0; for (let k = 0; k < i; k++) o += file.lines[k]!.length + 1; return o }
    for (const c of file.classes()) {
      const body = file.lines.slice(c.bodyFrom, c.bodyTo + 1)
      const tn = body.map((l) => /^\s+__tablename__\s*=\s*(.+?)\s*(?:#.*)?$/.exec(l)?.[1]).find(Boolean)
      const name = tn ? resolveStr(tn, file.consts) : null
      if (!name) continue
      const columns: Field[] = []
      const base = lineStart(c.bodyFrom)
      let off = base
      for (let i = 0; i < body.length; i++) {
        const l = body[i]!
        const m = /^\s{1,8}([A-Za-z_]\w*)\s*(?::\s*([^=]+?))?\s*=\s*((?:\w+\.)*(?:Column|mapped_column))\s*\(/.exec(l)
        if (m) {
          const open = off + l.indexOf("(", m[0].length - 1)
          const close = matchBracket(file.text, open)
          if (close > 0) {
            const f = columnField(m[1]!, file.text.slice(open + 1, close), m[2], file)
            if (f && columns.length < STRUCTURE_LIMITS.columns) columns.push(f)
          }
        }
        off += l.length + 1
      }
      out.push({
        className: c.name,
        item: {
          key: tableKey(name), kind: "table", name: name.slice(0, STRUCTURE_LIMITS.name),
          evidence: [{ file: file.rel, line: c.line, symbol: c.name }], confidence: "exact", origin: "extractor", details: { columns },
        },
      })
    }
    for (const m of file.text.matchAll(/^[ \t]*([A-Za-z_]\w*)\s*=\s*(?:\w+\.)*Table\s*\(/gm)) {
      const open = m.index! + m[0].length - 1
      const close = matchBracket(file.text, open)
      if (close < 0) continue
      const parts = splitTop(file.text.slice(open + 1, close))
      const name = resolveStr(parts[0], file.consts)
      if (!name) continue
      const columns: Field[] = []
      for (const p of parts.slice(1)) {
        if (!COLUMN_CALL.test(p)) continue
        const inner = p.slice(p.indexOf("(") + 1, p.lastIndexOf(")"))
        const f = columnField("", inner, undefined, file)
        if (f && f.name && columns.length < STRUCTURE_LIMITS.columns) columns.push(f)
      }
      let line = 1
      for (let i = file.text.indexOf("\n"); i >= 0 && i < m.index!; i = file.text.indexOf("\n", i + 1)) line++
      out.push({
        item: {
          key: tableKey(name), kind: "table", name: name.slice(0, STRUCTURE_LIMITS.name),
          evidence: [{ file: file.rel, line, symbol: m[1]! }], confidence: "exact", origin: "extractor", details: { columns },
        },
      })
    }
  }
  return out
}
