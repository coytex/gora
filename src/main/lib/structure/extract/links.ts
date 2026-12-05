/**
 * "What goes where": for every endpoint handler, the Drizzle operations, outgoing HTTP/SDK calls and queue publishes
 * reachable through function calls (depth 4, visited set; plain, `ns.fn` and `obj.method` calls, never class instances).
 * Shares the external and queue detectors with the flow extractor so links and flows stay consistent.
 */
import type * as T from "typescript"
import { relative } from "node:path"
import { linkKey, LOGIC_LIMITS, STRUCTURE_LIMITS, type CodeItem, type LinkRelation } from "../../../../shared/structure"
import { makeCalls } from "./flow-calls"
import { makeExternal } from "./flow-external"
import { makeQueue } from "./flow-queue"
import type { ExtractCtx, FnLike } from "./types"
import { toPosix } from "./walk"
import type { TableInfo } from "./drizzle"

const MAX_DEPTH = LOGIC_LIMITS.callDepth
const WRITES = new Set(["insert", "update", "delete"])
const JOINS = new Set(["innerJoin", "leftJoin", "rightJoin", "fullJoin", "crossJoin"])
const QUERY_READS = new Set(["findMany", "findFirst", "findUnique"])
// Prisma client delegate methods: `prisma.user.findMany(...)`, `tx.order.create(...)`
const PRISMA_READS = new Set(["findMany", "findFirst", "findUnique", "findFirstOrThrow", "findUniqueOrThrow", "count", "aggregate", "groupBy"])
const PRISMA_WRITES = new Set(["create", "createMany", "createManyAndReturn", "update", "updateMany", "upsert", "delete", "deleteMany"])

export function extractLinks(ctx: ExtractCtx, endpoints: CodeItem[], tables: TableInfo[]): CodeItem[] {
  const { ts, ast, project } = ctx
  const rel = (file: string) => toPosix(relative(ctx.root, file))
  const tableByDecl = new Map<T.Node, TableInfo>(tables.map((t) => [t.node, t]))
  const tableByTsName = new Map<string, TableInfo>()
  for (const t of tables) if (!tableByTsName.has(t.tsName)) tableByTsName.set(t.tsName, t)
  const prismaByDelegate = new Map((ctx.prismaModels ?? []).map((m) => [m.delegate, m]))
  const out = new Map<string, CodeItem>()
  // the detectors warn into the logic warnings through the flow extractor; here they stay quiet
  const quiet: ExtractCtx = { ...ctx, warn: () => undefined }
  const ext = makeExternal(quiet)
  const queues = makeQueue(quiet)
  const callsOf = makeCalls(ctx)

  const tableOf = (expr: T.Node | undefined): TableInfo | null => {
    if (!expr) return null
    const d = project.resolveExpr(expr)
    return d ? tableByDecl.get(d.node) ?? null : null
  }

  for (const endpoint of endpoints) {
    if (endpoint.kind !== "endpoint") continue
    if (ctx.expired()) break
    const refs = ctx.handlers.get(endpoint.key) ?? []
    const seen = new Set<string>() // relation|target per endpoint: the first occurrence wins
    const visited = new Set<T.Node>()

    const add = (relation: LinkRelation, targetKey: string, targetName: string, node: T.Node) => {
      const id = `${relation}|${targetKey}`
      if (seen.has(id)) return
      seen.add(id)
      const key = linkKey(endpoint.key, relation, targetKey)
      out.set(key, {
        key, kind: "link", name: `${endpoint.name} ${relation} ${targetName}`.slice(0, STRUCTURE_LIMITS.name),
        evidence: [{ file: rel(node.getSourceFile().fileName), line: ast.lineOf(node) }],
        confidence: "exact", origin: "extractor",
        details: { from: endpoint.key, to: targetKey, relation },
      })
    }

    const visit = (fn: FnLike, depth: number, only?: T.Node) => {
      if (visited.has(only ?? fn)) return
      visited.add(only ?? fn)
      const body = only ?? (fn as T.FunctionLikeDeclaration).body
      if (!body) return
      ast.walk(body, (n) => {
        if (!ts.isCallExpression(n)) return
        const callee = ast.unwrap(n.expression)
        if (ts.isPropertyAccessExpression(callee)) {
          const name = callee.name.text
          if (prismaByDelegate.size > 0 && (PRISMA_READS.has(name) || PRISMA_WRITES.has(name))) {
            const holder = ast.unwrap(callee.expression)
            const model = ts.isPropertyAccessExpression(holder) ? prismaByDelegate.get(holder.name.text) : undefined
            if (model) add(PRISMA_WRITES.has(name) ? "writes" : "reads", model.key, model.table, n)
          }
          if (WRITES.has(name)) {
            const t = tableOf(n.arguments[0])
            if (t) add("writes", t.key, t.dbName, n)
          } else if (name === "from" || JOINS.has(name)) {
            const t = tableOf(n.arguments[0])
            if (t) add("reads", t.key, t.dbName, n)
          } else if (QUERY_READS.has(name)) {
            // db.query.<table>.findMany(...)
            const holder = ast.unwrap(callee.expression)
            if (ts.isPropertyAccessExpression(holder)) {
              const q = ast.unwrap(holder.expression)
              if (ts.isPropertyAccessExpression(q) && q.name.text === "query") {
                const t = tableByTsName.get(holder.name.text)
                if (t) add("reads", t.key, t.dbName, n)
              }
            }
          }
        }
        // outgoing calls and queue publishes (any callee shape)
        const e = ext.detect(n)
        if (e) {
          add("calls", e.service, e.name, n)
          if (!out.has(e.service)) {
            out.set(e.service, {
              key: e.service, kind: "service", name: e.name,
              evidence: [{ file: rel(n.getSourceFile().fileName), line: ast.lineOf(n) }],
              confidence: "exact", origin: "extractor",
              details: { serviceKind: e.serviceKind, ...(e.host ? { host: e.host } : {}) },
            })
          }
        }
        const q = queues.publish(n)
        if (q) {
          add("publishes", q.queue, q.name, n)
          if (!out.has(q.queue)) {
            out.set(q.queue, {
              key: q.queue, kind: "queue", name: q.name,
              evidence: [{ file: rel(n.getSourceFile().fileName), line: ast.lineOf(n) }],
              confidence: "exact", origin: "extractor",
              details: { queueKind: q.queueKind },
            })
          }
        }
        if (!e && !q && depth < MAX_DEPTH) {
          const target = callsOf.resolveCallee(n)
          if (target) visit(target.fn, depth + 1)
        }
      })
    }
    for (const ref of refs) visit(ref.fn, 0, ref.body)
  }
  // services are keyed by their own key; links by link key
  return [...out.entries()].map(([, item]) => item)
}

