/**
 * Design tokens of the code: CSS custom properties declared in token scopes (:root, .dark, [data-theme], @theme ...) and the static
 * literals of a Tailwind config's theme. One ScanToken per (name, app) with the light, dark and default values merged. Read-only, never throws.
 */
import type * as T from "typescript"
import { collectDecls, isCssPath, lineOf, lineStarts, prepareText } from "../../../../shared/design-css"
import { DESIGN_SCAN_LIMITS, scanId, type ScanToken } from "../../../../shared/design-scan"
import { parseColor } from "./colors"
import type { ScanContext, ScanFile, TS } from "./types"

type Kind = NonNullable<ScanToken["kind"]>
type Where = { file: string; line: number }
interface Acc {
  name: string
  app: string
  light?: string
  dark?: string
  def?: string
  defSource?: Where
  firstSource?: Where
  kind: Kind
}

const L = DESIGN_SCAN_LIMITS
const clean = (v: string): string => v.trim().replace(/\s+/g, " ").slice(0, L.value).trim()
const INTERNAL = /^--(tw|radix)/
const NOT_COLOR_NAME = /(radius|space|spacing|gap|gutter|size|width|height|font|text|shadow|duration|ease|z-|leading|tracking|opacity|blur|breakpoint|container)/
const FONT_STACK = /(^|,)\s*("[^"]+"|'[^']+'|serif|sans-serif|monospace|system-ui|ui-sans-serif|ui-serif|ui-monospace|cursive|fantasy)\s*(,|$)/i
const FONT_NOT_FAMILY = /^--font-(size|weight|leading|line|style|feature|variation|stretch)/

const colorOf = (value: string, name: string) => parseColor(value) ?? (NOT_COLOR_NAME.test(name) ? null : parseColor(value, { hslTriplet: true }))

/** The kind of a CSS custom property from its name first, then its values. */
function cssKind(name: string, values: string[]): Kind {
  if (name.startsWith("--radius")) return "radius"
  if (name.startsWith("--spacing") || name.startsWith("--space-") || name.startsWith("--gutter") || name.startsWith("--gap")) return "space"
  if (name.startsWith("--color-")) return "color"
  if (name.startsWith("--font-")) return FONT_NOT_FAMILY.test(name) ? "other" : "font"
  if (values.some((v) => colorOf(v, name))) return "color"
  if (!name.startsWith("--text-") && values.some((v) => FONT_STACK.test(v) && !/^var\(/.test(v))) return "font"
  return "other"
}

/** Ranges (offsets of `{` .. matching `}`) of `@media (prefers-color-scheme: light)` blocks: the parser only keeps the innermost selector. */
function lightMediaRanges(text: string): Array<[number, number]> {
  const out: Array<[number, number]> = []
  const re = /@media[^{;]*prefers-color-scheme\s*:\s*light[^{;]*\{/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) && out.length < 50) {
    const open = m.index + m[0].length - 1
    let depth = 0
    let end = text.length
    for (let i = open; i < text.length; i++) {
      const c = text[i]
      if (c === "{") depth++
      else if (c === "}" && --depth === 0) { end = i; break }
    }
    out.push([open, end])
    re.lastIndex = open + 1
  }
  return out
}

const LIGHT_SELECTOR = /\.light\b|data-(?:theme|mode|color-scheme)\s*=\s*["']?light/i
const NOT_DARK = /:not\([^)]*dark/i

export function extractTokens(ctx: ScanContext): { tokens: ScanToken[] } {
  const acc = new Map<string, Acc>()
  const upsert = (name: string, app: string, kind: Kind): Acc => {
    const key = `${name}\u0000${app}`
    let a = acc.get(key)
    if (!a) { a = { name, app, kind }; acc.set(key, a) }
    return a
  }
  let stopped = false
  const expired = (): boolean => {
    if (stopped) return true
    if (!ctx.expired()) return false
    stopped = true
    ctx.coverage.truncated = true
    ctx.warn("The time budget ran out while reading design tokens: some tokens may be missing")
    return true
  }

  const cssValues = new Map<string, string[]>()
  for (const f of ctx.files) {
    if (f.kind !== "style" || !isCssPath(f.path)) continue
    if (expired()) break
    try {
      const raw = ctx.text(f.path)
      if (raw === undefined) continue
      const text = prepareText(raw, f.path)
      const starts = lineStarts(text)
      const light = lightMediaRanges(text)
      const app = ctx.appOf(f.path)?.id ?? ""
      for (const d of collectDecls(f.path, text)) {
        if (!d.inToken || d.inline || !d.prop.startsWith("--") || INTERNAL.test(d.prop) || d.prop.length > L.name) continue
        const value = clean(d.value)
        if (!value) continue
        const sel = d.selector ?? ""
        const dark = d.dark && !NOT_DARK.test(sel)
        const isLight = !dark && (LIGHT_SELECTOR.test(sel) || light.some(([a, b]) => d.valueStart > a && d.valueStart < b))
        const at: Where = { file: f.path, line: lineOf(starts, d.valueStart) }
        const a = upsert(d.prop, app, "other")
        const slot = dark ? "dark" : isLight ? "light" : "def"
        if (a[slot] === undefined) {
          a[slot] = value
          if (slot === "def") a.defSource = at
        }
        a.firstSource ??= at
        const key = `${d.prop}\u0000${app}`
        const list = cssValues.get(key) ?? []
        list.push(value)
        cssValues.set(key, list)
      }
    } catch (e) {
      ctx.warn(`Could not read tokens of ${f.path}: ${e instanceof Error ? e.message : "error"}`)
    }
  }
  for (const [key, a] of acc) a.kind = cssKind(a.name, cssValues.get(key) ?? [])

  const ts = ctx.ts
  if (ts) {
    for (const f of ctx.files) {
      if (f.kind !== "config" || !/^tailwind\.config\.(ts|js|mjs|cjs)$/.test(f.path.split("/").pop() ?? "")) continue
      if (expired()) break
      try { readTailwindConfig(ts, ctx, f, upsert) } catch (e) {
        ctx.warn(`Could not read the Tailwind config ${f.path}: ${e instanceof Error ? e.message : "error"}`)
      }
    }
  }

  let tokens: ScanToken[] = []
  for (const a of acc.values()) {
    const source = a.defSource ?? a.firstSource
    if (!source || (a.def === undefined && a.light === undefined && a.dark === undefined)) continue
    const values: ScanToken["values"] = {}
    if (a.light !== undefined) values.light = a.light
    if (a.dark !== undefined) values.dark = a.dark
    if (a.def !== undefined) values.default = a.def
    tokens.push({ id: scanId("token", a.name, a.app), name: a.name, values, source, kind: a.kind })
  }
  tokens.sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : x.source.file < y.source.file ? -1 : x.source.file > y.source.file ? 1 : 0))
  if (tokens.length > L.tokens) {
    tokens = tokens.slice(0, L.tokens)
    ctx.coverage.truncated = true
    ctx.warn(`More than ${L.tokens} design tokens: only the first ${L.tokens} are listed`)
  }
  return { tokens }
}

// ---- Tailwind config ----
const GROUPS: Record<string, Kind> = { colors: "color", spacing: "space", borderRadius: "radius", fontFamily: "font", fontSize: "other" }

type Upsert = (name: string, app: string, kind: Kind) => Acc

function readTailwindConfig(ts: TS, ctx: ScanContext, f: ScanFile, upsert: Upsert): void {
  const text = ctx.text(f.path)
  if (text === undefined) return
  const kind = /\.(js|mjs|cjs)$/.test(f.path) ? ts.ScriptKind.JS : ts.ScriptKind.TS
  const sf = ts.createSourceFile(f.abs, text, ts.ScriptTarget.Latest, true, kind)
  const app = ctx.appOf(f.path)?.id ?? ""

  const unwrap = (node: T.Node | undefined, depth = 0): T.Node | undefined => {
    let n = node
    while (n && depth++ < 10) {
      if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isTypeAssertionExpression(n) || ts.isNonNullExpression(n) || (ts.isSatisfiesExpression && ts.isSatisfiesExpression(n))) n = n.expression
      else if (ts.isIdentifier(n)) {
        const name = n.text
        let found: T.Node | undefined
        for (const st of sf.statements) {
          if (!ts.isVariableStatement(st)) continue
          for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.name.text === name) found = d.initializer
        }
        n = found
      } else return n
    }
    return undefined
  }

  let root: T.ObjectLiteralExpression | undefined
  for (const st of sf.statements) {
    let expr: T.Expression | undefined
    if (ts.isExportAssignment(st) && !st.isExportEquals) expr = st.expression
    else if (ts.isExportAssignment(st)) expr = st.expression
    else if (ts.isExpressionStatement(st) && ts.isBinaryExpression(st.expression) && st.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken && st.expression.left.getText(sf) === "module.exports") expr = st.expression.right
    if (!expr) continue
    const n = unwrap(expr)
    if (n && ts.isObjectLiteralExpression(n)) { root = n; break }
  }
  if (!root) return

  const keyOf = (p: T.ObjectLiteralElementLike): string | null => {
    if (!ts.isPropertyAssignment(p)) return null
    const n = p.name
    return ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNumericLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) ? n.text : null
  }
  const objectProp = (obj: T.ObjectLiteralExpression, name: string): T.ObjectLiteralExpression | undefined => {
    let out: T.ObjectLiteralExpression | undefined
    for (const p of obj.properties) {
      if (keyOf(p) !== name) continue
      const v = unwrap((p as T.PropertyAssignment).initializer)
      if (v && ts.isObjectLiteralExpression(v)) out = v
    }
    return out
  }
  const lit = (n: T.Node | undefined): string | null => {
    const v = unwrap(n)
    if (!v) return null
    if (ts.isStringLiteral(v) || ts.isNoSubstitutionTemplateLiteral(v)) return v.text
    if (ts.isNumericLiteral(v)) return v.text
    return null
  }
  const lineAt = (n: T.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1

  const emit = (name: string, value: string | null, node: T.Node, group: string) => {
    if (value === null || name.length > L.name) return
    const v = clean(value)
    if (!v) return
    const base = GROUPS[group]!
    const kind: Kind = group === "colors" ? (parseColor(v) ? "color" : "other") : base
    const a = upsert(name, app, kind)
    if (a.def === undefined) { a.def = v; a.defSource = { file: f.path, line: lineAt(node) } }
    a.firstSource ??= { file: f.path, line: lineAt(node) }
  }

  const flatten = (node: T.Node | undefined, path: string, group: string, depth: number): void => {
    const v = unwrap(node)
    if (!v || depth > 6) return
    if (ts.isObjectLiteralExpression(v)) {
      if (group === "fontFamily" && depth > 0) return
      for (const p of v.properties) {
        const k = keyOf(p)
        if (k === null) continue
        flatten((p as T.PropertyAssignment).initializer, k === "DEFAULT" ? path : `${path}.${k}`, group, depth + 1)
      }
      return
    }
    if (ts.isArrayLiteralExpression(v)) {
      if (group === "fontFamily") {
        const parts = v.elements.map((e) => lit(e))
        if (parts.length && parts.every((x): x is string => x !== null)) emit(path, parts.join(", "), v, group)
      } else if (group === "fontSize" && v.elements.length) emit(path, lit(v.elements[0]), v.elements[0]!, group)
      return
    }
    const s = lit(v)
    if (s !== null) emit(path, s, v, group)
  }

  const theme = objectProp(root, "theme")
  if (!theme) return
  const extend = objectProp(theme, "extend")
  for (const group of Object.keys(GROUPS)) {
    const direct = objectProp(theme, group)
    if (direct) flatten(direct, `theme.${group}`, group, 0)
    const ext = extend ? objectProp(extend, group) : undefined
    if (ext) flatten(ext, `theme.extend.${group}`, group, 0)
  }
}
