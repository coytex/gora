/**
 * Drizzle operations of a flow. A chain `X.<root>(...).<m>()...` is classified at its outermost call; the table is found
 * by resolving the argument (never by the name of the handle, so `db`, `tx`, `this.db`, `ctx.var.db` all work).
 */
import type * as T from "typescript"
import { tableKey, type DbOp } from "../../../../shared/structure"
import type { TableInfo } from "./drizzle"
import type { ExtractCtx } from "./types"
import { toPosix } from "./walk"
import { relative } from "node:path"

const ROOTS = new Set(["select", "selectDistinct", "selectDistinctOn", "insert", "update", "delete", "$count", "execute"])
const JOINS = new Set(["innerJoin", "leftJoin", "rightJoin", "fullJoin", "crossJoin"])
const QUERY_READS = new Set(["findMany", "findFirst", "findUnique"])
const COMPARATORS = new Set(["eq", "ne", "gt", "gte", "lt", "lte", "like", "ilike", "notLike", "notIlike", "inArray", "notInArray", "isNull", "isNotNull", "between", "notBetween"])
const RAW_TABLE = /\b(from|join|into|update|delete\s+from|truncate(?:\s+table)?)\s+"?([a-z_][\w.]*)"?/gi

export interface DbDescr {
  op: DbOp
  label: string
  tables: string[]
  columns?: string[]
  where?: string[]
  joins?: string[]
  raw?: boolean
  inexact?: boolean
  /** All call nodes of the chain (so inner calls are not visited again). */
  chain: T.Node[]
  /** The arguments of the chain's calls that may hold nested calls worth visiting. */
  args: T.Node[]
}

export type DbMatch = DbDescr | { skip: true; chain: T.Node[] }

export function makeDb(ctx: ExtractCtx, tables: TableInfo[]) {
  const { ts, ast, project } = ctx
  const rel = (file: string) => toPosix(relative(ctx.root, file))
  const tableByDecl = new Map<T.Node, TableInfo>(tables.map((t) => [t.node, t]))
  const tableByTsName = new Map<string, TableInfo>()
  for (const t of tables) if (!tableByTsName.has(t.tsName)) tableByTsName.set(t.tsName, t)
  const tableByKey = new Map<string, TableInfo>()
  for (const t of tables) if (!tableByKey.has(t.key)) tableByKey.set(t.key, t)

  const tableOf = (expr: T.Node | undefined): TableInfo | null => {
    if (!expr) return null
    const d = project.resolveExpr(expr)
    return d ? tableByDecl.get(d.node) ?? null : null
  }

  const warnAt = (node: T.Node, message: string) => ctx.warn(`${rel(node.getSourceFile().fileName)}:${ast.lineOf(node)}: ${message}`)

  const columnName = (e: T.Node): string | null => {
    const u = ast.unwrap(e)
    if (ts.isPropertyAccessExpression(u)) return u.name.text
    if (ts.isIdentifier(u)) return u.text
    return null
  }

  /** Column names used in comparator calls inside a where expression; `inexact` when it is a variable that cannot be resolved. */
  function whereColumns(expr: T.Node | undefined, out: string[]): boolean {
    if (!expr) return false
    let inexact = false
    let root: T.Node = expr
    const before = out.length
    const u = ast.unwrap(expr)
    const viaVariable = ts.isIdentifier(u)
    if (ts.isIdentifier(u)) {
      const d = project.resolveIdent(u, u.text)
      if (d?.init) root = d.init
      else return true
    }
    const fn = ast.fnOfExpr(root)
    if (fn) root = fn.body
    ast.walk(root, (n) => {
      if (!ts.isCallExpression(n)) return
      const callee = ast.unwrap(n.expression)
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : ""
      if (!COMPARATORS.has(name) || !n.arguments[0]) return
      const col = columnName(n.arguments[0])
      if (col && !out.includes(col) && out.length < 6) out.push(col)
    })
    // a variable whose initializer names no column is opaque to us
    if (viaVariable && out.length === before) inexact = true
    return inexact
  }

  const keysOfObject = (node: T.Node | undefined): string[] | undefined => {
    if (!node) return undefined
    const o = ast.unwrap(node)
    if (!ts.isObjectLiteralExpression(o)) return undefined
    const keys: string[] = []
    for (const p of o.properties) {
      if (ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p)) { const k = ast.propKey(p.name); if (k) keys.push(k) }
      else if (ts.isShorthandPropertyAssignment(p)) keys.push(p.name.text)
    }
    return keys.length ? keys.slice(0, 40) : undefined
  }

  /** The static text of a raw SQL expression (`sql\`...\``, `sql.raw("...")`, a string) with `${table}` interpolations replaced by the table name. */
  function rawText(expr: T.Node | undefined): string | null {
    if (!expr) return null
    const e = ast.unwrap(expr)
    if (ts.isTaggedTemplateExpression(e)) {
      const tpl = e.template
      if (ts.isNoSubstitutionTemplateLiteral(tpl)) return tpl.text
      let text = tpl.head.text
      for (const span of tpl.templateSpans) {
        const t = tableOf(span.expression)
        text += (t ? t.dbName : " ? ") + span.literal.text
      }
      return text
    }
    if (ts.isCallExpression(e)) {
      const callee = ast.unwrap(e.expression)
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === "raw") return project.constString(e.arguments[0])
    }
    return project.constString(e)
  }

  function describeRaw(text: string, node: T.Node): DbDescr | null {
    const found: TableInfo[] = []
    for (const m of text.matchAll(RAW_TABLE)) {
      const t = tableByKey.get(tableKey(m[2]!))
      if (t && !found.includes(t)) found.push(t)
    }
    if (found.length === 0) {
      warnAt(node, "raw SQL without a recognised table")
      return null
    }
    const verb = /^\s*(select|insert|update|delete)\b/i.exec(text)?.[1]?.toLowerCase() as DbOp | undefined
    const op: DbOp = verb ?? "raw"
    return {
      op, label: `${op === "raw" ? "SQL" : op.toUpperCase()} ${found.map((t) => t.dbName).join(", ")}`.slice(0, 160), tables: found.map((t) => t.key),
      raw: true, chain: [node], args: [],
    }
  }

  /** A statement-level `sql\`...\`` (or `sql.raw(...)`). */
  function classifyRawStatement(expr: T.Node): DbDescr | null {
    const e = ast.unwrap(expr)
    const isSqlTag = ts.isTaggedTemplateExpression(e) && ts.isIdentifier(e.tag) && e.tag.text === "sql"
    const isSqlRaw = ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && ts.isIdentifier(e.expression.expression) && e.expression.expression.text === "sql" && e.expression.name.text === "raw"
    if (!isSqlTag && !isSqlRaw) return null
    const text = rawText(e)
    return text === null ? null : describeRaw(text, e)
  }

  function classify(call: T.CallExpression): DbMatch | null {
    const chain = ast.chainOf(call)
    const calls = chain.calls
    const chainNodes = calls.map((c) => c.node as T.Node)
    const args = calls.flatMap((c) => [...c.args] as T.Node[])

    // db.query.<table>.findMany({ where, with })
    const first = calls[0]
    if (chain.base && first && !first.ident && QUERY_READS.has(first.name)) {
      const holder = ast.unwrap(chain.base)
      if (ts.isPropertyAccessExpression(holder)) {
        const q = ast.unwrap(holder.expression)
        if (ts.isPropertyAccessExpression(q) && q.name.text === "query") {
          const t = tableByTsName.get(holder.name.text)
          if (!t) return null
          const cfg = first.args[0]
          const where: string[] = []
          const inexact = whereColumns(cfg ? ast.objectProp(cfg, "where") : undefined, where)
          const joins: string[] = []
          const withObj = cfg ? ast.objectProp(cfg, "with") : undefined
          const w = withObj && ast.unwrap(withObj)
          if (w && ts.isObjectLiteralExpression(w)) {
            for (const p of w.properties) {
              const k = ts.isPropertyAssignment(p) ? ast.propKey(p.name) : ts.isShorthandPropertyAssignment(p) ? p.name.text : null
              if (!k) continue
              const target = tableByTsName.get(k) ?? tableByKey.get(tableKey(k)) ?? tableByKey.get(tableKey(`${k}s`)) ?? (k.endsWith("s") ? tableByKey.get(tableKey(k.slice(0, -1))) : undefined)
              if (target && target !== t && !joins.includes(target.key)) joins.push(target.key)
            }
          }
          return {
            op: "query", label: `SELECT ${t.dbName}`, tables: [t.key], ...(where.length ? { where } : {}), ...(joins.length ? { joins } : {}),
            ...(inexact ? { inexact: true } : {}), chain: chainNodes, args: [],
          }
        }
      }
    }

    const rootIndex = calls.findIndex((c) => !c.ident && ROOTS.has(c.name))
    if (rootIndex < 0) return null
    const root = calls[rootIndex]!
    const tail = calls.slice(rootIndex)
    const named = (name: string) => tail.find((c) => c.name === name)

    if (root.name === "execute") {
      const text = rawText(root.args[0])
      if (text === null) return null
      const d = describeRaw(text, call)
      return d ? { ...d, chain: chainNodes } : { skip: true, chain: chainNodes }
    }
    if (root.name === "$count") {
      const t = tableOf(root.args[0])
      if (!t) return null
      const where: string[] = []
      const inexact = whereColumns(root.args[1], where)
      return { op: "select", label: `SELECT ${t.dbName}`, tables: [t.key], ...(where.length ? { where } : {}), ...(inexact ? { inexact: true } : {}), chain: chainNodes, args }
    }
    if (root.name === "select" || root.name === "selectDistinct" || root.name === "selectDistinctOn") {
      const from = named("from")
      if (!from) return null
      const t = tableOf(from.args[0])
      if (!t) {
        if (from.args[0]) warnAt(call, "dynamic table in a select, the step is not shown")
        return { skip: true, chain: chainNodes }
      }
      const joins: string[] = []
      for (const c of tail) if (JOINS.has(c.name)) { const jt = tableOf(c.args[0]); if (jt && !joins.includes(jt.key) && jt !== t) joins.push(jt.key) }
      const where: string[] = []
      let inexact = false
      for (const c of tail) if (c.name === "where") inexact = whereColumns(c.args[0], where) || inexact
      return {
        op: "select", label: `SELECT ${t.dbName}`, tables: [t.key], ...(where.length ? { where } : {}), ...(joins.length ? { joins } : {}),
        ...(inexact ? { inexact: true } : {}), chain: chainNodes, args,
      }
    }
    // insert / update / delete: the first argument is the table
    const t = tableOf(root.args[0])
    if (!t) {
      const looksDrizzle = (root.name === "insert" && named("values")) || (root.name === "update" && named("set"))
      if (looksDrizzle) {
        warnAt(call, `dynamic table in ${root.name}, the step is not shown`)
        return { skip: true, chain: chainNodes }
      }
      return null
    }
    const where: string[] = []
    let inexact = false
    for (const c of tail) if (c.name === "where") inexact = whereColumns(c.args[0], where) || inexact
    // `list.update(table)` or `set.insert(table)` are not Drizzle: the builder methods must follow
    if ((root.name === "update" && !named("set")) || (root.name === "insert" && !named("values") && !named("select"))) return null
    if (root.name === "insert") {
      const upsert = !!(named("onConflictDoUpdate") || named("onConflictDoNothing"))
      const values = named("values")
      const v = values?.args[0] && ast.unwrap(values.args[0])
      const columns = v ? keysOfObject(v) : undefined
      return {
        op: upsert ? "upsert" : "insert", label: upsert ? `INSERT ${t.dbName} ON CONFLICT` : `INSERT ${t.dbName}`, tables: [t.key],
        ...(columns ? { columns } : {}), ...(where.length ? { where } : {}), ...(inexact ? { inexact: true } : {}), chain: chainNodes, args,
      }
    }
    if (root.name === "update") {
      const columns = keysOfObject(named("set")?.args[0])
      return {
        op: "update", label: `UPDATE ${t.dbName}`, tables: [t.key],
        ...(columns ? { columns } : {}), ...(where.length ? { where } : {}), ...(inexact ? { inexact: true } : {}), chain: chainNodes, args,
      }
    }
    return { op: "delete", label: `DELETE ${t.dbName}`, tables: [t.key], ...(where.length ? { where } : {}), ...(inexact ? { inexact: true } : {}), chain: chainNodes, args }
  }

  return { classify, classifyRawStatement, tableOf }
}

export type DbClassifier = ReturnType<typeof makeDb>
