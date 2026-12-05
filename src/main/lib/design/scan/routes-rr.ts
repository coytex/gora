/**
 * react-router routes: object route arrays (createBrowserRouter & co, useRoutes), JSX trees (<Routes>, createRoutesFromElements) and
 * the v7 framework config (@react-router/dev/routes). A route is a screen when it is a leaf or an index route; layouts are not emitted.
 * Read-only over the ScanContext; a file that cannot be read is skipped with a warning, never thrown.
 */
import { posix } from "node:path"
import type * as T from "typescript"
import { DESIGN_SCAN_LIMITS, scanId, type ScanRoute } from "../../../../shared/design-scan"
import type { ScanRoutesResult } from "./facts"
import type { AppRoot, ScanContext } from "./types"

const PREFILTER = /createBrowserRouter|createHashRouter|createMemoryRouter|createStaticRouter|createRoutesFromElements|useRoutes|RouterProvider|<Route|<Routes|@react-router\/dev\/routes/
const ROUTER_FNS = new Set(["createBrowserRouter", "createHashRouter", "createMemoryRouter", "createStaticRouter", "useRoutes"])
const MAX_DEPTH = 16
/** Route nodes built from one file; a guard against pathological or generated route tables. */
const MAX_NODES = 4000

/** A parsed route before paths are joined. `comp` is the resolved component file, null when it could not be found. */
interface RNode {
  path?: string
  index: boolean
  children: RNode[]
  comp: string | null
  /** The component came from a barrel whose re-export chain could not be followed: the file is a guess. */
  weak?: boolean
  /** The file the route is declared in (the router file when the component is unresolved). */
  declFile: string
  /** The route only redirects (`<Navigate />`): not a screen. */
  redirect?: boolean
  /** A framework route module (v7 config): its default export is the component, a module without one is a resource route (an endpoint). */
  module?: boolean
}

interface Resolved { file: string; node: T.Node }
type Binding = { spec: string; kind: "default" | "named" | "namespace"; imported: string }
type ExportEntry = { kind: "expr"; expr: T.Expression } | { kind: "reexport"; spec: string; name: string } | { kind: "local"; name: string }

const normPath = (p: string): string => {
  const s = ("/" + p).replace(/\/+/g, "/").replace(/\/+$/, "")
  return s === "" ? "/" : s
}
const joinRoute = (parent: string, child: string): string => (child.startsWith("/") ? normPath(child) : normPath(`${parent}/${child}`))
const joinRel = (a: string, b: string): string => [a, b].filter(Boolean).join("/").replace(/\/+/g, "/")

const titleCase = (s: string): string =>
  s.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[\s_-]+/).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ")

/** A readable name from the last static segment: `/` -> Home, `/products/:id` -> Products. */
export function routeName(route: string): string {
  const segs = route.split("/").filter(Boolean)
  if (!segs.length) return "Home"
  const statics = segs.filter((s) => !s.startsWith(":") && !s.startsWith("*"))
  const last = statics.length ? statics[statics.length - 1]! : segs[segs.length - 1]!.replace(/^[:*]+/, "").replace(/[?+*]+$/, "")
  return (titleCase(last) || "Page").slice(0, DESIGN_SCAN_LIMITS.name)
}

export function extractReactRouterRoutes(ctx: ScanContext): ScanRoutesResult {
  const apps = ctx.apps.filter((a) => a.stacks.includes("react-router"))
  const ts = ctx.ts
  const ast = ctx.ast
  if (!apps.length) return { routes: [] }
  if (!ts || !ast) {
    ctx.warn("TypeScript is not available: react-router routes were not read")
    return { routes: [] }
  }
  const fileSet = new Set(ctx.files.map((f) => f.path))

  // ---- per file caches ----
  const bindingCache = new Map<string, Map<string, Binding>>()
  const declCache = new Map<string, Map<string, T.Expression>>()
  const exportCache = new Map<string, Map<string, ExportEntry>>()

  const bindingsOf = (file: string): Map<string, Binding> => {
    let m = bindingCache.get(file)
    if (m) return m
    m = new Map()
    bindingCache.set(file, m)
    const sf = ctx.sourceFile(file)
    if (!sf) return m
    for (const st of sf.statements) {
      if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || !st.importClause) continue
      const spec = st.moduleSpecifier.text
      const clause = st.importClause
      if (clause.name) m.set(clause.name.text, { spec, kind: "default", imported: "default" })
      const nb = clause.namedBindings
      if (nb && ts.isNamespaceImport(nb)) m.set(nb.name.text, { spec, kind: "namespace", imported: "*" })
      else if (nb && ts.isNamedImports(nb)) for (const el of nb.elements) m.set(el.name.text, { spec, kind: "named", imported: (el.propertyName ?? el.name).text })
    }
    return m
  }

  /** Every `const x = <init>` in the file (any scope, first wins). */
  const declsOf = (file: string): Map<string, T.Expression> => {
    let m = declCache.get(file)
    if (m) return m
    m = new Map()
    declCache.set(file, m)
    const sf = ctx.sourceFile(file)
    if (!sf) return m
    ast.walk(sf, (n) => {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && !m!.has(n.name.text)) m!.set(n.name.text, n.initializer)
    })
    return m
  }

  const exportsOf = (file: string): Map<string, ExportEntry> => {
    let m = exportCache.get(file)
    if (m) return m
    m = new Map()
    exportCache.set(file, m)
    const sf = ctx.sourceFile(file)
    if (!sf) return m
    for (const st of sf.statements) {
      if (ts.isExportAssignment(st)) m.set("default", { kind: "expr", expr: st.expression })
      else if (ts.isExportDeclaration(st) && st.exportClause && ts.isNamedExports(st.exportClause)) {
        for (const el of st.exportClause.elements) {
          const orig = (el.propertyName ?? el.name).text
          const spec = st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) ? st.moduleSpecifier.text : null
          m.set(el.name.text, spec ? { kind: "reexport", spec, name: orig } : { kind: "local", name: orig })
        }
      }
    }
    return m
  }

  /** Specifiers of `export * from "x"` (and `export * as ns`, which hides names, so only the plain form). */
  const starCache = new Map<string, string[]>()
  const starsOf = (file: string): string[] => {
    let l = starCache.get(file)
    if (l) return l
    l = []
    starCache.set(file, l)
    const sf = ctx.sourceFile(file)
    if (!sf) return l
    for (const st of sf.statements) {
      if (ts.isExportDeclaration(st) && !st.exportClause && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) l.push(st.moduleSpecifier.text)
    }
    return l
  }
  const hasReexports = (file: string): boolean => starsOf(file).length > 0 || [...exportsOf(file).values()].some((e) => e.kind === "reexport")

  /** `export function X` / `export const X` / `export default function` declared in the file itself. */
  const definesExport = (file: string, name: string): boolean => {
    const sf = ctx.sourceFile(file)
    if (!sf) return false
    for (const st of sf.statements) {
      const mods = ts.canHaveModifiers(st) ? ts.getModifiers(st) : undefined
      if (!mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue
      if (mods.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) { if (name === "default") return true; continue }
      if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name?.text === name) return true
      if (ts.isVariableStatement(st) && st.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name)) return true
    }
    return false
  }

  /** The file that really defines export `name`, following re-exports through barrels; null when the chain cannot be followed. */
  function traceExport(file: string, name: string, depth: number, seen: Set<string>): string | null {
    const key = `${file}\0${name}`
    if (depth > 8 || seen.has(key)) return null
    seen.add(key)
    const e = exportsOf(file).get(name)
    if (e?.kind === "reexport") {
      const t = ctx.resolveImport(file, e.spec)
      return t ? traceExport(t, e.name, depth + 1, seen) : null
    }
    if (e || definesExport(file, name)) return file
    if (name === "default") return null
    for (const spec of starsOf(file)) {
      const t = ctx.resolveImport(file, spec)
      const r = t ? traceExport(t, name, depth + 1, seen) : null
      if (r) return r
    }
    return null
  }

  // ---- identifier resolution across files (cycle safe: a seen set per chain and a depth bound) ----
  function resolveExpr(file: string, expr: T.Node, depth: number, seen: Set<string>): Resolved | null {
    const u = ast!.unwrap(expr)
    if (ts!.isIdentifier(u)) return resolveIdent(file, u.text, depth + 1, seen)
    return { file, node: u }
  }
  function resolveIdent(file: string, name: string, depth: number, seen: Set<string>): Resolved | null {
    const key = `${file}\0${name}`
    if (depth > MAX_DEPTH || seen.has(key)) return null
    seen.add(key)
    const decl = declsOf(file).get(name)
    if (decl) return resolveExpr(file, decl, depth, seen)
    const b = bindingsOf(file).get(name)
    if (!b || b.kind === "namespace") return null
    const target = ctx.resolveImport(file, b.spec)
    return target ? resolveExport(target, b.imported, depth + 1, seen) : null
  }
  function resolveExport(file: string, name: string, depth: number, seen: Set<string>): Resolved | null {
    const key = `export\0${file}\0${name}`
    if (depth > MAX_DEPTH || seen.has(key)) return null
    seen.add(key)
    const e = exportsOf(file).get(name)
    if (e?.kind === "expr") return resolveExpr(file, e.expr, depth, seen)
    if (e?.kind === "reexport") {
      const target = ctx.resolveImport(file, e.spec)
      return target ? resolveExport(target, e.name, depth + 1, seen) : null
    }
    if (e?.kind === "local") return resolveIdent(file, e.name, depth + 1, seen)
    return name === "default" ? null : resolveIdent(file, name, depth + 1, seen)
  }

  // ---- component resolution ----
  /** The first `import("x")` with a literal specifier inside a node, resolved to a file. */
  const dynamicImportFile = (file: string, node: T.Node): string | null => {
    let spec: string | null = null
    ast.walk(node, (n) => {
      if (spec === null && ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) spec = ast.stringOf(n.arguments[0])
    })
    return spec === null ? null : ctx.resolveImport(file, spec)
  }

  /** `X` or `Pages.Home`: an imported component, or a local `const X = lazy(() => import(...))`. */
  interface CompRef { file: string; weak: boolean }
  const componentRef = (file: string, name: T.Node): CompRef | null => {
    let root: T.Node = ast.unwrap(name)
    let member: string | null = null
    while (ts.isPropertyAccessExpression(root)) { member = root.name.text; root = ast.unwrap(root.expression) }
    if (!ts.isIdentifier(root)) return null
    const b = bindingsOf(file).get(root.text)
    if (b) {
      const target = ctx.resolveImport(file, b.spec)
      if (!target) return null
      // a barrel: follow its re-exports to the file that defines the component
      const imported = b.kind === "namespace" ? member : b.imported
      if (imported && hasReexports(target)) {
        const real = traceExport(target, imported, 0, new Set())
        return real ? { file: real, weak: false } : { file: target, weak: true }
      }
      return { file: target, weak: false }
    }
    const decl = declsOf(file).get(root.text)
    if (!decl) return null
    const init = ast.unwrap(decl)
    if (ts.isCallExpression(init)) {
      const callee = ast.unwrap(init.expression)
      const calleeName = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : ""
      if (calleeName === "lazy") { const f = dynamicImportFile(file, init); return f ? { file: f, weak: false } : null }
    }
    return null
  }

  const isJsxElementNode = (n: T.Node): n is T.JsxElement | T.JsxSelfClosingElement => ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)
  const tagOf = (n: T.JsxElement | T.JsxSelfClosingElement) => (ts.isJsxElement(n) ? n.openingElement.tagName : n.tagName)

  /**
   * `<X />`: the file of X. A wrapper (`<RequireAuth><Profile /></RequireAuth>`, Suspense, a provider, a div) is looked through:
   * the first child element that resolves to a project file wins, the tag itself is the fallback.
   */
  const elementRef = (file: string, node: T.Node, depth = 0): CompRef | null => {
    const n = ast.unwrap(node)
    const kids = (children: readonly T.JsxChild[]): CompRef | null => {
      if (depth >= 6) return null
      for (const c of children) {
        const r = isJsxElementNode(c) || ts.isJsxFragment(c) ? elementRef(file, c, depth + 1) : null
        if (r) return r
      }
      return null
    }
    if (ts.isJsxFragment(n)) return kids(n.children)
    if (!isJsxElementNode(n)) return null
    const inner = ts.isJsxElement(n) ? kids(n.children) : null
    return inner ?? componentRef(file, tagOf(n))
  }

  /** `element: <Navigate to="/" />`: the route redirects, it shows no screen of its own. */
  const isRedirect = (node: T.Node | undefined): boolean => {
    if (!node) return false
    const n = ast.unwrap(node)
    if (!isJsxElementNode(n)) return false
    const tag = tagOf(n)
    return ts.isIdentifier(tag) && (tag.text === "Navigate" || tag.text === "Redirect")
  }

  /** A route module has a screen when it exports a default or a `Component`; unparsed files count as having one. */
  const hasScreenExport = (file: string): boolean => {
    const sf = ctx.sourceFile(file)
    if (!sf) return true
    for (const st of sf.statements) {
      if (ts.isExportAssignment(st)) return true
      const mods = ts.canHaveModifiers(st) ? ts.getModifiers(st) : undefined
      const exported = !!mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
      const isDefault = !!mods?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)
      if (exported && isDefault) return true
      if (exported && ts.isFunctionDeclaration(st) && st.name?.text === "Component") return true
      if (exported && ts.isVariableStatement(st) && st.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === "Component")) return true
      if (ts.isExportDeclaration(st) && st.exportClause && ts.isNamedExports(st.exportClause) && st.exportClause.elements.some((e) => e.name.text === "default" || e.name.text === "Component")) return true
    }
    return false
  }

  const compOf = (file: string, parts: { element?: T.Node; component?: T.Node; lazy?: T.Node }): { comp: string | null; weak?: boolean } => {
    let r: CompRef | null = null
    if (parts.element) r = elementRef(file, parts.element)
    if (!r && parts.component) r = componentRef(file, parts.component)
    if (!r && parts.lazy) { const f = dynamicImportFile(file, parts.lazy); if (f) r = { file: f, weak: false } }
    return r ? { comp: r.file, ...(r.weak ? { weak: true } : {}) } : { comp: null }
  }

  // ---- object routes ----
  let nodeBudget = 0
  const active = new Set<T.Node>()

  function parseObjRoutes(file: string, expr: T.Node, depth: number): RNode[] {
    if (depth > MAX_DEPTH || nodeBudget > MAX_NODES) return []
    const r = resolveExpr(file, expr, 0, new Set())
    if (!r || !ts!.isArrayLiteralExpression(r.node) || active.has(r.node)) return []
    active.add(r.node)
    const out: RNode[] = []
    try {
      for (const el of r.node.elements) {
        if (ts!.isSpreadElement(el)) { out.push(...parseObjRoutes(r.file, el.expression, depth + 1)); continue }
        const o = resolveExpr(r.file, el, 0, new Set())
        if (o && ts!.isObjectLiteralExpression(o.node)) { const n = objectNode(o.file, o.node, depth); if (n) out.push(n) }
      }
    } finally {
      active.delete(r.node)
    }
    return out
  }

  function objectNode(file: string, obj: T.ObjectLiteralExpression, depth: number): RNode | null {
    if (++nodeBudget > MAX_NODES) return null
    const prop = (k: string) => ast!.objectProp(obj, k)
    const indexExpr = prop("index")
    const childrenExpr = prop("children")
    return {
      path: ast!.stringOf(prop("path")) ?? undefined,
      index: indexExpr !== undefined && ast!.unwrap(indexExpr).kind === ts!.SyntaxKind.TrueKeyword,
      children: childrenExpr ? parseObjRoutes(file, childrenExpr, depth + 1) : [],
      ...compOf(file, { element: prop("element"), component: prop("Component"), lazy: prop("lazy") }),
      declFile: file,
      ...(isRedirect(prop("element")) ? { redirect: true } : {}),
    }
  }

  // ---- JSX routes ----
  const isRouteTag = (n: T.JsxElement | T.JsxSelfClosingElement): boolean => {
    const tag = tagOf(n)
    return ts.isIdentifier(tag) ? tag.text === "Route" : ts.isPropertyAccessExpression(tag) && tag.name.text === "Route"
  }
  const attrOf = (n: T.JsxElement | T.JsxSelfClosingElement, name: string): { present: boolean; expr?: T.Node } => {
    const attrs = ts.isJsxElement(n) ? n.openingElement.attributes : n.attributes
    for (const a of attrs.properties) {
      if (!ts.isJsxAttribute(a) || !ts.isIdentifier(a.name) || a.name.text !== name) continue
      const init = a.initializer
      if (!init) return { present: true }
      return { present: true, expr: ts.isJsxExpression(init) ? init.expression : init }
    }
    return { present: false }
  }

  function jsxNode(file: string, n: T.JsxElement | T.JsxSelfClosingElement, depth: number): RNode | null {
    if (++nodeBudget > MAX_NODES || depth > MAX_DEPTH) return null
    const idx = attrOf(n, "index")
    const children: RNode[] = []
    const collect = (kids: readonly T.JsxChild[]): void => {
      for (const c of kids) {
        if (isJsxElementNode(c) && isRouteTag(c)) { const cn = jsxNode(file, c, depth + 1); if (cn) children.push(cn) }
        else if (ts!.isJsxFragment(c)) collect(c.children)
      }
    }
    if (ts!.isJsxElement(n)) collect(n.children)
    return {
      path: ast!.stringOf(attrOf(n, "path").expr) ?? undefined,
      index: idx.present && (idx.expr === undefined || ast!.unwrap(idx.expr).kind === ts!.SyntaxKind.TrueKeyword),
      children,
      ...compOf(file, { element: attrOf(n, "element").expr, component: attrOf(n, "Component").expr, lazy: attrOf(n, "lazy").expr }),
      declFile: file,
      ...(isRedirect(attrOf(n, "element").expr) ? { redirect: true } : {}),
    }
  }

  // ---- v7 framework config ----
  let flatWarned = false
  function v7List(file: string, expr: T.Node, dir: string, depth: number, app: AppRoot): RNode[] {
    if (depth > MAX_DEPTH || nodeBudget > MAX_NODES) return []
    const r = resolveExpr(file, expr, 0, new Set())
    if (!r) return []
    const n = r.node
    if (ts!.isArrayLiteralExpression(n)) {
      if (active.has(n)) return []
      active.add(n)
      try {
        const out: RNode[] = []
        for (const el of n.elements) out.push(...v7List(r.file, ts!.isSpreadElement(el) ? el.expression : el, dir, depth + 1, app))
        return out
      } finally {
        active.delete(n)
      }
    }
    if (!ts!.isCallExpression(n)) return []
    const callee = ast!.unwrap(n.expression)
    const name = ts!.isIdentifier(callee) ? callee.text : ts!.isPropertyAccessExpression(callee) ? callee.name.text : ""
    const args = n.arguments
    const fileOf = (a: T.Node | undefined): string | null => {
      const s = ast!.stringOf(a)
      if (s === null) return null
      const rel = posix.normalize(posix.join(dir, s))
      return fileSet.has(rel) ? rel : null
    }
    const kids = (from: number): RNode[] => {
      const out: RNode[] = []
      for (let i = from; i < args.length; i++) out.push(...v7List(r.file, args[i]!, dir, depth + 1, app))
      return out
    }
    const mk = (path: string | undefined, index: boolean, comp: string | null, children: RNode[]): RNode => {
      nodeBudget++
      return { path, index, children, comp, declFile: file, module: true }
    }
    switch (name) {
      case "index": return [mk(undefined, true, fileOf(args[0]), [])]
      case "route": return [mk(ast!.stringOf(args[0]) ?? undefined, false, fileOf(args[1]), kids(2))]
      case "layout": return [mk(undefined, false, fileOf(args[0]), kids(1))]
      case "prefix": {
        const p = ast!.stringOf(args[0])
        const list = kids(1)
        if (p === null) return list
        // mirrors react-router: an index route becomes a plain route at the prefix, others get the prefix in front of their path
        return list.map((c) => (c.index ? { ...c, index: false, path: p } : { ...c, path: c.path ? joinRel(p, c.path) : p }))
      }
      case "flatRoutes":
        if (!flatWarned) {
          flatWarned = true
          ctx.warn(`App ${app.id}: routes from flatRoutes() (@react-router/fs-routes) are not read`)
        }
        return []
      default: return []
    }
  }

  // ---- tree -> screens ----
  const ignored = { redirects: 0, resources: 0 }
  const emit = (nodes: readonly RNode[], parent: string, app: AppRoot, out: ScanRoute[]): void => {
    for (const n of nodes) {
      const full = n.path === undefined ? parent : joinRoute(parent, n.path)
      if (n.index || n.children.length === 0) {
        if (n.redirect) { ignored.redirects++; continue }
        if (n.module && n.comp && !hasScreenExport(n.comp)) { ignored.resources++; continue }
        const file = n.comp ?? n.declFile
        out.push({
          id: scanId("route", app.id, full, file), app: app.id, route: full.slice(0, DESIGN_SCAN_LIMITS.route), file,
          kind: "react-router", confidence: n.comp ? (n.weak ? "medium" : "high") : "low", name: routeName(full),
        })
      } else emit(n.children, full, app, out)
    }
  }

  /** A file read for routes: its roots, and the JSX-only roots that make it a candidate for a nested `<Routes>` host. */
  interface Entry { file: string; roots: RNode[]; v7: RNode[]; nested: RNode[] }
  const ROUTER_CALLS = /createBrowserRouter|createHashRouter|createMemoryRouter|createStaticRouter|createRoutesFromElements|useRoutes|RouterProvider/
  const isSplat = (p: string | undefined): p is string => p !== undefined && /(^|\/)\*$/.test(p)

  /**
   * `<Route path="/dashboard/*" element={<Dashboard/>}/>` where Dashboard.tsx renders its own `<Routes>`: the nested routes belong under
   * the splat prefix and the splat leaf itself is not a screen. One level only; a file is either a host or a target, never both.
   */
  const graftNested = (entries: Entry[]): Set<Entry> => {
    const byFile = new Map<string, Entry>()
    for (const e of entries) if (e.nested.length) byFile.set(e.file, e)
    const hosts = new Set<Entry>()
    const targets = new Set<Entry>()
    const walk = (host: Entry, nodes: RNode[]): RNode[] =>
      nodes.map((n) => {
        if (n.children.length) return { ...n, children: walk(host, n.children) }
        const t = n.comp && !n.index && !n.module && isSplat(n.path) ? byFile.get(n.comp) : undefined
        if (!t || t === host || hosts.has(t) || targets.has(host) || !t.nested.length) return n
        const prefix = joinRoute("/", n.path!.replace(/\/?\*$/, ""))
        targets.add(t)
        hosts.add(host)
        const kids = t.nested.map((c) => ({
          ...c,
          // an absolute path that already starts with the parent prefix is kept, any other is put under it
          path: c.path?.startsWith("/") ? (prefix === "/" || c.path === prefix || c.path.startsWith(prefix + "/") ? c.path : joinRel(prefix, c.path)) : c.path,
        }))
        return { ...n, path: n.path!.replace(/\/?\*$/, ""), children: kids }
      })
    for (const e of entries) {
      if (!e.roots.length || targets.has(e)) continue
      e.roots = walk(e, e.roots)
    }
    return targets
  }

  const all: ScanRoute[] = []
  for (const app of apps) {
    flatWarned = false
    const entries: Entry[] = []
    for (const f of ctx.files) {
      if (f.kind !== "source" || ctx.appOf(f.path)?.id !== app.id) continue
      if (ctx.expired()) {
        ctx.coverage.truncated = true
        ctx.warn("The time budget ran out while reading react-router routes")
        break
      }
      const text = ctx.text(f.path)
      const sf = ctx.sourceFile(f.path)
      if (text === undefined || !sf || !PREFILTER.test(text)) continue
      try {
        nodeBudget = 0
        const roots: RNode[] = []
        const jsxRoots: RNode[] = []
        const visit = (n: T.Node): void => {
          if (ts.isCallExpression(n)) {
            const callee = ast.unwrap(n.expression)
            const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : ""
            if (ROUTER_FNS.has(name) && n.arguments[0]) roots.push(...parseObjRoutes(f.path, n.arguments[0], 0))
          } else if (isJsxElementNode(n) && isRouteTag(n)) {
            // a <Route> that is not inside another <Route> is a root; its children are read by jsxNode
            const r = jsxNode(f.path, n, 0)
            if (r) { roots.push(r); jsxRoots.push(r) }
            return
          }
          ts.forEachChild(n, visit)
        }
        visit(sf)
        let v7: RNode[] = []
        if (text.includes("@react-router/dev/routes")) {
          const exp = sf.statements.find(ts.isExportAssignment)
          if (exp) v7 = v7List(f.path, exp.expression, posix.dirname(f.path), 0, app)
        }
        const nestedHost = !ROUTER_CALLS.test(text) && roots.length === jsxRoots.length
        entries.push({ file: f.path, roots, v7, nested: nestedHost ? jsxRoots : [] })
        if (text.includes("@react-router/fs-routes") && !flatWarned && /\bflatRoutes\b/.test(text) && !text.includes("@react-router/dev/routes")) {
          flatWarned = true
          ctx.warn(`App ${app.id}: routes from flatRoutes() (@react-router/fs-routes) are not read`)
        }
      } catch (e) {
        ctx.warn(`${f.path}: react-router routes could not be read (${e instanceof Error ? e.message : String(e)})`)
      }
    }
    const grafted = graftNested(entries)
    for (const e of entries) {
      // a grafted file's routes are emitted under its host, not again from "/"
      if (!grafted.has(e)) emit(e.roots, "/", app, all)
      emit(e.v7, "/", app, all)
    }
  }

  const seen = new Set<string>()
  const routes = all
    .filter((r) => { const k = `${r.app}\0${r.route}\0${r.file}`; if (seen.has(k)) return false; seen.add(k); return true })
    .sort((a, b) => (a.app < b.app ? -1 : a.app > b.app ? 1 : a.route < b.route ? -1 : a.route > b.route ? 1 : a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
  if (routes.length > DESIGN_SCAN_LIMITS.routes) {
    ctx.coverage.truncated = true
    ctx.warn(`More than ${DESIGN_SCAN_LIMITS.routes} react-router routes: only the first ${DESIGN_SCAN_LIMITS.routes} were kept`)
    routes.length = DESIGN_SCAN_LIMITS.routes
  }
  return { routes, ignored: { handlers: ignored.resources, redirects: ignored.redirects } }
}
