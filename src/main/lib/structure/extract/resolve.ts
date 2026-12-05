/**
 * A small module resolver and declaration finder over parsed source files (no Program, no type checker):
 * relative imports, tsconfig `paths`, workspace packages, re-exports, string constants.
 */
import { dirname, isAbsolute, join, posix } from "node:path"
import type * as T from "typescript"
import type { Ast } from "./ast"
import type { Decl, ExtractorFs, FnLike, TS } from "./types"
import { toPosix } from "./walk"

interface FileSyms {
  decls: Map<string, Decl>
  imports: Map<string, { spec: string; name: string; /** `require(...)`: the binding is both the default export and the namespace. */ cjs?: boolean }>
  exports: Map<string, string>
  reexports: { spec: string; names: Map<string, string> | "*" }[]
}

interface Tsconfig {
  dir: string
  baseUrl: string | null
  paths: { prefix: string; suffix: string; wildcard: boolean; targets: string[] }[]
}

const norm = (p: string) => toPosix(p)

export class Project {
  readonly files = new Map<string, T.SourceFile>()
  private fileSet = new Set<string>()
  private syms = new Map<string, FileSyms>()
  private packages = new Map<string, { dir: string; entry: string | null }>()
  private tsconfigs = new Map<string, Tsconfig | null>()
  private tsconfigText = new Map<string, string>()
  private fs: ExtractorFs
  constructor(private ts: TS, private ast: Ast, private root: string, fs: ExtractorFs) {
    this.fs = fs
  }

  addFile(abs: string, sf: T.SourceFile) {
    const key = norm(abs)
    this.files.set(key, sf)
    this.fileSet.add(key)
  }

  /** Reads the package.json files (workspace packages) and the tsconfig files given by the listing. */
  async loadConfigs(packages: string[], tsconfigs: string[]): Promise<void> {
    for (const abs of tsconfigs) {
      if (!/(^|\/)tsconfig\.json$/.test(norm(abs))) continue
      try { this.tsconfigText.set(norm(dirname(abs)), await this.fs.readFile(abs)) } catch { /* unreadable: ignored */ }
    }
    for (const abs of packages) {
      try {
        const json = JSON.parse(await this.fs.readFile(abs)) as Record<string, unknown>
        if (typeof json.name !== "string") continue
        const dir = norm(dirname(abs))
        this.packages.set(json.name, { dir, entry: this.packageEntry(dir, json) })
      } catch { /* unreadable or invalid: ignored */ }
    }
  }

  private packageEntry(dir: string, json: Record<string, unknown>): string | null {
    const candidates: string[] = []
    for (const k of ["source", "types", "main", "module"]) if (typeof json[k] === "string") candidates.push(json[k] as string)
    const exp = json.exports as unknown
    if (typeof exp === "string") candidates.push(exp)
    else if (exp && typeof exp === "object") {
      const dot = (exp as Record<string, unknown>)["."] ?? exp
      if (typeof dot === "string") candidates.push(dot)
      else if (dot && typeof dot === "object") for (const v of Object.values(dot as Record<string, unknown>)) if (typeof v === "string") candidates.push(v)
    }
    candidates.push("src/index.ts", "src/index.tsx", "index.ts", "src/index.js", "index.js", "src/index.mjs", "index.mjs")
    for (const c of candidates) {
      const hit = this.resolveFileLike(posix.join(dir, c))
      if (hit) return hit
    }
    return null
  }

  /** `base` with extension mapping (.js -> .ts), extensions and index files, against the known source files. */
  private resolveFileLike(base: string): string | null {
    const b = norm(base)
    const tries: string[] = [b]
    const m = /\.(m?js|jsx)$/.exec(b)
    if (m) {
      const stem = b.slice(0, -m[0].length)
      tries.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`)
    }
    tries.push(`${b}.ts`, `${b}.tsx`, `${b}.mts`, `${b}.js`, `${b}.jsx`, `${b}.mjs`, `${b}.cjs`, `${b}/index.ts`, `${b}/index.tsx`, `${b}/index.js`, `${b}/index.mjs`, `${b}/index.cjs`)
    return tries.find((t) => this.fileSet.has(t)) ?? null
  }

  private tsconfigFor(file: string): Tsconfig | null {
    let dir = norm(dirname(file))
    const rootN = norm(this.root)
    for (;;) {
      const hit = this.loadTsconfig(dir)
      if (hit) return hit
      if (dir === rootN || dir === posix.dirname(dir)) return null
      dir = posix.dirname(dir)
    }
  }

  private loadTsconfig(dir: string): Tsconfig | null {
    if (this.tsconfigs.has(dir)) return this.tsconfigs.get(dir) ?? null
    const text = this.tsconfigText.get(dir)
    let cfg: Tsconfig | null = null
    if (text !== undefined) {
      const own = this.parseTsconfig(text)
      let baseUrl = own.baseUrl
      let paths = own.paths
      let baseDir = dir
      if (own.extends && (!paths || !baseUrl)) {
        const extPath = own.extends.startsWith(".") ? posix.join(dir, own.extends.endsWith(".json") ? own.extends : `${own.extends}.json`) : null
        const extDir = extPath ? posix.dirname(extPath) : null
        const extText = extDir && this.tsconfigText.get(extDir)
        // only a tsconfig.json of the same listing can be followed (one level)
        if (extText && extPath && posix.basename(extPath) === "tsconfig.json") {
          const parent = this.parseTsconfig(extText)
          if (!paths && parent.paths) { paths = parent.paths; baseDir = extDir! ; if (!baseUrl) baseUrl = parent.baseUrl }
          else if (!baseUrl) baseUrl = parent.baseUrl
        }
      }
      const base = baseUrl ? posix.join(baseDir, baseUrl) : baseDir
      cfg = {
        dir,
        baseUrl: baseUrl ? posix.join(dir, baseUrl) : null,
        paths: Object.entries(paths ?? {}).map(([pattern, targets]) => {
          const star = pattern.indexOf("*")
          return {
            prefix: star < 0 ? pattern : pattern.slice(0, star),
            suffix: star < 0 ? "" : pattern.slice(star + 1),
            wildcard: star >= 0,
            targets: targets.map((t) => posix.join(base, t)),
          }
        }),
      }
    }
    this.tsconfigs.set(dir, cfg)
    return cfg
  }

  private parseTsconfig(text: string): { baseUrl: string | null; paths: Record<string, string[]> | null; extends: string | null } {
    const parsed = this.ts.parseConfigFileTextToJson("tsconfig.json", text)
    const cfg = (parsed.config ?? {}) as { extends?: unknown; compilerOptions?: { baseUrl?: unknown; paths?: unknown } }
    const co = cfg.compilerOptions ?? {}
    const paths = co.paths && typeof co.paths === "object" ? (co.paths as Record<string, string[]>) : null
    return { baseUrl: typeof co.baseUrl === "string" ? co.baseUrl : null, paths, extends: typeof cfg.extends === "string" ? cfg.extends : null }
  }

  /** The absolute file a specifier points to, among the scanned files; null for external packages. */
  resolveImport(fromFile: string, spec: string): string | null {
    if (spec.startsWith(".")) return this.resolveFileLike(posix.join(norm(dirname(fromFile)), spec))
    const cfg = this.tsconfigFor(fromFile)
    if (cfg) {
      for (const p of cfg.paths) {
        if (!p.wildcard ? spec === p.prefix : spec.startsWith(p.prefix) && spec.endsWith(p.suffix) && spec.length >= p.prefix.length + p.suffix.length) {
          const mid = p.wildcard ? spec.slice(p.prefix.length, spec.length - p.suffix.length) : ""
          for (const t of p.targets) {
            const hit = this.resolveFileLike(t.replace("*", mid))
            if (hit) return hit
          }
        }
      }
      if (cfg.baseUrl) {
        const hit = this.resolveFileLike(posix.join(cfg.baseUrl, spec))
        if (hit) return hit
      }
    }
    for (const [name, pkg] of this.packages) {
      if (spec === name) return pkg.entry
      if (spec.startsWith(`${name}/`)) {
        const sub = spec.slice(name.length + 1)
        const hit = this.resolveFileLike(posix.join(pkg.dir, sub)) ?? this.resolveFileLike(posix.join(pkg.dir, "src", sub))
        if (hit) return hit
      }
    }
    return null
  }

  // ---- symbols ----
  private fnOf(init: T.Expression | undefined): FnLike | undefined {
    return init ? this.ast.fnOfExpr(init) : undefined
  }

  /** `require("x")` or `require("x").name`: the specifier and the property taken from it. */
  requireOf(expr: T.Expression | undefined): { spec: string; prop?: string } | null {
    if (!expr) return null
    const ts = this.ts
    let e = this.ast.unwrap(expr)
    let prop: string | undefined
    if (ts.isPropertyAccessExpression(e)) { prop = e.name.text; e = this.ast.unwrap(e.expression) }
    if (!ts.isCallExpression(e) || !ts.isIdentifier(e.expression) || e.expression.text !== "require") return null
    const spec = this.ast.stringOf(e.arguments[0])
    return spec === null ? null : { spec, ...(prop ? { prop } : {}) }
  }

  /** The default export of a file as a declaration (`module.exports = x`, `export default x`), or null. */
  defaultExport(file: string): Decl | null {
    return this.findExported(file, "default")
  }

  /** CommonJS: `module.exports = x`, `module.exports = { a, b }`, `module.exports.a = x`, `exports.a = x`. */
  private commonJsExport(s: FileSyms, key: string, st: T.Node, bin: T.BinaryExpression): void {
    const ts = this.ts
    const left = this.ast.unwrap(bin.left)
    const right = this.ast.unwrap(bin.right) as T.Expression
    const isModuleExports = (n: T.Node) => ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "module" && n.name.text === "exports"
    const put = (name: string, value: T.Expression, node: T.Node) => {
      const v = this.ast.unwrap(value) as T.Expression
      if (ts.isIdentifier(v)) { s.exports.set(name, v.text); return }
      s.decls.set(`cjs:${name}`, { file: key, name, node, init: v, fn: this.fnOf(v) })
      s.exports.set(name, `cjs:${name}`)
    }
    if (isModuleExports(left)) {
      put("default", right, st)
      if (ts.isObjectLiteralExpression(right)) {
        for (const p of right.properties) {
          if (ts.isShorthandPropertyAssignment(p)) s.exports.set(p.name.text, p.name.text)
          else if (ts.isPropertyAssignment(p)) { const k = this.ast.propKey(p.name); if (k) put(k, p.initializer, p) }
          else if (ts.isMethodDeclaration(p)) { const k = this.ast.propKey(p.name); if (k) { s.decls.set(`cjs:${k}`, { file: key, name: k, node: p, fn: p }); s.exports.set(k, `cjs:${k}`) } }
        }
      }
    } else if (ts.isPropertyAccessExpression(left) && (isModuleExports(this.ast.unwrap(left.expression)) || (ts.isIdentifier(left.expression) && left.expression.text === "exports"))) {
      put(left.name.text, right, st)
    }
  }

  fileSyms(file: string): FileSyms {
    const key = norm(file)
    const cached = this.syms.get(key)
    if (cached) return cached
    const s: FileSyms = { decls: new Map(), imports: new Map(), exports: new Map(), reexports: [] }
    this.syms.set(key, s)
    const sf = this.files.get(key)
    if (!sf) return s
    const ts = this.ts
    const exported = (n: T.Node) => ts.canHaveModifiers(n) && !!ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    const isDefault = (n: T.Node) => ts.canHaveModifiers(n) && !!ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)
    for (const st of sf.statements) {
      if (ts.isImportDeclaration(st) && st.importClause && ts.isStringLiteral(st.moduleSpecifier)) {
        const spec = st.moduleSpecifier.text
        const clause = st.importClause
        if (clause.name) s.imports.set(clause.name.text, { spec, name: "default" })
        const nb = clause.namedBindings
        if (nb && ts.isNamedImports(nb)) for (const el of nb.elements) s.imports.set(el.name.text, { spec, name: (el.propertyName ?? el.name).text })
        else if (nb && ts.isNamespaceImport(nb)) s.imports.set(nb.name.text, { spec, name: "*" })
      } else if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          const req = this.requireOf(d.initializer)
          if (req) {
            if (ts.isIdentifier(d.name)) s.imports.set(d.name.text, { spec: req.spec, name: req.prop ?? "default", cjs: true })
            else if (ts.isObjectBindingPattern(d.name)) {
              for (const el of d.name.elements) if (ts.isIdentifier(el.name) && !el.dotDotDotToken) s.imports.set(el.name.text, { spec: req.spec, name: el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : el.name.text })
            }
            continue
          }
          if (!ts.isIdentifier(d.name)) continue
          const init = d.initializer
          s.decls.set(d.name.text, { file: key, name: d.name.text, node: d, init, fn: this.fnOf(init) })
          if (exported(st)) s.exports.set(d.name.text, d.name.text)
        }
      } else if (ts.isFunctionDeclaration(st) && !st.name && isDefault(st)) {
        s.decls.set("default", { file: key, name: "default", node: st, fn: st })
        s.exports.set("default", "default")
      } else if (ts.isFunctionDeclaration(st) && st.name) {
        s.decls.set(st.name.text, { file: key, name: st.name.text, node: st, fn: st })
        if (exported(st)) s.exports.set(isDefault(st) ? "default" : st.name.text, st.name.text)
      } else if (ts.isClassDeclaration(st) && st.name) {
        s.decls.set(st.name.text, { file: key, name: st.name.text, node: st })
        if (exported(st)) s.exports.set(isDefault(st) ? "default" : st.name.text, st.name.text)
      } else if (ts.isExportDeclaration(st)) {
        const spec = st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) ? st.moduleSpecifier.text : null
        if (!st.exportClause) { if (spec) s.reexports.push({ spec, names: "*" }) }
        else if (ts.isNamedExports(st.exportClause)) {
          if (spec) s.reexports.push({ spec, names: new Map(st.exportClause.elements.map((e) => [e.name.text, (e.propertyName ?? e.name).text])) })
          else for (const e of st.exportClause.elements) s.exports.set(e.name.text, (e.propertyName ?? e.name).text)
        } else if (ts.isNamespaceExport(st.exportClause) && spec) {
          s.reexports.push({ spec, names: new Map([[st.exportClause.name.text, "*"]]) })
        }
      } else if (ts.isExportAssignment(st) && !st.isExportEquals && ts.isIdentifier(st.expression)) {
        s.exports.set("default", st.expression.text)
      } else if (ts.isExportAssignment(st)) {
        // `export default <expr>` and `export = <expr>`: the expression is the default export
        const init = this.ast.unwrap(st.expression) as T.Expression
        if (ts.isIdentifier(init)) s.exports.set("default", init.text)
        else { s.decls.set("default", { file: key, name: "default", node: st, init, fn: this.fnOf(init) }); s.exports.set("default", "default") }
      } else if (ts.isExpressionStatement(st) && ts.isBinaryExpression(st.expression) && st.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        this.commonJsExport(s, key, st, st.expression)
      }
    }
    return s
  }

  /** A top-level declaration of a file, following an import of the same name. */
  findDeclaration(file: string, name: string, seen = new Set<string>()): Decl | null {
    const guard = `${norm(file)}#${name}`
    if (seen.has(guard)) return null
    seen.add(guard)
    const s = this.fileSyms(file)
    const local = s.decls.get(name)
    if (local) return local
    const imp = s.imports.get(name)
    if (!imp || imp.name === "*") return null
    const target = this.resolveImport(file, imp.spec)
    return target ? this.findExported(target, imp.name, seen) : null
  }

  findExported(file: string, name: string, seen = new Set<string>()): Decl | null {
    const guard = `${norm(file)}!${name}`
    if (seen.has(guard)) return null
    seen.add(guard)
    const s = this.fileSyms(file)
    const local = s.exports.get(name)
    if (local !== undefined) {
      const d = this.findDeclaration(file, local, seen)
      if (d) return d
    }
    for (const re of s.reexports) {
      if (re.names !== "*") {
        const imported = re.names.get(name)
        if (imported === undefined || imported === "*") continue
        const target = this.resolveImport(file, re.spec)
        const hit = target ? this.findExported(target, imported, seen) : null
        if (hit) return hit
      }
    }
    for (const re of s.reexports) {
      if (re.names === "*" && name !== "default") {
        const target = this.resolveImport(file, re.spec)
        const hit = target ? this.findExported(target, name, seen) : null
        if (hit) return hit
      }
    }
    return null
  }

  /** The file a namespace import (`import * as ns`) of `name` points to. */
  namespaceFile(file: string, name: string): string | null {
    const imp = this.fileSyms(file).imports.get(name)
    return imp && (imp.name === "*" || (imp.cjs && imp.name === "default")) ? this.resolveImport(file, imp.spec) : null
  }

  /** Scope-aware lookup of an identifier used at `node`: enclosing blocks first, then the file (imports followed). */
  resolveIdent(node: T.Node, name: string): Decl | null {
    const ts = this.ts
    const file = norm(node.getSourceFile().fileName)
    for (let cur: T.Node | undefined = node.parent; cur; cur = cur.parent) {
      const stmts = ts.isBlock(cur) || ts.isSourceFile(cur) || ts.isModuleBlock(cur) ? cur.statements : null
      if (!stmts || ts.isSourceFile(cur)) continue
      for (const st of stmts) {
        if (ts.isVariableStatement(st)) {
          for (const d of st.declarationList.declarations) {
            if (ts.isIdentifier(d.name) && d.name.text === name) return { file, name, node: d, init: d.initializer, fn: this.fnOf(d.initializer) }
          }
        } else if (ts.isFunctionDeclaration(st) && st.name?.text === name) return { file, name, node: st, fn: st }
      }
    }
    return this.findDeclaration(file, name)
  }

  /** `Name` or `ns.Name` used at `node`. */
  resolveExpr(expr: T.Node): Decl | null {
    const ts = this.ts
    const e = this.ast.unwrap(expr)
    if (ts.isIdentifier(e)) return this.resolveIdent(e, e.text)
    if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression)) {
      const file = norm(e.getSourceFile().fileName)
      const target = this.namespaceFile(file, e.expression.text)
      return target ? this.findExported(target, e.name.text) : null
    }
    return null
  }

  /** A string known at analysis time: literals, templates of constants, `+`, consts (also imported ones). */
  constString(node: T.Node | undefined, depth = 0): string | null {
    if (!node || depth > 8) return null
    const ts = this.ts
    const n = this.ast.unwrap(node)
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text
    if (ts.isTemplateExpression(n)) {
      let out = n.head.text
      for (const span of n.templateSpans) {
        const v = this.constString(span.expression, depth + 1)
        if (v === null) return null
        out += v + span.literal.text
      }
      return out
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const a = this.constString(n.left, depth + 1)
      const b = this.constString(n.right, depth + 1)
      return a !== null && b !== null ? a + b : null
    }
    if (ts.isIdentifier(n)) {
      const d = this.resolveIdent(n, n.text)
      return d?.init ? this.constString(d.init, depth + 1) : null
    }
    if (ts.isPropertyAccessExpression(n)) {
      const d = this.resolveExpr(n)
      if (d?.init) return this.constString(d.init, depth + 1)
      if (ts.isIdentifier(n.expression)) {
        const holder = this.resolveIdent(n, n.expression.text)
        const prop = holder?.init ? this.ast.objectProp(holder.init, n.name.text) : undefined
        if (prop) return this.constString(prop, depth + 1)
      }
    }
    return null
  }

  // ---- stage 2 helpers (flows) ----

  /** The import binding of `name` in `file` (module specifier and imported name), if any. */
  importOf(file: string, name: string): { spec: string; name: string } | null {
    return this.fileSyms(file).imports.get(name) ?? null
  }

  /** True when the specifier points to a file of the project (relative, tsconfig alias) or to a workspace package. */
  isProjectSpec(fromFile: string, spec: string): boolean {
    if (spec.startsWith(".")) return true
    if (this.resolveImport(fromFile, spec)) return true
    for (const name of this.packages.keys()) if (spec === name || spec.startsWith(`${name}/`)) return true
    return false
  }

  /** A top-level declaration of that name in any scanned file; exported ones first, null when none or ambiguous. */
  findGlobalDecl(name: string): Decl | null {
    const found: { decl: Decl; exported: boolean }[] = []
    for (const file of this.files.keys()) {
      const s = this.fileSyms(file)
      const d = s.decls.get(name)
      if (d) found.push({ decl: d, exported: [...s.exports.values()].includes(name) })
    }
    const exp = found.filter((f) => f.exported)
    const pick = exp.length > 0 ? exp : found
    return pick.length === 1 ? pick[0]!.decl : null
  }

  private unwrapFrozen(node: T.Node | undefined): T.Node | undefined {
    if (!node) return undefined
    const ts = this.ts
    let n = this.ast.unwrap(node)
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "freeze" && n.arguments[0]) n = this.ast.unwrap(n.arguments[0])
    return n
  }

  /** `Obj.member` or `ns.member`: the function or initializer behind it (an object-literal member, or an exported const of a namespace import). */
  memberDecl(expr: T.Node): { file: string; fn?: FnLike; init?: T.Expression } | null {
    const ts = this.ts
    const e = this.ast.unwrap(expr)
    if (!ts.isPropertyAccessExpression(e) || !ts.isIdentifier(e.expression)) return null
    const viaNs = this.resolveExpr(e)
    if (viaNs) return { file: viaNs.file, fn: viaNs.fn, init: viaNs.init }
    const holder = this.resolveIdent(e, e.expression.text)
    const obj = this.unwrapFrozen(holder?.init)
    if (!holder || !obj || !ts.isObjectLiteralExpression(obj)) return null
    for (const p of obj.properties) {
      if (ts.isMethodDeclaration(p) && this.ast.propKey(p.name) === e.name.text) return { file: holder.file, fn: p }
      if (ts.isPropertyAssignment(p) && this.ast.propKey(p.name) === e.name.text) return { file: holder.file, fn: this.ast.fnOfExpr(p.initializer), init: p.initializer }
      if (ts.isShorthandPropertyAssignment(p) && p.name.text === e.name.text) {
        const d = this.resolveIdent(p.name, p.name.text)
        return d ? { file: d.file, fn: d.fn, init: d.init } : null
      }
    }
    return null
  }

  /** The number behind an expression: literals, consts, `Obj.MEMBER` of an object-literal registry. */
  constNumber(node: T.Node | undefined, depth = 0): number | null {
    if (!node || depth > 6) return null
    const ts = this.ts
    const n = this.ast.unwrap(node)
    if (ts.isNumericLiteral(n)) return Number(n.text)
    if (ts.isIdentifier(n)) {
      const d = this.resolveIdent(n, n.text)
      return d?.init ? this.constNumber(d.init, depth + 1) : null
    }
    if (ts.isPropertyAccessExpression(n)) {
      const m = this.memberDecl(n)
      if (m?.init) return this.constNumber(m.init, depth + 1)
      const d = this.resolveExpr(n.expression)
      const obj = this.unwrapFrozen(d?.init)
      const prop = obj ? this.ast.objectProp(obj, n.name.text) : undefined
      return prop ? this.constNumber(prop, depth + 1) : null
    }
    return null
  }

  /**
   * A URL as a template: literals and templates are text, parts that are not constant become `{name}`, environment
   * values become `{$NAME}`. Identifiers and `Obj.member` / `Obj.member(args)` are followed up to 3 hops (the catalog
   * `API_ROUTES.order(id)` registry shape). Null when nothing is known about the expression.
   */
  evalUrl(node: T.Node | undefined, depth = 0, params?: Map<string, string>): string | null {
    if (!node || depth > 3) return null
    const ts = this.ts
    const n = this.ast.unwrap(node)
    const part = (e: T.Node): string => {
      const v = this.evalUrl(e, depth, params)
      if (v !== null) return v
      const u = this.ast.unwrap(e)
      if (ts.isIdentifier(u)) return `{${u.text}}`
      if (ts.isPropertyAccessExpression(u)) return `{${u.name.text}}`
      return "{param}"
    }
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text
    if (ts.isTemplateExpression(n)) return n.head.text + n.templateSpans.map((s) => part(s.expression) + s.literal.text).join("")
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) return part(n.left) + part(n.right)
    if (ts.isIdentifier(n)) {
      const p = params?.get(n.text)
      if (p !== undefined) return p
      const d = this.resolveIdent(n, n.text)
      return d?.init ? this.evalUrl(d.init, depth + 1) : null
    }
    if (ts.isPropertyAccessExpression(n)) {
      const env = /^(?:process\.env|import\.meta\.env|(?:\w+\.)?env)\.([A-Za-z_]\w*)$/.exec(n.getText())
      if (env) return `{$${env[1]}}`
      const m = this.memberDecl(n)
      if (m?.init) return this.evalUrl(m.init, depth + 1)
      const d = this.resolveExpr(n)
      if (d?.init) return this.evalUrl(d.init, depth + 1)
      const root = this.ast.unwrap(n.expression)
      if (ts.isIdentifier(root)) {
        const holder = this.resolveIdent(n, root.text)
        const prop = holder?.init ? this.ast.objectProp(holder.init, n.name.text) : undefined
        if (prop) return this.evalUrl(prop, depth + 1)
      }
      return null
    }
    if (ts.isCallExpression(n)) {
      const callee = this.ast.unwrap(n.expression)
      let fn: FnLike | undefined
      if (ts.isIdentifier(callee)) {
        if (/^(encodeURIComponent|encodeURI|String)$/.test(callee.text) && n.arguments[0]) return part(n.arguments[0])
        fn = this.resolveIdent(callee, callee.text)?.fn
      } else if (ts.isPropertyAccessExpression(callee)) fn = this.memberDecl(callee)?.fn
      if (!fn) return null
      const body = (fn as T.FunctionLikeDeclaration).body
      let ret: T.Node | undefined = body
      if (body && ts.isBlock(body)) {
        ret = undefined
        for (const st of body.statements) if (ts.isReturnStatement(st) && st.expression) ret = st.expression
      }
      if (!ret) return null
      const map = new Map<string, string>()
      fn.parameters.forEach((p, i) => {
        if (!ts.isIdentifier(p.name)) return
        const arg = n.arguments[i]
        const v = arg ? this.evalUrl(arg, depth + 1, params) : null
        map.set(p.name.text, v !== null && !/\{/.test(v) ? v : `{${p.name.text}}`)
      })
      return this.evalUrl(ret, depth + 1, map)
    }
    return null
  }

  isAbsolutePath = isAbsolute
}
