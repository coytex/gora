/**
 * Prisma schemas (`schema.prisma`, `prisma/schema/*.prisma`) read as text: models become tables (columns, keys, indexes, relations),
 * enums become column value lists. Nothing is run. The client usage (`prisma.user.findMany`) is linked in links.ts through `PrismaModel`.
 */
import { STRUCTURE_LIMITS, tableKey, type CodeItem, type Field, type StructureDetails } from "../../../../shared/structure"

export interface PrismaModel {
  model: string
  /** The database table name (`@@map` or the model name). */
  table: string
  key: string
  /** The name of the delegate on the client (`user`, `userProfile`). */
  delegate: string
  file: string
}

export const isPrismaFile = (rel: string) => /\.prisma$/.test(rel)

const SCALARS: Record<string, string> = {
  String: "string", Int: "number", BigInt: "number", Float: "number", Decimal: "number", Boolean: "boolean", DateTime: "timestamp", Json: "json", Bytes: "bytes",
}

interface RawField { name: string; type: string; list: boolean; optional: boolean; attrs: string; line: number }
interface RawBlock { kind: "model" | "enum"; name: string; line: number; fields: RawField[]; blockAttrs: { text: string; line: number }[]; values: string[] }

const stripComment = (line: string) => {
  // `//` outside of a string
  let inStr = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (c === '"' && line[i - 1] !== "\\") inStr = !inStr
    else if (!inStr && c === "/" && line[i + 1] === "/") return line.slice(0, i)
  }
  return line
}

function parseBlocks(text: string): RawBlock[] {
  const blocks: RawBlock[] = []
  let cur: RawBlock | null = null
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = stripComment(lines[i]!).trim()
    if (!line) continue
    if (!cur) {
      const m = /^(model|enum|view|type)\s+([A-Za-z_]\w*)\s*\{/.exec(line)
      if (m && (m[1] === "model" || m[1] === "enum")) {
        cur = { kind: m[1], name: m[2]!, line: i + 1, fields: [], blockAttrs: [], values: [] }
        if (line.includes("}")) {
          // a one-line block: `enum Role { USER ADMIN }`
          if (cur.kind === "enum") cur.values.push(...line.slice(line.indexOf("{") + 1, line.lastIndexOf("}")).split(/[\s,]+/).filter((v) => /^[A-Za-z_]\w*$/.test(v)))
          blocks.push(cur)
          cur = null
        }
      } else if (m) cur = { kind: "model", name: "", line: i + 1, fields: [], blockAttrs: [], values: [] } // view/type: skipped
      continue
    }
    if (line.startsWith("}")) {
      if (cur.name) blocks.push(cur)
      cur = null
      continue
    }
    if (cur.kind === "enum") {
      const v = /^([A-Za-z_]\w*)/.exec(line)
      if (v && !line.startsWith("@@")) cur.values.push(v[1]!)
      continue
    }
    if (line.startsWith("@@")) { cur.blockAttrs.push({ text: line, line: i + 1 }); continue }
    const f = /^([A-Za-z_]\w*)\s+([A-Za-z_]\w*(?:\([^)]*\))?)(\[\])?(\?)?\s*(.*)$/.exec(line)
    if (f) cur.fields.push({ name: f[1]!, type: f[2]!, list: !!f[3], optional: !!f[4], attrs: f[5] ?? "", line: i + 1 })
  }
  return blocks
}

const attrArg = (attrs: string, name: string): string | null => {
  const i = attrs.indexOf(`@${name}(`)
  if (i < 0) return null
  let depth = 0
  for (let j = i + name.length + 1; j < attrs.length; j++) {
    if (attrs[j] === "(") depth++
    else if (attrs[j] === ")" && --depth === 0) return attrs.slice(i + name.length + 2, j)
  }
  return null
}
const quoted = (s: string | null) => (s ? /"([^"]*)"/.exec(s)?.[1] ?? null : null)
const listOf = (s: string | null, key: string): string[] => {
  const m = s ? new RegExp(`${key}\\s*:\\s*\\[([^\\]]*)\\]`).exec(s) : null
  return m ? m[1]!.split(",").map((x) => x.trim()).filter(Boolean) : []
}

export function extractPrisma(files: { rel: string; text: string }[]): { items: CodeItem[]; models: PrismaModel[] } {
  const modelBlocks: { file: string; block: RawBlock }[] = []
  const enums = new Map<string, string[]>()
  for (const f of files) {
    for (const b of parseBlocks(f.text)) {
      if (b.kind === "enum") enums.set(b.name, b.values)
      else modelBlocks.push({ file: f.rel, block: b })
    }
  }
  const tableOf = new Map<string, string>()
  for (const { block } of modelBlocks) {
    const mapped = block.blockAttrs.map((a) => (a.text.startsWith("@@map") ? quoted(a.text) : null)).find((x) => x)
    tableOf.set(block.name, mapped ?? block.name)
  }
  const items: CodeItem[] = []
  const models: PrismaModel[] = []
  for (const { file, block } of modelBlocks) {
    const table = tableOf.get(block.name)!
    const key = tableKey(table)
    if (items.some((i) => i.key === key)) continue
    const isRelation = (f: RawField) => tableOf.has(f.type)
    const colName = new Map<string, string>()
    for (const f of block.fields) if (!isRelation(f)) colName.set(f.name, quoted(attrArg(f.attrs, "map")) ?? f.name)
    const dbCol = (n: string) => colName.get(n) ?? n
    // foreign key columns: field name -> "table.column"
    const fkRef = new Map<string, string>()
    const relations: NonNullable<StructureDetails["relations"]> = []
    for (const f of block.fields) {
      if (!isRelation(f)) continue
      const target = tableOf.get(f.type)!
      const rel = attrArg(f.attrs, "relation")
      const fields = listOf(rel, "fields")
      const refs = listOf(rel, "references")
      if (fields.length > 0) {
        fields.forEach((n, i) => fkRef.set(n, `${target}.${refs[i] ?? "id"}`))
        relations.push({ to: target, kind: "fk", via: fields.map(dbCol).join(", ").slice(0, 160) })
      } else relations.push({ to: target, kind: f.list ? "many" : "one" })
    }
    const columns: Field[] = []
    for (const f of block.fields) {
      if (isRelation(f)) continue
      const isEnum = enums.has(f.type)
      const base = f.type.replace(/\(.*$/, "")
      const field: Field = { name: dbCol(f.name).slice(0, 120), type: f.list ? "array" : isEnum ? "enum" : SCALARS[base] ?? (base === "Unsupported" ? "unknown" : base.toLowerCase()) }
      if (isEnum) field.enum = enums.get(f.type)!.slice(0, 50)
      if (/@id\b/.test(f.attrs)) field.primaryKey = true
      if (/@unique\b/.test(f.attrs)) field.unique = true
      if (f.optional) field.nullable = true
      if (/@default\(/.test(f.attrs) || /@updatedAt\b/.test(f.attrs)) field.optional = true
      const ref = fkRef.get(f.name)
      if (ref) field.ref = ref.slice(0, 200)
      columns.push(field)
    }
    const indexes: NonNullable<StructureDetails["indexes"]> = []
    for (const a of block.blockAttrs) {
      const m = /^@@(id|unique|index)\(\s*\[([^\]]*)\]/.exec(a.text)
      if (!m) continue
      const cols = m[2]!.split(",").map((x) => dbCol(x.trim().replace(/\(.*$/, ""))).filter(Boolean)
      if (m[1] === "id") { for (const c of columns) if (cols.includes(c.name)) c.primaryKey = true; continue }
      const name = quoted(/(?:name|map)\s*:\s*"[^"]*"/.exec(a.text)?.[0] ?? null) ?? undefined
      indexes.push({ ...(name ? { name: name.slice(0, 160) } : {}), columns: cols.slice(0, 20), ...(m[1] === "unique" ? { unique: true } : {}) })
    }
    const details: StructureDetails = { columns: columns.slice(0, STRUCTURE_LIMITS.columns) }
    if (indexes.length) details.indexes = indexes.slice(0, 60)
    if (relations.length) details.relations = relations.slice(0, 60)
    items.push({
      key, kind: "table", name: table.slice(0, STRUCTURE_LIMITS.name), evidence: [{ file, line: block.line, symbol: block.name }],
      confidence: "exact", origin: "extractor", details,
    })
    models.push({ model: block.name, table, key, delegate: block.name.charAt(0).toLowerCase() + block.name.slice(1), file })
  }
  return { items, models }
}
