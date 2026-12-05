/** The Python side of the extractor: Flask, FastAPI, SQLAlchemy and SQL tables, plus reads/writes links from handler bodies. Runs no project code. */
import { linkKey, STRUCTURE_LIMITS, tableKey, type CodeItem, type LinkRelation } from "../../../../shared/structure"
import { extractFastapi } from "./fastapi"
import { extractFlask } from "./flask"
import { parsePy, type PyFile, type PyFunc } from "./py-parse"
import { PyRegistry, type PyHandler } from "./py-registry"
import { extractSqlalchemy, type SaTable } from "./sqlalchemy"
import { extractSqlTables, type SqlSource } from "./sql-tables"
import type { ExtractorFs } from "./types"

const MAX_FILE_CHARS = 1_000_000
const CALL_DEPTH = 2
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

export interface PythonOptions {
  root: string
  fs: ExtractorFs
  /** Absolute paths of .py and .sql files, already filtered by walkRoot. */
  pySources: string[]
  sqlFiles: string[]
  /** How many files may still be read (the shared cap minus the TypeScript files). */
  maxFiles: number
  expired(): boolean
  warn(message: string): void
  /** Root-relative path of an absolute one. */
  rel(abs: string): string
}

export interface PythonResult { items: CodeItem[]; stacks: string[]; scanned: number; truncated: boolean }

export async function extractPython(opts: PythonOptions): Promise<PythonResult> {
  const result: PythonResult = { items: [], stacks: [], scanned: 0, truncated: false }
  const all = [...opts.sqlFiles.map((abs) => ({ abs, sql: true })), ...opts.pySources.map((abs) => ({ abs, sql: false }))]
  if (all.length === 0) return result
  let list = all
  if (list.length > opts.maxFiles) {
    list = list.slice(0, Math.max(0, opts.maxFiles))
    result.truncated = true
    opts.warn(`Truncated: more than ${opts.maxFiles} Python and SQL files, only the first ${list.length} were scanned`)
  }

  const pyFiles: PyFile[] = []
  const sources: SqlSource[] = []
  for (const { abs, sql } of list) {
    if (opts.expired()) {
      result.truncated = true
      opts.warn(`Truncated: the time budget ran out after ${result.scanned} Python and SQL files`)
      break
    }
    const rel = opts.rel(abs)
    try {
      const text = await opts.fs.readFile(abs)
      if (text.length > MAX_FILE_CHARS) { opts.warn(`${rel}: skipped, file is larger than ${MAX_FILE_CHARS} characters`); continue }
      if (sql) sources.push({ rel, text, isSql: true })
      else {
        pyFiles.push(parsePy(rel, text))
        sources.push({ rel, text, isSql: false })
      }
      result.scanned++
    } catch (error) {
      opts.warn(`${rel}: cannot read (${error instanceof Error ? error.message : String(error)})`)
    }
    if (result.scanned % 50 === 0) await tick()
  }

  const registry = new PyRegistry(pyFiles)
  const flask = extractFlask(registry)
  const fastapi = extractFastapi(registry)
  const sa = extractSqlalchemy(pyFiles)
  const sql = extractSqlTables(sources)
  const tables = new Map<string, CodeItem>()
  for (const t of [...sa.map((s) => s.item), ...sql]) if (!tables.has(t.key)) tables.set(t.key, t)

  const endpoints = new Map<string, CodeItem>()
  for (const e of [...flask.items, ...fastapi.items]) if (!endpoints.has(e.key)) endpoints.set(e.key, e)
  const items: CodeItem[] = [...endpoints.values(), ...tables.values(), ...fkLinks(tables)]
  items.push(...handlerLinks(endpoints, [...flask.handlers, ...fastapi.handlers], tables, sa, opts.expired))

  if (flask.items.length) result.stacks.push("flask")
  if (fastapi.items.length) result.stacks.push("fastapi")
  if (sa.length) result.stacks.push("sqlalchemy")
  if (sql.length) result.stacks.push("sql")
  result.items = items
  return result
}

/** `references` links between tables whose columns point at another found table. */
function fkLinks(tables: Map<string, CodeItem>): CodeItem[] {
  const out: CodeItem[] = []
  for (const t of tables.values()) {
    const seen = new Set<string>()
    for (const c of t.details?.columns ?? []) {
      if (!c.ref) continue
      const to = tableKey(c.ref.split(".")[0]!)
      const target = tables.get(to)
      if (!target || to === t.key || seen.has(to)) continue
      seen.add(to)
      const key = linkKey(t.key, "references", to)
      out.push({
        key, kind: "link", name: `${t.name} references ${target.name}`.slice(0, STRUCTURE_LIMITS.name), evidence: t.evidence.slice(0, 1),
        confidence: "exact", origin: "extractor", details: { from: t.key, to, relation: "references" },
      })
    }
  }
  return out
}

const ident = String.raw`((?:[\x60"\[]?[\w$]+[\x60"\]]?\.)*[\x60"\[]?[\w$]+[\x60"\]]?)`
const SQL_WRITES: RegExp[] = [
  new RegExp(String.raw`\binsert\s+(?:or\s+\w+\s+)?into\s+${ident}`, "gi"),
  new RegExp(String.raw`\bupdate\s+${ident}\s+set\b`, "gi"),
  new RegExp(String.raw`\bdelete\s+from\s+${ident}`, "gi"),
]
const SQL_READS = new RegExp(String.raw`\b(from|join)\s+${ident}`, "gi")
const tableName = (raw: string) => (raw.split(".").pop() ?? raw).replace(/[`"[\]]/g, "")

/** reads/writes links: SQL text and SQLAlchemy model use in an endpoint's handler and the functions of the same file it calls (depth 2). */
function handlerLinks(endpoints: Map<string, CodeItem>, handlers: PyHandler[], tables: Map<string, CodeItem>, sa: SaTable[], expired: () => boolean): CodeItem[] {
  if (tables.size === 0 || handlers.length === 0) return []
  const modelTable = new Map<string, string>()
  for (const s of sa) if (s.className) modelTable.set(s.className, s.item.key)
  const out = new Map<string, CodeItem>()
  for (const h of handlers) {
    if (expired()) break
    const endpoint = endpoints.get(h.key)
    if (!endpoint) continue
    const funcs = new Map<string, PyFunc>()
    for (const f of h.file.funcs()) if (f.indent === 0 && !funcs.has(f.name)) funcs.set(f.name, f)
    const seenFns = new Set<PyFunc>()
    const add = (relation: LinkRelation, key: string, line: number) => {
      const target = tables.get(key)
      if (!target) return
      const lk = linkKey(h.key, relation, key)
      if (out.has(lk)) return
      out.set(lk, {
        key: lk, kind: "link", name: `${endpoint.name} ${relation} ${target.name}`.slice(0, STRUCTURE_LIMITS.name),
        evidence: [{ file: h.file.rel, line }], confidence: "exact", origin: "extractor", details: { from: h.key, to: key, relation },
      })
    }
    const visit = (fn: PyFunc, depth: number) => {
      if (seenFns.has(fn)) return
      seenFns.add(fn)
      const body = h.file.lines.slice(fn.bodyFrom, fn.bodyTo + 1).join("\n")
      const lineAt = (idx: number) => fn.bodyFrom + 1 + (body.slice(0, idx).match(/\n/g)?.length ?? 0)
      for (const re of SQL_WRITES) for (const m of body.matchAll(re)) add("writes", tableKey(tableName(m[1]!)), lineAt(m.index!))
      for (const m of body.matchAll(SQL_READS)) {
        const before = body.slice(Math.max(0, m.index! - 8), m.index!)
        const after = body.slice(m.index! + m[0].length, m.index! + m[0].length + 8)
        if (/delete\s+$/i.test(before) || /^\s+import\b/.test(after)) continue
        add("reads", tableKey(tableName(m[2]!)), lineAt(m.index!))
      }
      if (modelTable.size) {
        for (const m of body.matchAll(/\b([A-Z]\w*)\.query\b|\.query\(\s*([A-Z]\w*)|\bselect\(\s*([A-Z]\w*)/g)) {
          const k = modelTable.get(m[1] ?? m[2] ?? m[3] ?? "")
          if (k) add("reads", k, lineAt(m.index!))
        }
        for (const m of body.matchAll(/\.add\(\s*([A-Z]\w*)\(|\bdelete\(\s*([A-Z]\w*)\b/g)) {
          const k = modelTable.get(m[1] ?? m[2] ?? "")
          if (k) add("writes", k, lineAt(m.index!))
        }
      }
      if (depth >= CALL_DEPTH) return
      for (const m of body.matchAll(/(?<![\w.])([A-Za-z_]\w*)\s*\(/g)) {
        const callee = funcs.get(m[1]!)
        if (callee && callee !== fn) visit(callee, depth + 1)
      }
    }
    visit(h.fn, 0)
  }
  return [...out.values()]
}
