/**
 * Hono endpoints, statically: routers are variables initialised with `new Hono()` (or a factory that returns one),
 * routes are `.get/.post/...`, `.on`, `.all`, `.openapi(createRoute(...))`, mounting is `.route(prefix, child)`.
 * Middleware names are data (callee identifier text); nothing is interpreted as auth.
 */
import type * as T from "typescript"
import {
  endpointKey, normalizePath, STRUCTURE_LIMITS,
  type CodeItem, type Field, type HttpMethod, type StructureDetails,
} from "../../../../shared/structure"
import type { ExtractCtx, FnLike, HandlerRef } from "./types"
import { readZodFields } from "./zod"
import { toPosix } from "./walk"
import { relative } from "node:path"

type Place = "body" | "query" | "params" | "header"

interface InputSpec { place: Place; schema?: T.Node; inexact?: boolean }

interface RouteOp {
  type: "route"
  method: HttpMethod
  path: string
  inline: string[]
  inlineArgs: T.Expression[]
  handler: T.Expression | null
  /** createRoute() description (openapi) */
  openapi?: T.Expression
  callNode: T.Node
  nameNode: T.Node
  file: string
  symbol: string
  warnAll?: boolean
}
interface UseOp { type: "use"; pattern: string | null; names: string[] }
interface MountOp { type: "mount"; prefix: string; child: Router }
type Op = RouteOp | UseOp | MountOp

interface Router { id: number; ops: Op[]; file: string; symbol: string; mounted: boolean; isFn: boolean }
interface Handle { router: Router; prefix: string }

const METHODS = new Set(["get", "post", "put", "patch", "delete", "options", "head"])
const isHonoName = (n: string) => /^(OpenAPI)?Hono$/.test(n)

export function extractHono(ctx: ExtractCtx): CodeItem[] {
  const { ts, ast, project } = ctx
  const routers: Router[] = []
  const cache = new Map<T.Node, { ret: Handle | null; env: Map<string, Handle> } | "busy">()
  let nextId = 1

  const rel = (file: string) => toPosix(relative(ctx.root, file))
  let fnDepth = 0
  const newRouter = (file: string, symbol: string, isFn: boolean): Router => {
    const r: Router = { id: nextId++, ops: [], file, symbol, mounted: false, isFn: isFn || fnDepth > 0 }
    routers.push(r)
    return r
  }

  function middlewareNames(args: readonly T.Expression[]): string[] {
    const out: string[] = []
    for (const a of args) {
      const n = ast.unwrap(a)
      if (ts.isIdentifier(n)) out.push(n.text)
      else if (ts.isCallExpression(n)) {
        const callee = ast.unwrap(n.expression)
        if (ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee)) out.push(callee.getText())
      }
    }
    return out
  }

  const isPathLike = (node: T.Node | undefined) => ctx.project.constString(node) !== null

  function routeOp(h: Handle, method: HttpMethod, path: string, args: readonly T.Expression[], call: ChainCallLike, file: string, warnAll = false): RouteOp {
    const rest = args.slice(1)
    const handler = rest.length > 0 ? rest[rest.length - 1]! : null
    const inlineArgs = rest.slice(0, -1)
    return {
      type: "route", method, path: joinPath(h.prefix, path), inline: middlewareNames(inlineArgs), inlineArgs, handler,
      callNode: call.node, nameNode: call.nameNode, file, symbol: h.router.symbol, warnAll,
    }
  }

  function applyCall(h: Handle, call: ChainCallLike, file: string, env: Map<string, Handle> | null): Handle {
    const { name, args } = call
    if (METHODS.has(name)) {
      const path = project.constString(args[0])
      if (path !== null) h.router.ops.push(routeOp(h, name.toUpperCase() as HttpMethod, path, args, call, file))
    } else if (name === "all") {
      const path = project.constString(args[0])
      if (path !== null) {
        ctx.warn(`${rel(file)}:${ast.lineOf(call.node)}: app.all("${path}") recorded as GET only`)
        h.router.ops.push(routeOp(h, "GET", path, args, call, file, true))
      }
    } else if (name === "on") {
      const methodsArg = args[0] && ast.unwrap(args[0])
      const methods = methodsArg && ts.isArrayLiteralExpression(methodsArg) ? methodsArg.elements.map((e) => project.constString(e)) : [project.constString(args[0])]
      const pathArg = args[1] && ast.unwrap(args[1])
      const paths = pathArg && ts.isArrayLiteralExpression(pathArg) ? pathArg.elements.map((e) => project.constString(e)) : [project.constString(args[1])]
      for (const m of methods) for (const p of paths) {
        const up = m?.toUpperCase()
        if (!up || p === null || p === undefined) continue
        const method = up === "ALL" ? "GET" : (["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"].includes(up) ? (up as HttpMethod) : null)
        if (!method) continue
        if (up === "ALL") ctx.warn(`${rel(file)}:${ast.lineOf(call.node)}: app.on("ALL", "${p}") recorded as GET only`)
        h.router.ops.push(routeOp(h, method, p, args.slice(1), call, file, up === "ALL"))
      }
    } else if (name === "use") {
      const first = project.constString(args[0])
      const pattern = first !== null ? first : null
      const names = middlewareNames(first !== null ? args.slice(1) : args)
      const full = pattern === null ? (h.prefix ? `${h.prefix}/*` : null) : joinPath(h.prefix, pattern)
      h.router.ops.push({ type: "use", pattern: full, names })
    } else if (name === "route") {
      const prefix = project.constString(args[0])
      const childArg = args[1]
      // a prefix read from configuration at run time: the paths below it are shown without it
      if (prefix === null && childArg && args[0]) ctx.warn(`${rel(file)}:${ast.lineOf(call.node)}: router mounted at a prefix known only at run time (${args[0].getText().slice(0, 60)}), its paths are shown without it`)
      if (prefix !== null && childArg) {
        const child = handleOfExpr(childArg, env, file, h.router.symbol)
        if (child) {
          child.router.mounted = true
          h.router.ops.push({ type: "mount", prefix: joinPath(h.prefix, prefix), child: child.router })
        }
      }
    } else if (name === "basePath") {
      const p = project.constString(args[0])
      if (p !== null) return { router: h.router, prefix: joinPath(h.prefix, p) }
    } else if (name === "openapi") {
      const desc = args[0]
      const d = desc && ast.chainOf(desc).calls.length === 0 ? project.resolveExpr(desc) : null
      const routeExpr = d?.init ?? desc
      const created = routeExpr ? ast.chainOf(routeExpr) : null
      const callNode = created?.calls.find((c) => c.name === "createRoute")
      const cfg = callNode?.args[0]
      if (cfg) {
        const method = project.constString(ast.objectProp(cfg, "method"))?.toUpperCase()
        const path = project.constString(ast.objectProp(cfg, "path"))
        if (method && path !== null && ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"].includes(method)) {
          h.router.ops.push({
            type: "route", method: method as HttpMethod, path: joinPath(h.prefix, path), inline: [], inlineArgs: [], handler: args[1] ?? null,
            openapi: cfg, callNode: call.node, nameNode: call.nameNode, file, symbol: h.router.symbol,
          })
        }
      }
    }
    return h
  }

  type ChainCallLike = { name: string; args: T.NodeArray<T.Expression>; node: T.Node; nameNode: T.Node; ident?: boolean }

  /** Evaluates an expression to a router handle, applying the route/use/route calls of a chain on the way. */
  function handleOfExpr(expr: T.Node, env: Map<string, Handle> | null, file: string, symbol: string): Handle | null {
    const { base, calls } = ast.chainOf(expr)
    let h: Handle | null = null
    let i = 0
    if (base === null) {
      const first = calls[0]!
      const callee = first.node.expression
      const d = ts.isIdentifier(callee) ? project.resolveIdent(callee, callee.text) : null
      if (d?.fn) {
        const res = analyzeFn(d.fn, d.file, d.name)
        h = res?.ret ? { router: res.ret.router, prefix: "" } : null
        // `registerRoutes(api)`: the router a function takes as a parameter is the one the caller passes, mounted where the caller mounts it
        if (res) {
          const callArgs = (first.node as T.CallExpression).arguments
          d.fn.parameters.forEach((p, idx) => {
            const own = ts.isIdentifier(p.name) ? res.env.get(p.name.text) : undefined
            const arg = callArgs[idx]
            if (!own || !arg) return
            const given = handleOfExpr(arg, env, file, symbol)
            if (!given || given.router === own.router) return
            own.router.mounted = true
            if (!given.router.ops.some((o) => o.type === "mount" && o.child === own.router && o.prefix === given.prefix)) given.router.ops.push({ type: "mount", prefix: given.prefix, child: own.router })
          })
        }
      }
      i = 1
    } else if (ts.isNewExpression(base)) {
      const callee = ast.unwrap(base.expression)
      if (ts.isIdentifier(callee) && isHonoName(callee.text)) h = { router: newRouter(file, symbol, false), prefix: "" }
    } else if (ts.isIdentifier(base)) {
      const local = env?.get(base.text)
      if (local) h = local
      else {
        const d = project.resolveIdent(base, base.text)
        if (d?.init) {
          const scope = fileScope(d.file)
          const found = scope?.env.get(d.name)
          if (found) h = found
        }
      }
    } else if (ts.isPropertyAccessExpression(base)) {
      const d = project.resolveExpr(base)
      if (d?.init) h = fileScope(d.file)?.env.get(d.name) ?? null
    }
    if (!h) return null
    for (; i < calls.length; i++) {
      const c = calls[i]!
      if (c.ident) break
      h = applyCall(h, { name: c.name, args: c.args, node: c.node, nameNode: c.nameNode }, file, env)
    }
    return h
  }

  function walkStatements(stmts: readonly T.Statement[], env: Map<string, Handle>, file: string, symbol: string, ret: { h: Handle | null }) {
    for (const st of stmts) {
      if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (!ts.isIdentifier(d.name) || !d.initializer) continue
          const h = handleOfExpr(d.initializer, env, file, ts.isIdentifier(d.name) ? symbolFor(symbol, d.name.text) : symbol)
          if (h) env.set(d.name.text, h)
        }
      } else if (ts.isExpressionStatement(st)) {
        handleOfExpr(st.expression, env, file, symbol)
      } else if (ts.isReturnStatement(st) && st.expression) {
        ret.h = handleOfExpr(st.expression, env, file, symbol) ?? ret.h
      } else if (ts.isBlock(st)) {
        walkStatements(st.statements, env, file, symbol, ret)
      } else if (ts.isIfStatement(st)) {
        for (const branch of [st.thenStatement, st.elseStatement]) {
          if (!branch) continue
          if (ts.isBlock(branch)) walkStatements(branch.statements, env, file, symbol, ret)
          else walkStatements([branch], env, file, symbol, ret)
        }
      }
    }
  }
  const symbolFor = (scopeSymbol: string, varName: string) => (scopeSymbol === "" ? varName : scopeSymbol)

  function analyzeFn(fn: FnLike, file: string, symbol: string) {
    const hit = cache.get(fn)
    if (hit === "busy") return null
    if (hit) return hit
    cache.set(fn, "busy")
    fnDepth++
    const env = new Map<string, Handle>()
    for (const p of fn.parameters) {
      if (ts.isIdentifier(p.name) && p.type && /Hono/.test(p.type.getText())) env.set(p.name.text, { router: newRouter(file, symbol, true), prefix: "" })
    }
    const ret: { h: Handle | null } = { h: null }
    const body = (fn as T.FunctionLikeDeclaration).body
    if (body && ts.isBlock(body)) walkStatements(body.statements, env, file, symbol, ret)
    else if (body) ret.h = handleOfExpr(body, env, file, symbol)
    fnDepth--
    const res = { ret: ret.h, env }
    cache.set(fn, res)
    return res
  }

  function fileScope(file: string) {
    const sf = project.files.get(file)
    if (!sf) return null
    const hit = cache.get(sf)
    if (hit === "busy") return null
    if (hit) return hit
    cache.set(sf, "busy")
    const env = new Map<string, Handle>()
    const saved = fnDepth
    fnDepth = 0
    walkStatements(sf.statements, env, file, "", { h: null })
    fnDepth = saved
    const res = { ret: null, env }
    cache.set(sf, res)
    return res
  }

  // ---- find the scopes that create routers ----
  for (const [file, sf] of project.files) {
    if (ctx.expired()) break
    if (!/Hono\s*[<(]/.test(sf.text)) continue
    const scopes = new Set<T.Node>()
    ast.walk(sf, (n) => {
      if (!ts.isNewExpression(n)) return
      const callee = ast.unwrap(n.expression)
      if (!ts.isIdentifier(callee) || !isHonoName(callee.text)) return
      let cur: T.Node | undefined = n.parent
      while (cur && !ts.isSourceFile(cur) && !ts.isFunctionDeclaration(cur) && !ts.isArrowFunction(cur) && !ts.isFunctionExpression(cur) && !ts.isMethodDeclaration(cur)) cur = cur.parent
      if (cur) scopes.add(cur)
    })
    for (const scope of scopes) {
      if (ts.isSourceFile(scope)) fileScope(file)
      else {
        const fn = scope as FnLike
        analyzeFn(fn, file, fnName(fn))
      }
    }
  }

  function fnName(fn: FnLike): string {
    if (ts.isFunctionDeclaration(fn) && fn.name) return fn.name.text
    if (ts.isMethodDeclaration(fn) && ts.isIdentifier(fn.name)) return fn.name.text
    const p = fn.parent
    if (p && ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text
    return "anonymous"
  }

  // ---- flatten the mount trees from the entry routers ----
  interface ScopedUse { pattern: string | null; names: string[]; base: string }
  const items = new Map<string, CodeItem>()

  const matches = (u: ScopedUse, fullPath: string): boolean => {
    if (u.pattern === null || u.pattern === "*" || u.pattern === "/*") return true
    const relPath = fullPath.slice(u.base.length) || "/"
    const pat = u.pattern.startsWith("/") ? u.pattern : `/${u.pattern}`
    const pSegs = pat.split("/").filter(Boolean)
    const rSegs = relPath.split("/").filter(Boolean)
    for (let i = 0; i < pSegs.length; i++) {
      const p = pSegs[i]!
      if (p === "*") return true
      if (p.endsWith("*") && !p.startsWith(":")) { if (!(rSegs[i] ?? "").startsWith(p.slice(0, -1))) return false; return true }
      const r = rSegs[i]
      if (r === undefined) return false
      if (p.startsWith(":") || /^\{.*\}$/.test(p)) continue
      if (p !== r) return false
    }
    return pSegs.length === rSegs.length
  }

  function flatten(router: Router, mountPrefix: string, inherited: ScopedUse[], stack: Router[], isEntry: boolean) {
    if (stack.includes(router) || stack.length > 12) return
    const composition = router.ops.some((o) => o.type === "mount")
    const local: ScopedUse[] = []
    for (const op of router.ops) {
      if (op.type === "use") {
        const global = op.pattern === null || op.pattern === "*" || op.pattern === "/*"
        // global middleware of a composition root is cross-cutting noise on every card: not attributed to routes
        if (isEntry && composition && global) continue
        local.push({ pattern: op.pattern, names: op.names, base: mountPrefix })
      } else if (op.type === "mount") {
        flatten(op.child, joinPath(mountPrefix, op.prefix), [...inherited, ...local], [...stack, router], false)
      } else {
        const full = joinPath(mountPrefix, op.path)
        const mw = [...new Set([...inherited, ...local].filter((u) => matches(u, full)).flatMap((u) => u.names).concat(op.inline))]
        emit(op, full, mw)
      }
    }
  }

  function emit(op: RouteOp, fullPath: string, middleware: string[]) {
    const path = normalizePath(fullPath)
    const key = endpointKey(op.method, path)
    if (items.has(key)) return
    const details: StructureDetails = { method: op.method, path, middleware: middleware.slice(0, STRUCTURE_LIMITS.middleware) }
    const handlerFn = resolveHandler(op)
    const described = describe(op, path, handlerFn)
    if (described.inputs.length) details.inputs = described.inputs
    if (described.outputs.length) details.outputs = described.outputs
    items.set(key, {
      key, kind: "endpoint", name: `${op.method} ${path}`, method: op.method, path,
      evidence: [{ file: rel(op.file), line: ast.lineOf(op.nameNode), symbol: op.symbol || undefined }],
      confidence: "exact", origin: "extractor", details,
    })
    if (handlerFn) {
      const list = ctx.handlers.get(key) ?? []
      list.push({ fn: handlerFn.fn, file: handlerFn.file })
      ctx.handlers.set(key, list)
    }
  }

  function resolveHandler(op: RouteOp): HandlerRef | null {
    if (!op.handler) return null
    const fn = ast.fnOfExpr(op.handler)
    if (fn) return { fn, file: op.file }
    const e = ast.unwrap(op.handler)
    if (ts.isIdentifier(e)) {
      const d = project.resolveIdent(e, e.text)
      if (d?.fn) return { fn: d.fn, file: d.file }
    }
    // a handler factory: `serve('thumb')` where `serve` returns the handler function
    if (ts.isCallExpression(e) && ts.isIdentifier(ast.unwrap(e.expression))) {
      const callee = ast.unwrap(e.expression) as T.Identifier
      const d = project.resolveIdent(callee, callee.text)
      const returned = d?.fn ? returnedFn(d.fn) : undefined
      if (d && returned) return { fn: returned, file: d.file }
    }
    return null
  }

  /** The function a factory returns: an arrow with an expression body, or `return <fn>` in a block. */
  function returnedFn(factory: FnLike): FnLike | undefined {
    const body = (factory as T.FunctionLikeDeclaration).body
    if (!body) return undefined
    if (!ts.isBlock(body)) return ast.fnOfExpr(body)
    let found: FnLike | undefined
    for (const st of body.statements) {
      if (ts.isReturnStatement(st) && st.expression) found = ast.fnOfExpr(st.expression) ?? found
    }
    return found
  }

  // ---- inputs and outputs ----
  const PLACE_OF_VALIDATOR: Record<string, Place | undefined> = { json: "body", form: "body", query: "query", param: "params", header: "header" }
  const placeOfName = (name: string): Place | null => (/json|body/i.test(name) ? "body" : /query/i.test(name) ? "query" : /param/i.test(name) ? "params" : null)
  const REQ_PLACE = /\.req\.(param|query|json|parseBody)\(/

  function scanFn(fn: FnLike, file: string, depth: number, acc: { inputs: InputSpec[]; statuses: Set<number> }, top: boolean) {
    const first = fn.parameters[0]
    const ctxName = first && ts.isIdentifier(first.name) ? first.name.text : "c"
    const body = (fn as T.FunctionLikeDeclaration).body
    if (!body) return
    ast.walk(body, (n) => {
      if (!ts.isCallExpression(n)) return
      const callee = ast.unwrap(n.expression)
      const args = n.arguments
      if (ts.isIdentifier(callee)) {
        const name = callee.text
        const m = /^parse(Json|Body|Query|Params)$/.exec(name)
        const a0 = args[0] && ast.unwrap(args[0])
        if (m && a0 && ts.isIdentifier(a0) && a0.text === ctxName && args[1]) {
          acc.inputs.push({ place: m[1] === "Query" ? "query" : m[1] === "Params" ? "params" : "body", schema: args[1] })
        } else if (name === "parseData" && args.length >= 2 && args.slice(1).some((a) => REQ_PLACE.test(a.getText()))) {
          const t = args.slice(1).map((a) => REQ_PLACE.exec(a.getText())?.[1]).find(Boolean)
          acc.inputs.push({ place: t === "param" ? "params" : t === "query" ? "query" : "body", schema: args[0] })
        } else if (a0 && ts.isIdentifier(a0) && a0.text === ctxName && args.length >= 2 && !/^(set|get)$/.test(name)) {
          const place = placeOfName(name)
          const schemaArg = args[1] && ast.unwrap(args[1])
          if (place && schemaArg && (ts.isIdentifier(schemaArg) || ts.isPropertyAccessExpression(schemaArg))) acc.inputs.push({ place, schema: args[1] })
        } else if (depth < 1 && top) {
          const d = project.resolveIdent(callee, name)
          if (d?.fn && d.fn !== fn) scanFn(d.fn, d.file, depth + 1, { inputs: acc.inputs, statuses: new Set() }, true)
        }
      } else if (ts.isPropertyAccessExpression(callee)) {
        const name = callee.name.text
        // multipart or form bodies are read without a schema: the body exists but its fields are unknown
        if ((name === "formData" || name === "parseBody") && /\.req$/.test(callee.expression.getText())) acc.inputs.push({ place: "body", inexact: true })
        if (/^(safeParse|parse|parseAsync|safeParseAsync)$/.test(name) && args.some((a) => REQ_PLACE.test(a.getText()))) {
          const t = args.map((a) => REQ_PLACE.exec(a.getText())?.[1]).find(Boolean)
          acc.inputs.push({ place: t === "param" ? "params" : t === "query" ? "query" : "body", schema: callee.expression })
        }
        const recv = ast.unwrap(callee.expression)
        if (top && ts.isIdentifier(recv) && recv.text === ctxName) collectStatus(name, args, acc.statuses)
      }
    })
  }

  function numbersOf(node: T.Node | undefined): number[] {
    if (!node) return []
    const n = ast.unwrap(node)
    if (ts.isNumericLiteral(n)) return [Number(n.text)]
    if (ts.isConditionalExpression(n)) return [...numbersOf(n.whenTrue), ...numbersOf(n.whenFalse)]
    return []
  }
  function collectStatus(name: string, args: readonly T.Expression[], out: Set<number>) {
    if (name === "json" || name === "text" || name === "html" || name === "body") {
      if (args.length < 2) { out.add(200); return }
      for (const s of numbersOf(args[1])) out.add(s)
    } else if (name === "redirect") {
      const given = numbersOf(args[1])
      if (given.length) given.forEach((s) => out.add(s))
      else out.add(302)
    } else if (name === "notFound") out.add(404)
  }

  function describe(op: RouteOp, path: string, handlerFn: HandlerRef | null): { inputs: NonNullable<StructureDetails["inputs"]>; outputs: NonNullable<StructureDetails["outputs"]> } {
    const specs: InputSpec[] = []
    const acc = { inputs: specs, statuses: new Set<number>() }
    let outputs: NonNullable<StructureDetails["outputs"]> = []
    // OpenAPI route description
    if (op.openapi) {
      const request = ast.objectProp(op.openapi, "request")
      for (const [key, place] of [["body", "body"], ["query", "query"], ["params", "params"], ["headers", "header"]] as const) {
        const v = ast.objectProp(request, key)
        if (!v) continue
        if (key === "body") {
          const schema = contentSchema(v)
          if (schema) specs.push({ place, schema })
        } else specs.push({ place, schema: v })
      }
      const responses = ast.objectProp(op.openapi, "responses")
      const r = responses && ast.unwrap(responses)
      if (r && ts.isObjectLiteralExpression(r)) {
        for (const p of r.properties) {
          if (!ts.isPropertyAssignment(p)) continue
          const code = Number(ast.propKey(p.name))
          if (!Number.isInteger(code) || code < 100 || code > 599) continue
          const schema = contentSchema(p.initializer)
          const entry: NonNullable<StructureDetails["outputs"]>[number] = { status: code }
          if (schema) {
            const read = readZodFields(schema, op.file, ctx)
            if (read.schemaRef) entry.schemaRef = read.schemaRef
            if (read.fields?.length) entry.fields = read.fields
          }
          outputs.push(entry)
        }
      }
    }
    for (const arg of op.inlineArgs) {
      const c = ast.chainOf(arg)
      const first = c.calls[0]
      if (!first || !first.ident || c.calls.length !== 1) continue
      const target = project.constString(first.args[0])
      const place = target ? PLACE_OF_VALIDATOR[target] : undefined
      if (!place) continue
      if (first.name === "zValidator" && first.args[1]) specs.push({ place, schema: first.args[1] })
      else if (first.name === "validator") specs.push({ place, inexact: true })
    }
    if (handlerFn) scanFn(handlerFn.fn, handlerFn.file, 0, acc, true)
    if (outputs.length === 0 && acc.statuses.size > 0) outputs = [...acc.statuses].sort((a, b) => a - b).map((status) => ({ status }))

    // path params from the template, then the schemas
    const params = [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!)
    const byPlace = new Map<Place, NonNullable<StructureDetails["inputs"]>[number]>()
    if (params.length) byPlace.set("params", { in: "params", fields: params.map((name) => ({ name, type: "string" })) })
    for (const spec of specs) {
      const entry = byPlace.get(spec.place) ?? { in: spec.place }
      if (spec.inexact) {
        entry.inexact = true
        byPlace.set(spec.place, entry)
        continue
      }
      if (!spec.schema) continue
      const read = readZodFields(spec.schema, op.file, ctx)
      if (read.schemaRef && !entry.schemaRef) entry.schemaRef = read.schemaRef
      if (read.fields) entry.fields = read.fields
      else if (read.scalar && spec.place === "params" && entry.fields?.length === 1) entry.fields = [{ ...entry.fields[0]!, type: read.scalar }]
      if (read.inexact) entry.inexact = true
      byPlace.set(spec.place, entry)
    }
    const order: Place[] = ["params", "query", "body", "header"]
    return { inputs: order.flatMap((p) => (byPlace.has(p) ? [byPlace.get(p)!] : [])).slice(0, STRUCTURE_LIMITS.inputs), outputs: outputs.sort((a, b) => a.status - b.status).slice(0, STRUCTURE_LIMITS.outputs) }
  }

  /** `{ content: { 'application/json': { schema } } }` -> schema */
  function contentSchema(v: T.Node): T.Expression | undefined {
    const content = ast.objectProp(v, "content")
    const c = content && ast.unwrap(content)
    if (!c || !ts.isObjectLiteralExpression(c)) return undefined
    for (const p of c.properties) {
      if (ts.isPropertyAssignment(p)) {
        const schema = ast.objectProp(p.initializer, "schema")
        if (schema) return schema
      }
    }
    return undefined
  }

  // entries: routers not mounted anywhere
  for (const router of routers) {
    if (ctx.expired()) break
    if (router.mounted) continue
    const composition = router.ops.some((o) => o.type === "mount")
    const hasRoutes = router.ops.some((o) => o.type === "route")
    if (router.isFn && !composition && hasRoutes) ctx.warn(`${rel(router.file)}: unmounted router "${router.symbol}" (reported with its own paths)`)
    flatten(router, "", [], [], true)
  }
  return [...items.values()]
}

/** Public contract entry point. */
export function extractHonoEndpoints(ctx: ExtractCtx): CodeItem[] {
  return extractHono(ctx)
}

function joinPath(a: string, b: string): string {
  if (!a) return b
  if (!b || b === "/") return a
  return `${a.replace(/\/+$/, "")}/${b.replace(/^\/+/, "")}`
}

export type { Field }
