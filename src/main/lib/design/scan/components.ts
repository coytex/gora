/**
 * Exported React components of the scanned app: what the design system could list, how many files use each, and the variants and
 * props that are statically visible. Read-only over the context; a file that cannot be read is skipped, never fatal.
 */
import type * as T from "typescript"
import { DESIGN_SCAN_LIMITS, scanId, type ScanComponent } from "../../../../shared/design-scan"
import type { ImportGraph } from "./graph"
import type { ScanContext } from "./types"

const COMPONENT_DIRS = new Set(["components", "component", "ui", "widgets", "primitives"])
const UI_PACKAGE_RE = /(^|[-/])ui($|[-/])|design-system/
const ROUTE_BASES = new Set(["page", "layout", "route", "loading", "error", "not-found", "template", "default"])
const WRAPPERS = new Set(["forwardRef", "memo", "observer"])
const JSX_CALLS = new Set(["createElement", "jsx", "jsxs", "jsxDEV"])
const SKIP_PROPS = new Set(["children", "className", "ref", "style", "key"])
const TEST_RE = /(^|\/)__tests__\/|\.(test|spec|stories)\.[jt]sx?$/
const PASCAL_RE = /^[A-Z][A-Za-z0-9]*$/
const MAX_TYPE_DEPTH = 5

const baseOf = (rel: string) => rel.slice(rel.lastIndexOf("/") + 1)
const dirOf = (rel: string) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "")

/** `order-table` -> `OrderTable`; `index` takes its folder's name. */
function pascalFromFile(rel: string): string {
  let stem = baseOf(rel).replace(/\.[^.]+$/, "")
  if (stem === "index") stem = baseOf(dirOf(rel)) || "index"
  return stem.split(/[^A-Za-z0-9]+/).filter(Boolean).map((p) => p[0]!.toUpperCase() + p.slice(1)).join("")
}

function isRouteFile(rel: string): boolean {
  const base = baseOf(rel).replace(/\.[^.]+$/, "")
  if (!ROUTE_BASES.has(base)) return false
  return dirOf(rel).split("/").some((s) => s === "app" || s === "pages")
}

/** Directories of workspace packages that look like a UI library (never the repository root). */
function uiPackageDirs(ctx: ScanContext): string[] {
  const out: string[] = []
  for (const f of ctx.files) {
    if (f.kind !== "package") continue
    const dir = dirOf(f.path)
    if (!dir) continue
    let name = ""
    try {
      const parsed = JSON.parse(ctx.text(f.path) ?? "{}") as { name?: unknown }
      if (typeof parsed.name === "string") name = parsed.name
    } catch { /* unreadable package.json: judged by folder name only */ }
    if (UI_PACKAGE_RE.test(name) || UI_PACKAGE_RE.test(baseOf(dir))) out.push(dir)
  }
  return out
}

interface Local {
  name: string
  /** The node walked for JSX, variants and props: a function declaration, class, or the variable declarator. */
  node: T.Node
  /** The node whose line is reported. */
  at: T.Node
}

export function extractComponents(ctx: ScanContext, graph: ImportGraph): { components: ScanComponent[] } {
  const ts = ctx.ts
  const ast = ctx.ast
  if (!ts || !ast) return { components: [] }
  const L = DESIGN_SCAN_LIMITS
  const pkgDirs = uiPackageDirs(ctx)
  const found: ScanComponent[] = []

  const isCandidate = (rel: string): boolean => {
    if (!/\.(tsx|jsx)$/.test(rel) || TEST_RE.test(rel) || isRouteFile(rel)) return false
    if (dirOf(rel).split("/").some((s) => COMPONENT_DIRS.has(s))) return true
    return pkgDirs.some((d) => rel.startsWith(`${d}/`))
  }

  const calleeName = (call: T.CallExpression): string | null => {
    const c = ast.unwrap(call.expression)
    if (ts.isIdentifier(c)) return c.text
    if (ts.isPropertyAccessExpression(c)) return c.name.text
    return null
  }

  const hasJsx = (root: T.Node): boolean => {
    let hit = false
    const visit = (n: T.Node): void => {
      if (hit) return
      if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) { hit = true; return }
      if (ts.isCallExpression(n)) {
        const name = calleeName(n)
        if (name && JSX_CALLS.has(name)) { hit = true; return }
      }
      ts.forEachChild(n, visit)
    }
    visit(root)
    return hit
  }

  /** Peels forwardRef/memo/observer; reports the forwardRef generic props type and the function or class inside, or null. */
  function peel(expr: T.Node, locals: Map<string, Local>, depth = 0): { fn: T.Node; typeArg?: T.TypeNode } | null {
    const n = ast!.unwrap(expr)
    if (ts!.isArrowFunction(n) || ts!.isFunctionExpression(n) || ts!.isClassExpression(n) || ts!.isFunctionDeclaration(n) || ts!.isClassDeclaration(n)) return { fn: n }
    if (ts!.isIdentifier(n) && depth < 3) {
      const local = locals.get(n.text)
      if (local) {
        if (ts!.isFunctionDeclaration(local.node) || ts!.isClassDeclaration(local.node)) return { fn: local.node }
        if (ts!.isVariableDeclaration(local.node) && local.node.initializer) return peel(local.node.initializer, locals, depth + 1)
      }
      return null
    }
    if (ts!.isCallExpression(n)) {
      const name = calleeName(n)
      if (!name || !WRAPPERS.has(name) || !n.arguments[0] || depth > 4) return null
      const inner = peel(n.arguments[0], locals, depth + 1)
      if (!inner) return null
      // forwardRef<El, Props> carries props as the second generic; memo<Props> as the first
      const targ = name === "forwardRef" ? n.typeArguments?.[1] : name === "memo" ? n.typeArguments?.[0] : undefined
      return { fn: inner.fn, typeArg: targ ?? inner.typeArg }
    }
    return null
  }

  const topLocals = (sf: T.SourceFile): Map<string, Local> => {
    const locals = new Map<string, Local>()
    for (const st of sf.statements) {
      if (ts.isFunctionDeclaration(st) && st.name) locals.set(st.name.text, { name: st.name.text, node: st, at: st.name })
      else if (ts.isClassDeclaration(st) && st.name) locals.set(st.name.text, { name: st.name.text, node: st, at: st.name })
      else if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (ts.isIdentifier(d.name)) locals.set(d.name.text, { name: d.name.text, node: d, at: d.name })
        }
      }
    }
    return locals
  }

  const hasExport = (st: T.Node): boolean => !!(ts.canHaveModifiers(st) && ts.getModifiers(st)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword))
  const hasDefault = (st: T.Node): boolean => !!(ts.canHaveModifiers(st) && ts.getModifiers(st)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword))

  // ---- variants ----
  const variantsOfCall = (call: T.CallExpression, kind: "cva" | "tv"): string[] => {
    const config = kind === "cva" ? call.arguments[1] : call.arguments[0]
    const variants = ast.objectProp(config, "variants")
    const out: string[] = []
    if (!variants) return out
    const obj = ast.unwrap(variants)
    if (!ts.isObjectLiteralExpression(obj)) return out
    for (const g of obj.properties) {
      if (!ts.isPropertyAssignment(g)) continue
      const group = ast.propKey(g.name)
      const values = ast.unwrap(g.initializer)
      if (!group || !ts.isObjectLiteralExpression(values)) continue
      for (const v of values.properties) {
        if (!ts.isPropertyAssignment(v) && !ts.isShorthandPropertyAssignment(v)) continue
        const key = ast.propKey(v.name)
        if (key) out.push(`${group}:${key}`)
      }
    }
    return out
  }

  /** cva/tv consts of the file: name -> variant strings. */
  const variantConsts = (sf: T.SourceFile): Map<string, string[]> => {
    const out = new Map<string, string[]>()
    for (const st of sf.statements) {
      if (!ts.isVariableStatement(st)) continue
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !d.initializer) continue
        const init = ast.unwrap(d.initializer)
        if (!ts.isCallExpression(init)) continue
        const callee = ast.unwrap(init.expression)
        if (!ts.isIdentifier(callee) || (callee.text !== "cva" && callee.text !== "tv")) continue
        out.set(d.name.text, variantsOfCall(init, callee.text))
      }
    }
    return out
  }

  // ---- props ----
  interface PropInfo { name: string; type?: T.TypeNode }

  function typeProps(type: T.TypeNode | undefined, sf: T.SourceFile, consts: Map<string, string[]>, seen: Set<string>, depth: number): PropInfo[] {
    if (!type || depth > MAX_TYPE_DEPTH) return []
    if (ts!.isParenthesizedTypeNode(type)) return typeProps(type.type, sf, consts, seen, depth + 1)
    if (ts!.isIntersectionTypeNode(type)) return type.types.flatMap((t) => typeProps(t, sf, consts, seen, depth + 1))
    if (ts!.isTypeLiteralNode(type)) return membersOf(type.members)
    if (ts!.isTypeReferenceNode(type)) {
      const ref = ts!.isIdentifier(type.typeName) ? type.typeName.text : type.typeName.right.text
      return namedProps(ref, ts!.isIdentifier(type.typeName), type.typeArguments ?? [], sf, consts, seen, depth)
    }
    return []
  }

  /** Props of a type named `ref` (a helper type, a same-file interface or alias); unknown library types give none. */
  function namedProps(
    ref: string, plain: boolean, args: readonly T.TypeNode[], sf: T.SourceFile, consts: Map<string, string[]>, seen: Set<string>, depth: number,
  ): PropInfo[] {
    if (ref === "VariantProps") {
      const q = args[0]
      if (q && ts!.isTypeQueryNode(q) && ts!.isIdentifier(q.exprName)) {
        const groups = (consts.get(q.exprName.text) ?? []).map((v) => v.split(":")[0]!)
        return [...new Set(groups)].map((name) => ({ name }))
      }
      return []
    }
    if (ref === "PropsWithChildren" || ref === "Partial" || ref === "Required" || ref === "Readonly") return typeProps(args[0], sf, consts, seen, depth + 1)
    if (ref === "Omit" || ref === "Pick") {
      const keys = literalKeys(args[1])
      const base = typeProps(args[0], sf, consts, seen, depth + 1)
      if (!keys) return ref === "Omit" ? base : []
      return base.filter((p) => (ref === "Omit" ? !keys.has(p.name) : keys.has(p.name)))
    }
    if (!plain || seen.has(ref)) return []
    seen.add(ref)
    for (const st of sf.statements) {
      if (ts!.isInterfaceDeclaration(st) && st.name.text === ref) {
        const own = membersOf(st.members)
        // `extends Base<X>` of the same file; library bases (React.ButtonHTMLAttributes) are unknown and skipped
        const inherited = (st.heritageClauses ?? []).flatMap((h) => h.types.flatMap((ht) =>
          ts!.isIdentifier(ht.expression) ? namedProps(ht.expression.text, true, ht.typeArguments ?? [], sf, consts, seen, depth + 1) : []))
        return [...inherited, ...own]
      }
      if (ts!.isTypeAliasDeclaration(st) && st.name.text === ref) return typeProps(st.type, sf, consts, seen, depth + 1)
    }
    return []
  }

  function membersOf(members: T.NodeArray<T.TypeElement>): PropInfo[] {
    const out: PropInfo[] = []
    for (const m of members) {
      if ((ts!.isPropertySignature(m) || ts!.isMethodSignature(m)) && m.name) {
        const name = ast!.propKey(m.name)
        if (name) out.push({ name, type: ts!.isPropertySignature(m) ? m.type : undefined })
      }
    }
    return out
  }

  function literalKeys(type: T.TypeNode | undefined): Set<string> | null {
    if (!type) return null
    const parts = ts!.isUnionTypeNode(type) ? type.types : [type]
    const out = new Set<string>()
    for (const p of parts) {
      if (ts!.isLiteralTypeNode(p) && ts!.isStringLiteral(p.literal)) out.add(p.literal.text)
      else return null
    }
    return out
  }

  /** `a | "plain" | "brand"` -> ["plain", "brand"] when every member is a string literal (undefined/null are ignored). */
  function unionValues(type: T.TypeNode | undefined): string[] {
    if (!type) return []
    const t = ts!.isParenthesizedTypeNode(type) ? type.type : type
    if (!ts!.isUnionTypeNode(t)) return []
    const out: string[] = []
    for (const p of t.types) {
      if (ts!.isLiteralTypeNode(p) && ts!.isStringLiteral(p.literal)) out.push(p.literal.text)
      else if (ts!.isLiteralTypeNode(p) && p.literal.kind === ts!.SyntaxKind.NullKeyword) continue
      else if (p.kind === ts!.SyntaxKind.UndefinedKeyword) continue
      else return []
    }
    return out.length >= 2 ? out : []
  }

  /** The props type annotation of a function, class or the forwardRef generic. */
  function propsTypeOf(fn: T.Node, typeArg: T.TypeNode | undefined): T.TypeNode | undefined {
    if (typeArg) return typeArg
    if ((ts!.isFunctionDeclaration(fn) || ts!.isFunctionExpression(fn) || ts!.isArrowFunction(fn)) && fn.parameters[0]) return fn.parameters[0].type
    if ((ts!.isClassDeclaration(fn) || ts!.isClassExpression(fn))) return fn.heritageClauses?.flatMap((h) => h.types)[0]?.typeArguments?.[0]
    return undefined
  }

  function referencedNames(root: T.Node): Set<string> {
    const names = new Set<string>()
    const visit = (n: T.Node): void => {
      if (ts!.isIdentifier(n)) names.add(n.text)
      ts!.forEachChild(n, visit)
    }
    visit(root)
    return names
  }

  // ---- usedBy ----
  const reexports = (importer: string, file: string): boolean => {
    const sf = ctx.sourceFile(importer)
    if (!sf) return false
    for (const st of sf.statements) {
      if (ts.isExportDeclaration(st) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) && ctx.resolveImport(importer, st.moduleSpecifier.text) === file) return true
    }
    return false
  }

  const usedByCache = new Map<string, number>()
  /** Distinct non-test files importing the file; a barrel that re-exports it is replaced by its own importers (one level). */
  function usedBy(file: string): number {
    const cached = usedByCache.get(file)
    if (cached !== undefined) return cached
    const users = new Set<string>()
    for (const imp of graph.importers.get(file) ?? []) {
      if (imp === file || TEST_RE.test(imp)) continue
      if (reexports(imp, file)) {
        for (const up of graph.importers.get(imp) ?? []) if (up !== file && up !== imp && !TEST_RE.test(up)) users.add(up)
      } else {
        users.add(imp)
      }
    }
    usedByCache.set(file, users.size)
    return users.size
  }

  // ---- per file ----
  let capped = false
  for (const f of ctx.files) {
    if (f.kind !== "source" || !isCandidate(f.path)) continue
    if (ctx.expired()) { ctx.coverage.truncated = true; ctx.warn("The time budget ran out while reading components"); break }
    const sf = ctx.sourceFile(f.path)
    if (!sf) continue
    try {
      const locals = topLocals(sf)
      const consts = variantConsts(sf)
      const exports: Array<{ name: string; local: Local; anonymous?: boolean }> = []
      const push = (name: string, local: Local) => { if (!exports.some((e) => e.name === name && e.local.node === local.node)) exports.push({ name, local }) }

      for (const st of sf.statements) {
        if (ts.isFunctionDeclaration(st) && hasExport(st)) {
          const name = st.name?.text ?? (hasDefault(st) ? pascalFromFile(f.path) : "")
          if (name) push(name, { name, node: st, at: st.name ?? st })
        } else if (ts.isClassDeclaration(st) && hasExport(st)) {
          const name = st.name?.text ?? (hasDefault(st) ? pascalFromFile(f.path) : "")
          if (name) push(name, { name, node: st, at: st.name ?? st })
        } else if (ts.isVariableStatement(st) && hasExport(st)) {
          for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name)) push(d.name.text, { name: d.name.text, node: d, at: d.name })
        } else if (ts.isExportAssignment(st) && !st.isExportEquals) {
          const e = ast.unwrap(st.expression)
          if (ts.isIdentifier(e)) {
            const local = locals.get(e.text)
            if (local) push(e.text, local)
          } else {
            // anonymous default: a wrapper call or an inline function; its own name when it has one
            const inner = peel(e, locals)
            const own = inner && (ts.isFunctionExpression(inner.fn) || ts.isClassExpression(inner.fn)) ? inner.fn.name?.text : undefined
            const name = own ?? pascalFromFile(f.path)
            push(name, { name, node: e, at: st })
          }
        } else if (ts.isExportDeclaration(st) && !st.moduleSpecifier && st.exportClause && ts.isNamedExports(st.exportClause)) {
          for (const el of st.exportClause.elements) {
            if (el.isTypeOnly) continue
            const localName = (el.propertyName ?? el.name).text
            const local = locals.get(localName)
            if (!local) continue
            const exported = el.name.text === "default" ? localName : el.name.text
            push(exported, local)
          }
        }
      }

      for (const ex of exports) {
        if (!PASCAL_RE.test(ex.name)) continue
        const init = ts.isVariableDeclaration(ex.local.node) ? ex.local.node.initializer : ex.local.node
        if (!init) continue
        const inner = peel(init, locals)
        if (!inner || !hasJsx(inner.fn)) continue

        // variants: the cva/tv consts the component body mentions, or the file's single one
        const refs = referencedNames(ex.local.node)
        let used = [...consts.keys()].filter((k) => refs.has(k))
        if (!used.length && consts.size === 1) used = [...consts.keys()]
        const variants = used.flatMap((k) => consts.get(k) ?? [])

        const propsType = propsTypeOf(inner.fn, inner.typeArg)
        const props = typeProps(propsType, sf, consts, new Set(), 0).filter((p) => !SKIP_PROPS.has(p.name))
        for (const p of props) for (const v of unionValues(p.type)) variants.push(`${p.name}:${v}`)

        const uniqVariants = [...new Set(variants)]
        const uniqProps = [...new Set(props.map((p) => p.name))]
        if (uniqVariants.length > L.variants) { capped = true }
        if (uniqProps.length > L.props) { capped = true }
        const line = sf.getLineAndCharacterOfPosition(ex.local.at.getStart(sf)).line + 1
        const c: ScanComponent = { id: scanId("component", ex.name, f.path), name: ex.name.slice(0, L.name), file: f.path, line, usedBy: usedBy(f.path) }
        if (uniqVariants.length) c.variants = uniqVariants.slice(0, L.variants)
        if (uniqProps.length) c.props = uniqProps.slice(0, L.props)
        found.push(c)
      }
    } catch (error) {
      ctx.warn(`Components of ${f.path} could not be read: ${error instanceof Error ? error.message : "unknown error"}`)
    }
  }

  found.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
  if (found.length > L.components) {
    capped = true
    found.length = L.components
  }
  if (capped) {
    ctx.coverage.truncated = true
    ctx.warn("Some components, variants or props were cut at the scan limits")
  }
  return { components: found }
}
