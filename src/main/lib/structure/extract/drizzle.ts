/** Drizzle schemas (pg/sqlite/mysql tables, enums, indexes, relations) read statically. */
import type * as T from "typescript"
import { relative } from "node:path"
import {
  linkKey, STRUCTURE_LIMITS, tableKey,
  type CodeItem, type Field, type StructureDetails,
} from "../../../../shared/structure"
import type { ExtractCtx } from "./types"
import { toPosix } from "./walk"

export interface TableInfo {
  tsName: string
  dbName: string
  key: string
  file: string
  node: T.VariableDeclaration
  props: Map<string, T.Expression>
  item: CodeItem
}

const TABLE_FNS = new Set(["pgTable", "sqliteTable", "mysqlTable", "singlestoreTable"])
const TYPE_MAP: Record<string, string> = {
  uuid: "uuid", text: "string", varchar: "string", char: "string", integer: "number", int: "number", bigint: "number", smallint: "number",
  serial: "number", bigserial: "number", smallserial: "number", boolean: "boolean", timestamp: "timestamp", date: "timestamp",
  json: "json", jsonb: "json",
}

export function extractDrizzleTables(ctx: ExtractCtx): CodeItem[] {
  const { ts, ast, project } = ctx
  const rel = (file: string) => toPosix(relative(ctx.root, file))
  const tableOfDecl = new Map<T.Node, TableInfo>()
  const found: TableInfo[] = []

  // pass 1: tables
  for (const [file, sf] of project.files) {
    if (ctx.expired()) break
    if (!/(pgTable|sqliteTable|mysqlTable|singlestoreTable|\.table\s*\()/.test(sf.text)) continue
    for (const st of sf.statements) {
      if (!ts.isVariableStatement(st)) continue
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !d.initializer) continue
        const call = ast.unwrap(d.initializer)
        if (!ts.isCallExpression(call)) continue
        const callee = ast.unwrap(call.expression)
        const isTableCall = (ts.isIdentifier(callee) && TABLE_FNS.has(callee.text)) || (ts.isPropertyAccessExpression(callee) && callee.name.text === "table" && call.arguments.length >= 2)
        if (!isTableCall) continue
        const name = ast.stringOf(call.arguments[0])
        const cols = call.arguments[1] && ast.unwrap(call.arguments[1])
        if (!name || !cols || !ts.isObjectLiteralExpression(cols)) continue
        const props = new Map<string, T.Expression>()
        for (const p of cols.properties) {
          if (ts.isPropertyAssignment(p)) { const k = ast.propKey(p.name); if (k !== null) props.set(k, p.initializer) }
          else if (ts.isShorthandPropertyAssignment(p)) props.set(p.name.text, p.name)
        }
        const key = tableKey(name)
        const item: CodeItem = {
          key, kind: "table", name, evidence: [{ file: rel(file), line: ast.lineOf(d.name), symbol: d.name.text }],
          confidence: "exact", origin: "extractor", details: {},
        }
        const info: TableInfo = { tsName: d.name.text, dbName: name, key, file, node: d, props, item }
        tableOfDecl.set(d, info)
        found.push(info)
      }
    }
  }
  ctx.tables = found

  // enums: top-level const x = pgEnum('name', [...])
  const enumValues = (decl: { init?: T.Expression } | null): string[] | null => {
    if (!decl?.init) return null
    const e = ast.unwrap(decl.init)
    if (!ts.isCallExpression(e)) return null
    const callee = ast.unwrap(e.expression)
    if (!ts.isIdentifier(callee) || !/Enum$/.test(callee.text) && callee.text !== "pgEnum") return null
    const arr = e.arguments[1] && ast.unwrap(e.arguments[1])
    if (!arr || !ts.isArrayLiteralExpression(arr)) return null
    return arr.elements.map((x) => ast.stringOf(x)).filter((v): v is string => v !== null)
  }

  const tableOfExpr = (expr: T.Node): TableInfo | null => {
    const d = project.resolveExpr(expr)
    return d ? tableOfDecl.get(d.node) ?? null : null
  }

  interface Col { name: string; field: Field; refExpr?: T.Expression }
  /** Reads a column expression; helpers (`createdAt()`) are expanded up to depth 2. */
  function readColumn(expr: T.Node, tsName: string, depth: number): Col {
    const { base, calls } = ast.chainOf(expr)
    const modifiers = new Set<string>()
    let refExpr: T.Expression | undefined
    let root: (typeof calls)[number] | undefined
    for (const c of calls) {
      if (c === calls[0] && c.ident) { root = c; continue }
      modifiers.add(c.name)
      if (c.name === "references" && c.args[0]) refExpr = c.args[0]
      if (c.name === "array") modifiers.add("__array")
    }
    void base
    let dbName = tsName
    let type = "unknown"
    let enumVals: string[] | undefined
    if (root) {
      const given = ast.stringOf(root.args[0])
      const ctor = root.name
      if (TYPE_MAP[ctor] !== undefined || /^(real|doublePrecision|numeric|decimal|float|double|time|timestamptz|interval|inet|cidr|macaddr|bytea|blob|binary|varbinary|tinyint|mediumint|year|datetime|longtext|mediumtext|tinytext|point|line|vector|geometry)$/.test(ctor)) {
        type = TYPE_MAP[ctor] ?? ctor
        if (given) dbName = given
      } else {
        const decl = project.resolveIdent(root.node, ctor)
        const values = enumValues(decl)
        if (values) { type = "enum"; enumVals = values; if (given) dbName = given }
        else if (decl?.fn && depth < 2) {
          const inner = helperColumn(decl.fn, tsName, depth + 1)
          if (inner) {
            type = inner.field.type; enumVals = inner.field.enum; dbName = inner.name !== tsName ? inner.name : given ?? dbName
            if (inner.field.primaryKey) modifiers.add("primaryKey")
            if (inner.field.unique) modifiers.add("unique")
            if (inner.field.optional === false) modifiers.add("notNull")
            refExpr ??= inner.refExpr
          } else if (given) dbName = given
        } else if (given) dbName = given
      }
    }
    if (modifiers.has("__array")) type = "array"
    const field: Field = { name: dbName.slice(0, 120), type }
    if (enumVals?.length) field.enum = enumVals.slice(0, 50)
    if (modifiers.has("primaryKey")) field.primaryKey = true
    if (modifiers.has("unique")) field.unique = true
    if (modifiers.has("notNull") || modifiers.has("primaryKey")) field.optional = false
    else field.nullable = true
    return { name: dbName, field, refExpr }
  }

  function helperColumn(fn: import("./types").FnLike, tsName: string, depth: number): Col | null {
    const body = (fn as T.FunctionLikeDeclaration).body
    if (!body) return null
    let expr: T.Node | null = null
    if (!ts.isBlock(body)) expr = body
    else {
      for (const st of body.statements) if (ts.isReturnStatement(st) && st.expression) expr = st.expression
    }
    return expr ? readColumn(expr, tsName, depth) : null
  }

  /** The database name of a column property (no references read). */
  const columnDbName = (info: TableInfo, tsName: string): string => {
    const expr = info.props.get(tsName)
    return expr ? readColumn(expr, tsName, 0).name : tsName
  }

  const items: CodeItem[] = []
  const linkItems = new Map<string, CodeItem>()

  // pass 2: columns, indexes, references
  for (const info of found) {
    if (ctx.expired()) break
    const columns: Field[] = []
    const relations: NonNullable<StructureDetails["relations"]> = []
    const dbOfTs = new Map<string, string>()
    for (const [tsName, expr] of info.props) {
      const col = readColumn(expr, tsName, 0)
      dbOfTs.set(tsName, col.name)
      if (col.refExpr) {
        const ref = refTarget(col.refExpr)
        if (ref) {
          col.field.ref = `${ref.table.dbName}.${ref.column}`
          relations.push({ to: ref.table.dbName, kind: "fk", via: col.name })
          const lk = linkKey(info.key, "references", ref.table.key)
          if (!linkItems.has(lk)) {
            linkItems.set(lk, {
              key: lk, kind: "link", name: `${info.dbName} references ${ref.table.dbName}`.slice(0, STRUCTURE_LIMITS.name),
              evidence: [{ file: rel(info.file), line: ast.lineOf(expr), symbol: info.tsName }],
              confidence: "exact", origin: "extractor",
              details: { from: info.key, to: ref.table.key, relation: "references" },
            })
          }
        }
      }
      if (columns.length < STRUCTURE_LIMITS.columns) columns.push(col.field)
    }
    const indexes = readIndexes(info, dbOfTs)
    const details: StructureDetails = { columns }
    if (indexes.length) details.indexes = indexes.slice(0, 60)
    info.item.details = details
    ;(info.item.details as StructureDetails).relations = relations
    items.push(info.item)
  }

  function refTarget(refExpr: T.Expression): { table: TableInfo; column: string } | null {
    const fn = ast.fnOfExpr(refExpr)
    if (!fn) return null
    let target: T.Node | undefined = fn.body
    if (target && ts.isBlock(target)) {
      for (const st of target.statements) if (ts.isReturnStatement(st) && st.expression) target = st.expression
    }
    if (!target) return null
    const pa = ast.unwrap(target)
    if (!ts.isPropertyAccessExpression(pa)) return null
    const table = tableOfExpr(pa.expression)
    return table ? { table, column: columnDbName(table, pa.name.text) } : null
  }

  function readIndexes(info: TableInfo, dbOfTs: Map<string, string>): NonNullable<StructureDetails["indexes"]> {
    const decl = info.node.initializer && ast.unwrap(info.node.initializer)
    if (!decl || !ts.isCallExpression(decl)) return []
    const third = decl.arguments[2]
    if (!third) return []
    let body: T.Node | undefined = ast.fnOfExpr(third)?.body ?? third
    if (body && ts.isBlock(body)) {
      let last: T.Node | undefined
      for (const st of body.statements) if (ts.isReturnStatement(st) && st.expression) last = st.expression
      body = last
    }
    if (!body) return []
    const root = ast.unwrap(body)
    const entries: T.Expression[] = ts.isArrayLiteralExpression(root)
      ? [...root.elements]
      : ts.isObjectLiteralExpression(root)
        ? root.properties.flatMap((p) => (ts.isPropertyAssignment(p) ? [p.initializer] : []))
        : []
    const out: NonNullable<StructureDetails["indexes"]> = []
    const colText = (a: T.Expression): string => {
      const e = ast.unwrap(a)
      if (ts.isPropertyAccessExpression(e)) return dbOfTs.get(e.name.text) ?? e.name.text
      if (ts.isTaggedTemplateExpression(e)) return e.getText().replace(/\s+/g, " ").slice(0, 120)
      if (ts.isStringLiteral(e)) return e.text
      return e.getText().slice(0, 120)
    }
    for (const entry of entries) {
      const { calls } = ast.chainOf(entry)
      const first = calls[0]
      if (!first?.ident) continue
      if (first.name === "index" || first.name === "uniqueIndex" || first.name === "unique") {
        const on = calls.find((c) => c.name === "on")
        const name = ast.stringOf(first.args[0])
        out.push({ ...(name ? { name } : {}), columns: (on ? [...on.args] : []).map(colText).slice(0, 20), ...(first.name !== "index" ? { unique: true } : {}) })
      } else if (first.name === "primaryKey") {
        const cfg = first.args[0]
        const cols = cfg && ast.objectProp(cfg, "columns")
        const arr = cols && ast.unwrap(cols)
        if (arr && ts.isArrayLiteralExpression(arr)) out.push({ columns: arr.elements.map(colText).slice(0, 20), unique: true })
      }
    }
    return out
  }

  // relations(table, ({one, many}) => ({ x: one(T, ...), y: many(T) }))
  for (const [file, sf] of project.files) {
    if (ctx.expired()) break
    if (!/\brelations\s*\(/.test(sf.text)) continue
    for (const st of sf.statements) {
      if (!ts.isVariableStatement(st)) continue
      for (const d of st.declarationList.declarations) {
        const call = d.initializer && ast.unwrap(d.initializer)
        if (!call || !ts.isCallExpression(call)) continue
        const callee = ast.unwrap(call.expression)
        if (!ts.isIdentifier(callee) || callee.text !== "relations" || call.arguments.length < 2) continue
        const owner = tableOfExpr(call.arguments[0]!)
        const fn = ast.fnOfExpr(call.arguments[1])
        if (!owner || !fn) continue
        let obj: T.Node | undefined = fn.body
        if (obj && ts.isBlock(obj)) for (const s of obj.statements) if (ts.isReturnStatement(s) && s.expression) obj = s.expression
        const o = obj && ast.unwrap(obj)
        if (!o || !ts.isObjectLiteralExpression(o)) continue
        const details = owner.item.details as StructureDetails
        const rels = details.relations ?? (details.relations = [])
        for (const p of o.properties) {
          if (!ts.isPropertyAssignment(p)) continue
          const rc = ast.chainOf(p.initializer).calls[0]
          if (!rc?.ident || (rc.name !== "one" && rc.name !== "many") || !rc.args[0]) continue
          const target = tableOfExpr(rc.args[0])
          if (target && rels.length < 60) rels.push({ to: target.dbName, kind: rc.name })
        }
      }
    }
    void file
  }
  for (const info of found) {
    const details = info.item.details as StructureDetails
    if (details.relations && details.relations.length === 0) delete details.relations
  }
  return [...items, ...linkItems.values()]
}
