/**
 * Literal colours, sizes and spacing values written straight into styles and markup instead of tokens: what a design check reads as
 * "raw values". Token declarations (:root, .dark, @theme custom properties) are the source of truth and are never counted.
 */
import type * as T from "typescript"
import { DESIGN_SCAN_LIMITS } from "../../../../shared/design-scan"
import { collectDecls, countLiterals, isCssPath, lineOf, lineStarts, prepareText } from "../../../../shared/design-css"
import type { RawFact } from "./facts"
import type { ScanContext } from "./types"

const MAX_LINES = 20
const SKIP_FILE_RE = /(^|\/)(tailwind\.config\.[a-z]+|(tokens?|theme|colors?|palette)\.(ts|js|mjs|cjs|mts|cts))$|\.stories\.[a-z]+$|\.(test|spec)\.[a-z]+$|(^|\/)__tests__\//
const SPACING_PROP_RE = /^(margin|padding|inset|space)(-|$)|^(gap|row-gap|column-gap|top|right|bottom|left)$/
/** Properties whose bare number in a React style object means pixels. */
const PX_PROP_RE = /^(font-size|width|height|min-width|max-width|min-height|max-height|size|block-size|inline-size|letter-spacing|text-indent|flex-basis|outline-offset|outline-width|border-width|border-(top|right|bottom|left)(-width)?|border(-[a-z]+)*-radius|top|right|bottom|left|inset(-[a-z]+)*|gap|row-gap|column-gap|padding(-[a-z]+)*|margin(-[a-z]+)*)$/
const HAIRLINE_PROP_RE = /^(border(-(top|right|bottom|left))?(-width)?|outline(-width)?)$/
const HEX_ATTR_RE = /color$|^(fill|stroke|background)$/i
const HEX_ATTR_VALUE_RE = /^#([0-9a-fA-F]{3,8})$/

// Tailwind arbitrary values: `hover:bg-[#fff]`, `-mt-[7px]`; underscores stand for spaces
const TW_RE = /(?:^|[\s:!'"`])-?([a-z]+(?:-[a-z]+)*)-\[([^\]\s]+)\]/g
const TW_COLOR = new Set(["bg", "text", "border", "fill", "stroke", "ring", "outline", "shadow", "from", "via", "to", "accent", "caret", "decoration", "divide", "placeholder"])
const TW_SPACING = /^(p[xytrblse]?|m[xytrblse]?|gap(-[xy])?|space-[xy]|inset(-[xy])?|top|right|bottom|left|start|end|scroll-[mp][xytrblse]?)$/
const TW_SIZE = /^(w|h|min-w|max-w|min-h|max-h|size|text|leading|tracking|basis|indent|blur|outline|ring|border(-[trblxyse])?|rounded(-[a-z]{1,2})?)$/

const kebab = (name: string): string => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)

interface Tally { colors: number; sizes: number; spacing: number; lines: Set<number> }

function add(t: Tally, kind: "colors" | "sizes" | "spacing", count: number, line: number): void {
  if (count <= 0) return
  t[kind] += count
  t.lines.add(line)
}

/** One CSS declaration: colours, and pixels as spacing or sizes by property. */
function addDecl(t: Tally, prop: string, value: string, line: number): void {
  const { colors, pixels } = countLiterals(prop, value)
  add(t, "colors", colors, line)
  add(t, SPACING_PROP_RE.test(prop) ? "spacing" : "sizes", pixels, line)
}

export function scanRawValues(ctx: ScanContext): { raw: RawFact[] } {
  const ts = ctx.ts
  const found: RawFact[] = []

  for (const f of ctx.files) {
    if ((f.kind !== "style" && f.kind !== "source") || SKIP_FILE_RE.test(f.path)) continue
    if (ctx.expired()) { ctx.coverage.truncated = true; ctx.warn("The time budget ran out while counting raw values"); break }
    const text = ctx.text(f.path)
    if (text === undefined) continue
    const t: Tally = { colors: 0, sizes: 0, spacing: 0, lines: new Set() }
    try {
      // (a) style files and <style> blocks
      if (isCssPath(f.path) || text.includes("<style")) {
        const prepared = prepareText(text, f.path)
        const starts = lineStarts(prepared)
        for (const d of collectDecls(f.path, prepared)) {
          if (d.inToken && d.prop.startsWith("--")) continue
          addDecl(t, d.prop, d.value, lineOf(starts, d.valueStart))
        }
      }
      // (b) style objects, colour attributes and Tailwind arbitrary values
      if (f.kind === "source" && ts) {
        const sf = ctx.sourceFile(f.path)
        if (sf) scanSource(ts, sf, t)
      }
    } catch (error) {
      ctx.warn(`Raw values of ${f.path} could not be read: ${error instanceof Error ? error.message : "unknown error"}`)
      continue
    }
    if (t.colors + t.sizes + t.spacing === 0) continue
    found.push({ file: f.path, colors: t.colors, sizes: t.sizes, spacing: t.spacing, lines: [...t.lines].sort((a, b) => a - b).slice(0, MAX_LINES) })
  }

  let raw = found
  if (found.length > DESIGN_SCAN_LIMITS.rawValues) {
    // keep the files with the most literals; the rest is reported, not guessed
    raw = [...found]
      .sort((a, b) => (b.colors + b.sizes + b.spacing) - (a.colors + a.sizes + a.spacing) || (a.file < b.file ? -1 : 1))
      .slice(0, DESIGN_SCAN_LIMITS.rawValues)
    ctx.coverage.truncated = true
    ctx.warn(`Raw values: only the ${DESIGN_SCAN_LIMITS.rawValues} files with the most literals are listed`)
  }
  raw.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
  return { raw }
}

function scanSource(ts: typeof T, sf: T.SourceFile, t: Tally): void {
  const lineAt = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line + 1

  /** String literals an expression can evaluate to (through ?:, &&, ||, ??), with the node for the line. */
  const strings = (expr: T.Expression, out: T.Expression[] = [], depth = 0): T.Expression[] => {
    if (depth > 6) return out
    if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)) return strings(expr.expression, out, depth + 1)
    if (ts.isConditionalExpression(expr)) { strings(expr.whenTrue, out, depth + 1); strings(expr.whenFalse, out, depth + 1) }
    else if (ts.isBinaryExpression(expr)) { strings(expr.left, out, depth + 1); strings(expr.right, out, depth + 1) }
    else out.push(expr)
    return out
  }

  const styleObject = (obj: T.ObjectLiteralExpression): void => {
    for (const p of obj.properties) {
      if (!ts.isPropertyAssignment(p)) continue
      const key = ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) ? p.name.text : null
      if (!key) continue
      const prop = key.startsWith("--") ? key : kebab(key)
      if (prop.startsWith("--")) continue
      for (const v of strings(p.initializer)) {
        const line = lineAt(v.getStart(sf))
        if (ts.isStringLiteral(v) || ts.isNoSubstitutionTemplateLiteral(v)) addDecl(t, prop, v.text, line)
        else {
          const neg = ts.isPrefixUnaryExpression(v) && v.operator === ts.SyntaxKind.MinusToken
          const num = neg ? (v as T.PrefixUnaryExpression).operand : v
          if (!ts.isNumericLiteral(num) || !PX_PROP_RE.test(prop)) continue
          const n = Number(num.text)
          if (n === 0 || (n === 1 && HAIRLINE_PROP_RE.test(prop))) continue
          add(t, SPACING_PROP_RE.test(prop) ? "spacing" : "sizes", 1, line)
        }
      }
    }
  }

  const tailwind = (text: string, startLine: number): void => {
    TW_RE.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = TW_RE.exec(text))) {
      const util = m[1]!
      const value = m[2]!.replace(/_/g, " ")
      const line = startLine + (text.slice(0, m.index).match(/\n/g)?.length ?? 0)
      if (TW_COLOR.has(util)) add(t, "colors", countLiterals("color", value).colors, line)
      if (TW_SPACING.test(util)) add(t, "spacing", countLiterals("padding", value).pixels, line)
      else if (TW_SIZE.test(util)) add(t, "sizes", countLiterals(util.startsWith("border") || util === "outline" || util === "ring" ? "border" : "width", value).pixels, line)
    }
  }

  const visit = (n: T.Node): void => {
    if (ts.isJsxAttribute(n) && n.initializer) {
      const name = ts.isIdentifier(n.name) ? n.name.text : ""
      if (name === "style" && ts.isJsxExpression(n.initializer) && n.initializer.expression) {
        for (const e of strings(n.initializer.expression)) if (ts.isObjectLiteralExpression(e)) styleObject(e)
      } else if (HEX_ATTR_RE.test(name)) {
        const lit = ts.isStringLiteral(n.initializer) ? n.initializer
          : ts.isJsxExpression(n.initializer) && n.initializer.expression && ts.isStringLiteral(n.initializer.expression) ? n.initializer.expression : null
        const hex = lit ? HEX_ATTR_VALUE_RE.exec(lit.text) : null
        if (lit && hex && [3, 4, 6, 8].includes(hex[1]!.length)) add(t, "colors", 1, lineAt(lit.getStart(sf)))
      }
    }
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
      if (n.text.includes("-[")) tailwind(n.text, lineAt(n.getStart(sf)))
    } else if (ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) {
      if (n.text.includes("-[")) tailwind(n.text, lineAt(n.getStart(sf)))
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
}
