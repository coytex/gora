/**
 * The Node server frameworks other than Hono, read statically: Next.js (app router `route.ts`, `pages/api`), Fastify and Express
 * (and Koa-style routers: `.get/.post/...`, `.route(...)`, prefixes through `.use(prefix, router)` / `.register(plugin, { prefix })`),
 * NestJS controllers, tRPC routers and socket.io events. Routers are found by what they do, not by what they are called; nothing is run.
 */
import type * as T from "typescript"
import { relative } from "node:path"
import {
  endpointKey, normalizePath, queueKey, STRUCTURE_LIMITS,
  type CodeItem, type HttpMethod, type StructureDetails,
} from "../../../../shared/structure"
import type { ExtractCtx, FnLike, HandlerRef } from "./types"
import { reconstructDispatch } from "./dispatcher"
import { toPosix } from "./walk"

export interface NodeHttpResult { endpoints: CodeItem[]; events: CodeItem[]; stacks: string[] }

const METHODS = ["get", "post", "put", "patch", "delete", "head", "options"] as const
const METHOD_SET = new Set<string>(METHODS)
const HTTP = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"])
const FRAMEWORK_IMPORT = /(?:from\s+|require\(\s*|import\(\s*)['"](express|fastify|@fastify\/[\w-]+|koa-router|@koa\/router|restify|polka)['"]|\bFastify(?:Instance|PluginAsync|PluginCallback|Request)\b/
const SOCKET_IMPORT = /['"]socket\.io['"]/
const LIFECYCLE_EVENTS = new Set(["connection", "connect", "disconnect", "disconnecting", "connect_error", "error", "close", "ping", "pong", "newListener", "removeListener", "reconnect"])

const joinPath = (a: string, b: string): string => {
  if (!a) return b
  if (!b || b === "/") return a
  return `${a.replace(/\/+$/, "")}/${b.replace(/^\/+/, "")}`
}

const paramFields = (path: string) => [...path.matchAll(/\{([^}]+)\}/g)].map((m) => ({ name: m[1]!.replace(/^\.\.\./, ""), type: "string" }))

export function extractNodeHttp(ctx: ExtractCtx): NodeHttpResult {
  const { ts, ast, project } = ctx
  const rel = (file: string) => toPosix(relative(ctx.root, file))
  const endpoints = new Map<string, CodeItem>()
  const events = new Map<string, CodeItem>()
  const stacks = new Set<string>()

  /** Routes with a wildcard tail (`[...slug]`, `*`): usually one hand-written dispatcher behind them, read after the framework routes. */
  interface CatchAll { key: string; method: HttpMethod; path: string; file: string; node: T.Node; stack: string; handler: HandlerRef | null }
  const catchAlls: CatchAll[] = []
  const isCatchAll = (path: string) => /\{\.\.\./.test(path) || /\*$/.test(path)

  const addEndpoint = (stack: string, method: HttpMethod, rawPath: string, file: string, node: T.Node, symbol: string | undefined, middleware: string[], handler: HandlerRef | null, extra?: Partial<StructureDetails>) => {
    const path = normalizePath(rawPath)
    const key = endpointKey(method, path)
    if (endpoints.has(key)) return
    const details: StructureDetails = { method, path, middleware: middleware.slice(0, STRUCTURE_LIMITS.middleware), ...extra }
    const params = paramFields(path)
    if (params.length) details.inputs = [{ in: "params" as const, fields: params }, ...(details.inputs ?? [])].slice(0, STRUCTURE_LIMITS.inputs) as NonNullable<StructureDetails["inputs"]>
    endpoints.set(key, {
      key, kind: "endpoint", name: `${method} ${path}`, method, path,
      evidence: [{ file: rel(file), line: ast.lineOf(node), ...(symbol ? { symbol } : {}) }],
      confidence: "exact", origin: "extractor", details,
    })
    stacks.add(stack)
    if (isCatchAll(path)) catchAlls.push({ key, method, path, file, node, stack, handler })
    // a catch-all route is a dispatcher: its handler reaches everything, so linking it to the tables it can touch would be noise
    if (handler && !isCatchAll(path)) {
      const list = ctx.handlers.get(key) ?? []
      list.push(handler)
      ctx.handlers.set(key, list)
    }
  }

  const fnLikeOf = (node: T.Node | undefined): FnLike | undefined => {
    if (!node) return undefined
    const n = ast.unwrap(node)
    return ts.isArrowFunction(n) || ts.isFunctionExpression(n) ? n : undefined
  }
  const middlewareNames = (args: readonly T.Expression[]): string[] => {
    const out: string[] = []
    for (const a of args) {
      const n = ast.unwrap(a)
      if (ts.isIdentifier(n)) out.push(n.text)
      else if (ts.isCallExpression(n)) {
        const callee = ast.unwrap(n.expression)
        if (ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee)) out.push(callee.getText().slice(0, 80))
      }
    }
    return out
  }
  const handlerOf = (expr: T.Expression | undefined, file: string): HandlerRef | null => {
    if (!expr) return null
    const fn = fnLikeOf(expr)
    if (fn) return { fn, file }
    const e = ast.unwrap(expr)
    if (ts.isIdentifier(e)) {
      const d = project.resolveIdent(e, e.text)
      if (d?.fn) return { fn: d.fn, file: d.file }
    }
    if (ts.isPropertyAccessExpression(e)) {
      const m = project.memberDecl(e)
      if (m?.fn) return { fn: m.fn, file: m.file }
    }
    return null
  }

  // ---------------- Next.js ----------------
  const nextDirs = ctx.packageJsons
    .filter((p) => ["dependencies", "devDependencies", "peerDependencies"].some((k) => (p.json[k] as Record<string, unknown> | undefined)?.next !== undefined))
    .map((p) => p.dir)
  const underNext = (file: string) => nextDirs.some((d) => file === d || file.startsWith(`${d}/`))
  const nextSegments = (segs: string[]): string[] | null => {
    const out: string[] = []
    for (const raw of segs) {
      if (/^\(.*\)$/.test(raw) || raw.startsWith("@")) continue // route groups and parallel slots are not part of the URL
      if (raw.startsWith("(")) return null // intercepting routes
      const optional = /^\[\[(\.\.\.[^\]]+)\]\]$/.exec(raw)
      out.push(optional ? `[${optional[1]}]` : raw)
    }
    return out
  }
  const nextRoute = (file: string, sf: T.SourceFile): void => {
    const r = rel(file)
    const app = /(?:^|\/)app\/((?:.*\/)?)route\.(?:[mc]?[jt]sx?)$/.exec(r)
    const pages = /(?:^|\/)pages\/(api\/.*)\.(?:[mc]?[jt]sx?)$/.exec(r)
    if (!app && !pages) return
    if (!underNext(file)) return
    if (app) {
      const segs = nextSegments(app[1]!.split("/").filter(Boolean))
      if (!segs) return
      const path = `/${segs.join("/")}`
      const exported = new Map<string, T.Node>()
      for (const st of sf.statements) {
        const mods = ts.canHaveModifiers(st) ? ts.getModifiers(st) : undefined
        const isExport = mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
        if (isExport && ts.isFunctionDeclaration(st) && st.name) exported.set(st.name.text, st.name)
        else if (isExport && ts.isVariableStatement(st)) {
          for (const d of st.declarationList.declarations) {
            if (ts.isIdentifier(d.name)) exported.set(d.name.text, d.name)
            else if (ts.isObjectBindingPattern(d.name)) for (const el of d.name.elements) if (ts.isIdentifier(el.name)) exported.set(el.name.text, el.name)
          }
        } else if (ts.isExportDeclaration(st) && st.exportClause && ts.isNamedExports(st.exportClause)) {
          for (const el of st.exportClause.elements) exported.set(el.name.text, el.name)
        }
      }
      for (const [name, node] of exported) {
        if (!HTTP.has(name)) continue
        const d = project.findExported(file, name)
        const initId = d?.init && ast.unwrap(d.init)
        const fn = d?.fn ?? (initId && ts.isIdentifier(initId) ? project.resolveIdent(initId, initId.text)?.fn : undefined)
        // `export const POST = notAllowed`: a stub that only answers 405 is not an endpoint
        if (fn && fn.getText().length < 500 && /\b405\b/.test(fn.getText())) continue
        addEndpoint("next", name as HttpMethod, path, file, node, name, [], fn ? { fn, file: d!.file } : null)
      }
      return
    }
    const segs = nextSegments(pages![1]!.split("/").filter(Boolean))
    if (!segs) return
    if (segs[segs.length - 1] === "index") segs.pop()
    const path = `/${segs.join("/")}`
    let handlerName: T.Node = sf
    let fn: FnLike | undefined
    for (const st of sf.statements) {
      if (ts.isFunctionDeclaration(st) && st.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) { handlerName = st; fn = st }
      else if (ts.isExportAssignment(st)) {
        handlerName = st
        fn = fnLikeOf(st.expression)
        if (!fn && ts.isIdentifier(ast.unwrap(st.expression))) { const d = project.resolveIdent(st, (ast.unwrap(st.expression) as T.Identifier).text); fn = d?.fn }
      }
    }
    if (handlerName === sf) return
    const methods = new Set<string>()
    for (const m of sf.text.matchAll(/(?:req(?:uest)?\.method\s*(?:===|==|!==|!=)\s*|case\s+)['"]([A-Z]+)['"]/g)) if (HTTP.has(m[1]!)) methods.add(m[1]!)
    for (const method of methods.size ? methods : new Set(["GET"])) addEndpoint("next", method as HttpMethod, path, file, handlerName, undefined, [], fn ? { fn, file } : null)
  }

  // ---------------- Express, Fastify and Koa-style routers ----------------
  interface RouteOp { type: "route"; method: HttpMethod; path: string; file: string; node: T.Node; middleware: string[]; handler: HandlerRef | null; stack: string; all: boolean }
  interface MountOp { type: "mount"; prefix: string; child: string }
  type Op = RouteOp | MountOp
  const scopes = new Map<string, { ops: Op[]; symbol: string }>()
  const mounted = new Set<string>()
  const scopeOf = (id: string, symbol: string) => {
    let s = scopes.get(id)
    if (!s) { s = { ops: [], symbol }; scopes.set(id, s) }
    else if (!s.symbol && symbol) s.symbol = symbol
    return s
  }
  const isFnLike = (n: T.Node): n is FnLike => ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isMethodDeclaration(n)
  const fnId = (file: string, fn: T.Node) => `${toPosix(file)}@${fn.pos}`
  const fnSymbol = (fn: T.Node): string => {
    if ((ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) && fn.name && ts.isIdentifier(fn.name)) return fn.name.text
    const p = fn.parent
    return p && ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) ? p.name.text : ""
  }
  type LocalDecl = { kind: "param"; fn: FnLike } | { kind: "var"; decl: T.VariableDeclaration } | null
  /** Where an identifier is declared, looking outwards from it: a parameter of a function, or a variable of a block or of the file. */
  const localDecl = (id: T.Identifier): LocalDecl => {
    for (let cur: T.Node | undefined = id.parent; cur; cur = cur.parent) {
      if (isFnLike(cur) && cur.parameters.some((p) => ts.isIdentifier(p.name) && p.name.text === id.text)) return { kind: "param", fn: cur }
      if (ts.isBlock(cur) || ts.isSourceFile(cur) || ts.isModuleBlock(cur)) {
        for (const st of cur.statements) {
          if (!ts.isVariableStatement(st)) continue
          for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.name.text === id.text) return { kind: "var", decl: d }
        }
      }
    }
    return null
  }
  const varId = (file: string, decl: T.Node) => `${toPosix(file)}#v${decl.pos}`
  const rootIdent = (expr: T.Node): T.Identifier | null => {
    let e = ast.unwrap(expr)
    while (ts.isPropertyAccessExpression(e) || ts.isCallExpression(e)) e = ast.unwrap(e.expression)
    return ts.isIdentifier(e) ? e : null
  }
  /** The router scope an expression stands for: its own variable, the plugin function it is a parameter of, or (imported) the variable of another file. */
  const scopeOfExpr = (expr: T.Node, file: string): string | null => {
    const id = rootIdent(expr)
    if (!id) return null
    const ld = localDecl(id)
    if (ld?.kind === "param") { const key = fnId(file, ld.fn); scopeOf(key, id.text); return key }
    if (ld?.kind === "var") { const key = varId(file, ld.decl); scopeOf(key, id.text); return key }
    const d = project.resolveIdent(id, id.text)
    const decl = d?.init?.parent
    if (d && decl && ts.isVariableDeclaration(decl)) { const key = varId(d.file, decl); scopeOf(key, d.name); return key }
    return null
  }
  /** The scope a call sits in: the router it is called on; failing that its nearest function, or (at the top of the file) the receiver variable. */
  const scopeOfCall = (call: T.CallExpression, file: string, recv: string, receiver?: T.Node): string => {
    const own = receiver ? scopeOfExpr(receiver, file) : null
    if (own) return own
    for (let cur: T.Node | undefined = call.parent; cur; cur = cur.parent) {
      if (isFnLike(cur)) { const id = fnId(file, cur); scopeOf(id, fnSymbol(cur)); return id }
    }
    const id = `${toPosix(file)}#${recv}`
    scopeOf(id, recv)
    return id
  }
  const recvRoot = (expr: T.Node): string => {
    let e = ast.unwrap(expr)
    while (ts.isPropertyAccessExpression(e) || ts.isCallExpression(e)) e = ast.unwrap(ts.isCallExpression(e) ? e.expression : e.expression)
    return ts.isIdentifier(e) ? e.text : e.kind === ts.SyntaxKind.ThisKeyword ? "this" : "?"
  }
  const defaultFnOf = (file: string): FnLike | null => {
    const sf = project.files.get(toPosix(file))
    if (!sf) return null
    for (const st of sf.statements) {
      if (ts.isFunctionDeclaration(st) && st.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) return st
      if (ts.isExportAssignment(st)) return fnLikeOf(st.expression) ?? firstFnArg(st.expression) ?? null
    }
    return null
  }
  const firstFnArg = (expr: T.Node): FnLike | undefined => {
    const e = ast.unwrap(expr)
    if (!ts.isCallExpression(e)) return undefined
    for (const a of e.arguments) { const f = fnLikeOf(a); if (f) return f }
    return undefined
  }
  /** The scope id of a declaration that is mounted: a plugin function (also one wrapped in a call), a router variable. */
  const scopeOfDecl = (d: { file: string; name: string; fn?: FnLike; init?: T.Expression }, isCall: boolean): string | null => {
    const wrapped = d.fn ?? (d.init ? firstFnArg(d.init) : undefined)
    if (wrapped) return fnId(d.file, wrapped)
    if (isCall && d.init === undefined) return null
    const decl = d.init?.parent
    return decl && ts.isVariableDeclaration(decl) ? varId(d.file, decl) : `${toPosix(d.file)}#${d.name}`
  }
  /** `require("./routes")` / `require("./routes").admin`: the router or plugin another file exports. */
  const scopeOfRequire = (rq: { spec: string; prop?: string }, file: string): string | null => {
    const target = project.resolveImport(file, rq.spec)
    if (!target) return null
    const d = rq.prop ? project.findExported(target, rq.prop) : project.defaultExport(target)
    return d ? scopeOfDecl(d, false) : null
  }
  /** The scope id of what is mounted: a plugin function, a router variable or a factory call. */
  const childScope = (expr: T.Node, file: string): string | null => {
    const e = ast.unwrap(expr)
    const fn = fnLikeOf(e)
    if (fn) { const id = fnId(file, fn); scopeOf(id, fnSymbol(fn)); return id }
    // import("./routes") for a Fastify plugin
    if (ts.isCallExpression(e) && e.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const spec = ast.stringOf(e.arguments[0])
      const target = spec ? project.resolveImport(file, spec) : null
      const f = target ? defaultFnOf(target) : null
      return f && target ? fnId(target, f) : null
    }
    const rq = project.requireOf(e as T.Expression)
    if (rq) return scopeOfRequire(rq, file)
    // a router variable or plugin function declared in the same file (also inside a function)
    if (ts.isIdentifier(e)) {
      const ld = localDecl(e)
      if (ld?.kind === "param") { const key = fnId(file, ld.fn); scopeOf(key, e.text); return key }
      if (ld?.kind === "var") {
        const init = ld.decl.initializer
        const f = init ? fnLikeOf(init) : undefined
        if (f) { const key = fnId(file, f); scopeOf(key, fnSymbol(f)); return key }
        const viaRequire = init ? project.requireOf(init) : null
        if (viaRequire) return scopeOfRequire(viaRequire, file)
        const key = varId(file, ld.decl)
        scopeOf(key, e.text)
        return key
      }
    }
    const callee = ts.isCallExpression(e) ? ast.unwrap(e.expression) : e
    if (!ts.isIdentifier(callee) && !ts.isPropertyAccessExpression(callee)) return null
    const d = project.resolveExpr(callee)
    return d ? scopeOfDecl(d, ts.isCallExpression(e)) : null
  }
  const pathArg = (node: T.Node | undefined): string | null => {
    const v = project.constString(node)
    return v !== null && (v === "" || v.startsWith("/") || v === "*") ? v : null
  }
  const expandMethods = (value: T.Node | undefined): string[] => {
    if (!value) return []
    const v = ast.unwrap(value)
    const list = ts.isArrayLiteralExpression(v) ? v.elements.map((x) => project.constString(x)) : [project.constString(v)]
    return list.filter((x): x is string => x !== null).map((x) => x.toUpperCase())
  }

  const routerDone = new Set<string>()
  /** A Fastify plugin written without importing the framework (plain JavaScript: `module.exports = async (app) => { app.get(...) }`) is read once something registers it. */
  const routerFileOnce = (file: string): void => {
    const f = toPosix(file)
    const sf = project.files.get(f)
    if (!sf || routerDone.has(f)) return
    routerDone.add(f)
    routerFile(f, sf)
  }
  const routerFile = (file: string, sf: T.SourceFile): void => {
    const stack = /fastify/i.test(sf.text) ? "fastify" : "express"
    ast.walk(sf, (n) => {
      // `return router` of a factory: what the function returns is what it mounts
      if (ts.isReturnStatement(n) && n.expression) {
        const id = ast.unwrap(n.expression)
        const ld = ts.isIdentifier(id) ? localDecl(id) : null
        if (ld?.kind !== "var") return
        for (let cur: T.Node | undefined = n.parent; cur; cur = cur.parent) {
          if (!isFnLike(cur)) continue
          const parent = fnId(file, cur), child = varId(file, ld.decl)
          scopeOf(child, (id as T.Identifier).text)
          mounted.add(child)
          scopeOf(parent, fnSymbol(cur)).ops.push({ type: "mount", prefix: "", child })
          break
        }
        return
      }
      if (!ts.isCallExpression(n)) return
      const callee = ast.unwrap(n.expression)
      // `registerUsers(router)`: a helper that registers routes on the router it is given
      if (ts.isIdentifier(callee)) {
        for (const arg of n.arguments) {
          const a = ast.unwrap(arg)
          if (!ts.isIdentifier(a)) continue
          const parent = scopeOfExpr(a, file)
          const d = parent ? project.resolveIdent(callee, callee.text) : null
          if (!parent || !d?.fn || d.fn.parameters.length === 0) continue
          const child = fnId(d.file, d.fn)
          if (child === parent) break
          scopeOf(child, d.name)
          mounted.add(child)
          scopes.get(parent)!.ops.push({ type: "mount", prefix: "", child })
          break
        }
        return
      }
      if (!ts.isPropertyAccessExpression(callee)) return
      const name = callee.name.text
      const recv = callee.expression
      if (METHOD_SET.has(name) || name === "all") {
        let path: string | null = null
        let routeRecv: T.Node = recv
        const args = [...n.arguments]
        // app.route("/x").get(h).post(h): walk down the chain to the route(...) call
        let probe = ast.unwrap(recv)
        let chained = false
        while (ts.isCallExpression(probe) && ts.isPropertyAccessExpression(ast.unwrap(probe.expression))) {
          const pc = ast.unwrap(probe.expression) as T.PropertyAccessExpression
          if (pc.name.text === "route") { path = pathArg(probe.arguments[0]); routeRecv = pc.expression; chained = true; break }
          if (!METHOD_SET.has(pc.name.text) && pc.name.text !== "all") break
          probe = ast.unwrap(pc.expression)
        }
        if (!chained) path = pathArg(args[0])
        if (path === null) return
        const rest = chained ? args : args.slice(1)
        const scope = scopeOfCall(n, file, recvRoot(routeRecv), routeRecv)
        const handler = rest.length ? rest[rest.length - 1]! : undefined
        const methods: HttpMethod[] = name === "all" ? ["GET"] : [name.toUpperCase() as HttpMethod]
        for (const method of methods) scopes.get(scope)!.ops.push({ type: "route", method, path, file, node: callee.name, middleware: middlewareNames(rest.slice(0, -1)), handler: handlerOf(handler, file), stack, all: name === "all" })
        return
      }
      if (name === "route" && n.arguments[0] && ts.isObjectLiteralExpression(ast.unwrap(n.arguments[0]))) {
        // fastify.route({ method, url, handler })
        const cfg = n.arguments[0]
        const path = pathArg(ast.objectProp(cfg, "url") ?? ast.objectProp(cfg, "path"))
        const methods = expandMethods(ast.objectProp(cfg, "method")).filter((m) => HTTP.has(m))
        if (path === null || methods.length === 0) return
        const scope = scopeOfCall(n, file, recvRoot(recv), recv)
        const pre = ast.objectProp(cfg, "preHandler") ?? ast.objectProp(cfg, "preValidation") ?? ast.objectProp(cfg, "onRequest")
        const mw = pre ? (ts.isArrayLiteralExpression(ast.unwrap(pre)) ? middlewareNames([...(ast.unwrap(pre) as T.ArrayLiteralExpression).elements]) : middlewareNames([pre])) : []
        for (const method of methods) scopes.get(scope)!.ops.push({ type: "route", method: method as HttpMethod, path, file, node: callee.name, middleware: mw, handler: handlerOf(ast.objectProp(cfg, "handler"), file), stack, all: false })
        return
      }
      if (name === "use" || name === "register") {
        const args = [...n.arguments]
        let prefix = ""
        let children = args
        if (name === "use") {
          const p = pathArg(args[0])
          if (p !== null) { prefix = p; children = args.slice(1) }
        } else {
          prefix = project.constString(ast.objectProp(args[1], "prefix")) ?? ""
          children = args.slice(0, 1)
        }
        let scope: string | null = null
        for (const c of children) {
          const child = childScope(c, file)
          if (!child) continue
          scope ??= scopeOfCall(n, file, recvRoot(recv), recv)
          if (child === scope) continue
          scopeOf(child, "")
          mounted.add(child)
          scopes.get(scope)!.ops.push({ type: "mount", prefix, child })
          if (name === "register") { const at = child.search(/[@#]/); if (at > 0) routerFileOnce(child.slice(0, at)) }
        }
      }
    })
  }

  function flatten(id: string, prefix: string, stack: string[]): void {
    if (stack.includes(id) || stack.length > 12) return
    const scope = scopes.get(id)
    if (!scope) return
    for (const op of scope.ops) {
      if (op.type === "mount") { flatten(op.child, joinPath(prefix, op.prefix), [...stack, id]); continue }
      if (op.all) ctx.warn(`${rel(op.file)}:${ast.lineOf(op.node)}: .all("${op.path}") recorded as GET only`)
      addEndpoint(op.stack, op.method, joinPath(prefix, op.path), op.file, op.node, scope.symbol || undefined, op.middleware, op.handler)
    }
  }

  // ---------------- NestJS ----------------
  const nestFile = (file: string, sf: T.SourceFile, globalPrefix: string): void => {
    const decoratorsOf = (node: T.Node): readonly T.Decorator[] => (ts.canHaveDecorators(node) ? ts.getDecorators(node) ?? [] : [])
    const decorator = (node: T.Node, names: ReadonlySet<string>): { name: string; args: readonly T.Expression[] } | null => {
      for (const d of decoratorsOf(node)) {
        const e = d.expression
        if (ts.isCallExpression(e) && ts.isIdentifier(e.expression) && names.has(e.expression.text)) return { name: e.expression.text, args: e.arguments }
        if (ts.isIdentifier(e) && names.has(e.text)) return { name: e.text, args: [] }
      }
      return null
    }
    const VERBS = new Set(["Get", "Post", "Put", "Patch", "Delete", "Head", "Options", "All"])
    for (const st of sf.statements) {
      if (!ts.isClassDeclaration(st)) continue
      const ctl = decorator(st, new Set(["Controller"]))
      if (!ctl) continue
      const first = ctl.args[0]
      const base = project.constString(first) ?? project.constString(first ? ast.objectProp(first, "path") : undefined) ?? ""
      for (const member of st.members) {
        if (!ts.isMethodDeclaration(member)) continue
        const verb = decorator(member, VERBS)
        if (!verb) continue
        const sub = project.constString(verb.args[0]) ?? ""
        const full = joinPath(joinPath(globalPrefix, base.startsWith("/") || !base ? base : `/${base}`), sub.startsWith("/") || !sub ? sub : `/${sub}`) || "/"
        const extra: Partial<StructureDetails> = {}
        for (const p of member.parameters) {
          const body = decorator(p, new Set(["Body"]))
          if (body && p.type) extra.inputs = [...(extra.inputs ?? []), { in: "body", schemaRef: p.type.getText().slice(0, 200) }]
        }
        const method = (verb.name === "All" ? "GET" : verb.name.toUpperCase()) as HttpMethod
        const guards = decorator(member, new Set(["UseGuards"]))?.args.map((a) => a.getText().slice(0, 80)) ?? []
        addEndpoint("nestjs", method, full.startsWith("/") ? full : `/${full}`, file, member.name, st.name?.text, guards, { fn: member, file }, extra)
      }
    }
  }

  // ---------------- tRPC ----------------
  const trpcFile = (file: string, sf: T.SourceFile): void => {
    interface Member { key: string; value: T.Node }
    interface TRouter { id: string; members: Member[]; node: T.Node }
    const routers = new Map<string, TRouter>()
    const idOf = (n: T.Node) => `${toPosix(file)}@${n.pos}`
    ast.walk(sf, (n) => {
      if (!ts.isCallExpression(n)) return
      const callee = ast.unwrap(n.expression)
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : ""
      if (!/^(router|createTRPCRouter|createRouter|mergeRouters)$/.test(name) || name === "mergeRouters") return
      const obj = n.arguments[0] && ast.unwrap(n.arguments[0])
      if (!obj || !ts.isObjectLiteralExpression(obj)) return
      const members: Member[] = []
      for (const p of obj.properties) {
        if (ts.isPropertyAssignment(p)) { const k = ast.propKey(p.name); if (k) members.push({ key: k, value: p.initializer }) }
        else if (ts.isShorthandPropertyAssignment(p)) members.push({ key: p.name.text, value: p.name })
      }
      routers.set(idOf(n), { id: idOf(n), members, node: n })
    })
    if (routers.size === 0) return
    const routerOfValue = (v: T.Node): TRouter | null => {
      const e = ast.unwrap(v)
      if (routers.has(idOf(e))) return routers.get(idOf(e))!
      if (ts.isIdentifier(e)) {
        const d = project.resolveIdent(e, e.text)
        if (d?.init && toPosix(d.file) === toPosix(file)) return routers.get(idOf(ast.unwrap(d.init))) ?? null
      }
      return null
    }
    const child = new Set<string>()
    for (const r of routers.values()) for (const m of r.members) { const c = routerOfValue(m.value); if (c) child.add(c.id) }
    const emit = (r: TRouter, prefix: string, depth: number) => {
      if (depth > 6) return
      for (const m of r.members) {
        const c = routerOfValue(m.value)
        if (c) { emit(c, prefix ? `${prefix}.${m.key}` : m.key, depth + 1); continue }
        const chain = ast.chainOf(m.value)
        const last = chain.calls[chain.calls.length - 1]
        if (!last || !["query", "mutation", "subscription"].includes(last.name)) continue
        const proc = prefix ? `${prefix}.${m.key}` : m.key
        const method: HttpMethod = last.name === "query" ? "GET" : "POST"
        const mw = chain.calls.filter((c) => c.name === "use").flatMap((c) => middlewareNames(c.args))
        const input = chain.calls.find((c) => c.name === "input")
        addEndpoint("trpc", method, `/trpc/${proc}`, file, m.value, proc, mw, handlerOf(last.args[last.args.length - 1], file), input?.args[0] ? { inputs: [{ in: method === "GET" ? "query" : "body", schemaRef: input.args[0].getText().replace(/\s+/g, " ").slice(0, 200) }] } : undefined)
      }
    }
    for (const r of routers.values()) if (!child.has(r.id)) emit(r, "", 0)
  }

  // ---------------- socket.io ----------------
  const socketFile = (file: string, sf: T.SourceFile): void => {
    ast.walk(sf, (n) => {
      if (!ts.isCallExpression(n)) return
      const callee = ast.unwrap(n.expression)
      if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "on") return
      const event = ast.stringOf(n.arguments[0])
      if (!event || LIFECYCLE_EVENTS.has(event)) return
      const root = recvRoot(callee.expression)
      if (!/^(io|sockets?|sock|nsp|namespace|ioServer|socketServer|client)$/i.test(root) && !/socket/i.test(root)) return
      const key = queueKey(`socket ${event}`)
      if (events.has(key)) return
      events.set(key, {
        key, kind: "queue", name: `socket: ${event}`.slice(0, STRUCTURE_LIMITS.name), evidence: [{ file: rel(file), line: ast.lineOf(n) }],
        confidence: "exact", origin: "extractor", details: { queueKind: "event" },
      })
      stacks.add("socket.io")
    })
  }

  // ---- run ----
  let globalPrefix = ""
  for (const sf of project.files.values()) {
    const m = /setGlobalPrefix\(\s*['"`]([^'"`]*)['"`]/.exec(sf.text)
    if (m) { globalPrefix = m[1]!.startsWith("/") ? m[1]! : `/${m[1]}`; break }
  }
  const hasTrpc = [...project.files.values()].some((sf) => sf.text.includes("@trpc/server") || sf.text.includes("initTRPC"))
  for (const [file, sf] of project.files) {
    if (ctx.expired()) break
    const text = sf.text
    if (/route|api/.test(file)) nextRoute(file, sf)
    if (FRAMEWORK_IMPORT.test(text)) { routerDone.add(toPosix(file)); routerFile(file, sf) }
    if (text.includes("@Controller")) nestFile(file, sf, globalPrefix)
    if (hasTrpc && /\b(?:router|createTRPCRouter|createRouter)\s*\(\s*\{/.test(text)) trpcFile(file, sf)
    if (SOCKET_IMPORT.test(text) || /\bio\.on\(|new\s+Server\(/.test(text)) socketFile(file, sf)
  }
  for (const [id, scope] of scopes) {
    if (ctx.expired()) break
    if (mounted.has(id)) continue
    flatten(id, "", [])
    void scope
  }
  // ---- catch-all routes: read the dispatcher behind them, or keep the catch-all and say so ----
  const groups = new Map<string, CatchAll[]>()
  for (const c of catchAlls) {
    const k = `${c.stack}|${c.path}|${c.file}`
    groups.set(k, [...(groups.get(k) ?? []), c])
  }
  let anyMethod = 0
  for (const list of groups.values()) {
    if (ctx.expired()) break
    const first = list[0]!
    const base = first.path.replace(/\/?(?:\{\.\.\.[^}]*\}|\*)$/, "")
    const byFn = new Map<FnLike, { file: string; methods: string[] }>()
    for (const c of list) {
      if (!c.handler) continue
      const hit = byFn.get(c.handler.fn) ?? { file: c.handler.file, methods: [] }
      hit.methods.push(c.method)
      byFn.set(c.handler.fn, hit)
    }
    const allowed = list.map((c) => c.method as string)
    const entries = [...byFn].map(([fn, v]) => ({ fn, file: v.file, methods: v.methods.length === 1 ? v.methods : null, allowed }))
    let read: ReturnType<typeof reconstructDispatch> | null = null
    try { read = entries.length ? reconstructDispatch(ctx, { entries, base }) : null } catch (error) { ctx.warn(`${rel(first.file)}: dispatcher not read (${error instanceof Error ? error.message : String(error)})`) }
    if (read && read.routes.length > 0) {
      for (const c of list) endpoints.delete(c.key)
      for (const r of read.routes) {
        addEndpoint(first.stack, r.method as HttpMethod, r.path, r.file, r.node, r.symbol, [], r.handler)
        const made = endpoints.get(endpointKey(r.method as HttpMethod, normalizePath(r.path)))
        if (r.inexact && made?.evidence[0]?.file === rel(r.file)) { made.confidence = "likely"; made.details = { ...made.details, confidence: 0.6 } }
      }
      anyMethod += read.anyMethod
    } else {
      ctx.warn(`${rel(first.file)}:${ast.lineOf(first.node)}: ${first.path} is one catch-all handler and its routes are built at run time, they could not be read`)
    }
  }
  if (anyMethod > 0) ctx.warn(`${anyMethod} route${anyMethod === 1 ? "" : "s"} read from a catch-all handler never look at the HTTP method and are recorded as GET`)
  return { endpoints: [...endpoints.values()], events: [...events.values()], stacks: [...stacks] }
}

