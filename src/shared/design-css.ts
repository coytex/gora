/**
 * CSS token inventory and the code.raw-values / css.token-drift checks. Pure functions over supplied file contents
 * (no I/O). The small CSS scanner here is also used by design-lint.ts. Inputs are agent-written code: every scan is
 * linear, a file is capped at MAX_FILE_CHARS and every returned list at MAX_ITEMS.
 */
import { effectiveSeverity, type DesignManifest } from "./design"
import type { DesignFinding } from "./design-findings"

export const MAX_FILE_CHARS = 200_000
export const MAX_ITEMS = 200

// ---- scanning helpers (shared with design-lint.ts) ----
export const isCssPath = (path: string): boolean => /\.(css|scss|sass|less|pcss|postcss)$/i.test(path)

const blankKeepNewlines = (s: string): string => s.replace(/[^\n]/g, " ")

const isLineCommentPath = (path: string): boolean => /\.(scss|sass|less)$/i.test(path)

/** One linear pass: blanks [open..close] spans (to the end when unterminated); pieces are joined once. */
function blankSpans(text: string, open: string, close: string): string {
  let a = text.indexOf(open)
  if (a < 0) return text
  const parts: string[] = []
  let pos = 0
  while (a >= 0) {
    const b = text.indexOf(close, a + open.length)
    const end = b < 0 ? text.length : b + close.length
    parts.push(text.slice(pos, a), blankKeepNewlines(text.slice(a, end)))
    pos = end
    a = text.indexOf(open, end)
  }
  parts.push(text.slice(pos))
  return parts.join("")
}

/** Block and // comments in one pass, skipping strings and url(...) so `//` there stays (SCSS/LESS only). */
function blankWithLineComments(text: string): string {
  const parts: string[] = []
  const n = text.length
  let pos = 0
  let i = 0
  const blank = (from: number, to: number): void => {
    parts.push(text.slice(pos, from), blankKeepNewlines(text.slice(from, to)))
    pos = to
  }
  while (i < n) {
    const c = text.charCodeAt(i)
    if (c === 34 || c === 39) { // quoted string: ends at the matching quote or the line end
      i++
      while (i < n) {
        const d = text.charCodeAt(i)
        if (d === 92) { i += 2; continue }
        if (d === c) { i++; break }
        if (d === 10) break
        i++
      }
    } else if (c === 47 && text.charCodeAt(i + 1) === 42) { // block comment
      const b = text.indexOf("*/", i + 2)
      const end = b < 0 ? n : b + 2
      blank(i, end)
      i = end
    } else if (c === 47 && text.charCodeAt(i + 1) === 47) { // line comment
      let end = text.indexOf("\n", i)
      if (end < 0) end = n
      blank(i, end)
      i = end
    } else if ((c === 117 || c === 85) && text.slice(i, i + 4).toLowerCase() === "url(" && !/[\w-]/.test(text[i - 1] ?? " ")) {
      const b = text.indexOf(")", i + 4)
      i = b < 0 ? n : b + 1
    } else i++
  }
  if (pos === 0) return text
  parts.push(text.slice(pos))
  return parts.join("")
}

/**
 * Replaces block comments (and HTML comments) by spaces, keeping every offset and newline. With lineComments
 * (SCSS/LESS files only) `//` comments to the end of the line go too.
 */
export function stripComments(text: string, lineComments = false): string {
  const block = lineComments ? blankWithLineComments(text) : blankSpans(text, "/*", "*/")
  return blankSpans(block, "<!--", "-->")
}

export function lineStarts(text: string): number[] {
  const starts = [0]
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1)
  return starts
}
/** 1-based line of an offset. */
export function lineOf(starts: readonly number[], offset: number): number {
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (starts[mid] <= offset) lo = mid
    else hi = mid - 1
  }
  return lo + 1
}

export interface Range { start: number; end: number }

/** The inner ranges of <tag ...>…</tag> blocks (case-insensitive). */
export function tagBlocks(text: string, tag: string): Range[] {
  const lower = text.toLowerCase()
  const out: Range[] = []
  let from = 0
  while (out.length < 500) {
    const a = lower.indexOf("<" + tag, from)
    if (a < 0) break
    const next = lower.charCodeAt(a + tag.length + 1)
    if (next !== 62 && next !== 32 && next !== 9 && next !== 10 && next !== 13 && next !== 47) { from = a + 1; continue }
    const gt = lower.indexOf(">", a)
    if (gt < 0) break
    const close = lower.indexOf("</" + tag, gt)
    const end = close < 0 ? text.length : close
    out.push({ start: gt + 1, end })
    from = end
  }
  return out
}

/** Replaces the inner content of the given ranges with spaces (offsets and newlines kept). */
export function blankRanges(text: string, ranges: readonly Range[]): string {
  let out = ""
  let pos = 0
  for (const r of ranges) {
    out += text.slice(pos, r.start) + blankKeepNewlines(text.slice(r.start, r.end))
    pos = r.end
  }
  return out + text.slice(pos)
}

/** The parts of a file that are CSS: the whole file for stylesheets, the <style> blocks otherwise. */
export function cssRegions(path: string, text: string): Range[] {
  return isCssPath(path) ? [{ start: 0, end: text.length }] : tagBlocks(text, "style")
}

export interface CssDecl {
  prop: string
  value: string
  /** Offset of the value's first character. */
  valueStart: number
  /** Offset just after the declaration. */
  end: number
  /** Declared inside a token scope (:root, html, [data-theme], .dark, @theme …). */
  inToken: boolean
  /** Inside a dark scope. */
  dark: boolean
  /** Id of the enclosing block (the offset of its `{`; inline style="" gets the attribute offset). */
  block: number
  inline: boolean
  /** Prelude text of the innermost block, trimmed, at most 120 chars (absent for inline style=""). */
  selector?: string
}

const hasHtmlSegment = (sel: string): boolean => {
  for (const seg of sel.split(/[,\s>+~]+/)) {
    if (seg === "html" || seg.startsWith("html[") || seg.startsWith("html.") || seg.startsWith("html:")) return true
  }
  return false
}
export function isTokenSelector(selector: string): boolean {
  const s = selector.toLowerCase()
  return (
    s.includes(":root") || s.includes("@theme") || s.includes("[data-theme") || s.includes("[data-mode") ||
    s.includes("[data-color-scheme") || s.includes(".dark") || s.includes(".light") || s.includes(":host") || hasHtmlSegment(s)
  )
}

const PROP_RE = /^-{0,2}[A-Za-z_][\w-]*$/

/** Parses declarations out of comment-stripped CSS. `base` is the offset of `text` inside the file. */
export function parseCssDecls(text: string, base = 0, inline = false): CssDecl[] {
  const decls: CssDecl[] = []
  const stack: { token: boolean; dark: boolean; id: number; selector?: string }[] = inline ? [{ token: false, dark: false, id: base }] : []
  let depth = 0
  let begin = 0
  const n = text.length
  const flush = (a: number, b: number): void => {
    if (!stack.length || decls.length >= 20_000) return
    const s = text.slice(a, b)
    const idx = s.indexOf(":")
    if (idx < 1 || idx > 100) return
    const prop = s.slice(0, idx).trim()
    if (!PROP_RE.test(prop)) return
    const rest = s.slice(idx + 1)
    const value = rest.trim()
    if (!value) return
    const top = stack[stack.length - 1]
    decls.push({
      prop: prop.startsWith("--") ? prop : prop.toLowerCase(),
      value,
      valueStart: base + a + idx + 1 + (rest.length - rest.trimStart().length),
      end: base + b,
      inToken: top.token,
      dark: stack.some((e) => e.dark),
      block: top.id,
      inline,
      ...(top.selector !== undefined ? { selector: top.selector } : {}),
    })
  }
  for (let i = 0; i < n; i++) {
    const c = text[i]
    if (c === '"' || c === "'") {
      let j = i + 1
      while (j < n && text[j] !== c && text[j] !== "\n") { if (text[j] === "\\") j++; j++ }
      i = j
    } else if (c === "(") depth++
    else if (c === ")") depth = Math.max(0, depth - 1)
    else if (depth === 0) {
      if (c === "{") {
        const prelude = text.slice(begin, i).trim()
        if (stack.length > 60) return decls
        stack.push({ token: isTokenSelector(prelude), dark: prelude.toLowerCase().includes("dark"), id: base + i, selector: prelude.slice(0, 120) })
        begin = i + 1
      } else if (c === "}") {
        flush(begin, i)
        if (!inline || stack.length > 1) stack.pop()
        begin = i + 1
      } else if (c === ";") {
        flush(begin, i)
        begin = i + 1
      }
    }
  }
  flush(begin, n)
  return decls
}

const STYLE_ATTR_RE = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/g

/** Every declaration of a file: stylesheet rules, <style> blocks and inline style="" attributes. `text` must be comment-stripped. */
export function collectDecls(path: string, text: string): CssDecl[] {
  const out: CssDecl[] = []
  for (const r of cssRegions(path, text)) out.push(...parseCssDecls(text.slice(r.start, r.end), r.start))
  if (!isCssPath(path)) {
    STYLE_ATTR_RE.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = STYLE_ATTR_RE.exec(text)) && out.length < 40_000) {
      const g = m[1] ?? m[2] ?? ""
      out.push(...parseCssDecls(g, m.index + m[0].length - 1 - g.length, true))
    }
  }
  return out
}

export const prepareText = (content: string, path?: string): string =>
  stripComments(content.length > MAX_FILE_CHARS ? content.slice(0, MAX_FILE_CHARS) : content, path !== undefined && isLineCommentPath(path))

// ---- literals ----
const HEX_VALUE_RE = /#([0-9a-fA-F]{3,8})(?![\w-])/g
const COLOR_FN_RE = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(([^()]*)\)/gi
const PX_RE = /(\d+(?:\.\d+)?|\.\d+)px\b/g
const NAMED_COLORS = new Set([
  "red", "blue", "white", "black", "green", "yellow", "orange", "purple", "pink", "gray", "grey", "silver", "gold", "navy", "teal",
  "cyan", "magenta", "brown", "maroon", "lime", "olive", "aqua", "fuchsia", "indigo", "violet", "crimson", "coral", "tomato", "salmon",
  "khaki", "beige", "ivory", "lavender", "turquoise", "plum", "orchid", "tan", "azure",
])
const COLOR_PROPS = new Set(["background", "fill", "stroke", "box-shadow", "text-shadow", "text-decoration", "column-rule", "filter"])
const takesColor = (prop: string): boolean =>
  prop.includes("color") || prop.startsWith("border") || prop.startsWith("outline") || prop.startsWith("background") || COLOR_PROPS.has(prop)
const isHairlineProp = (prop: string): boolean => prop.startsWith("border") || prop.startsWith("outline") || prop === "box-shadow"

const stripUrls = (v: string): string => {
  let out = ""
  let pos = 0
  for (;;) {
    const a = v.toLowerCase().indexOf("url(", pos)
    if (a < 0) break
    const b = v.indexOf(")", a)
    out += v.slice(pos, a)
    pos = b < 0 ? v.length : b + 1
  }
  return out + v.slice(pos)
}

/** Counts the literal colours and pixel values of one declaration value. */
export function countLiterals(prop: string, value: string): { colors: number; pixels: number } {
  const v = stripUrls(value)
  let colors = 0
  let pixels = 0
  for (const m of v.matchAll(HEX_VALUE_RE)) if ([3, 4, 6, 8].includes(m[1].length)) colors++
  for (const m of v.matchAll(COLOR_FN_RE)) if (!m[1].includes("var(") && /\d/.test(m[1])) colors++
  if (takesColor(prop)) {
    for (const m of v.matchAll(/[A-Za-z-]+/g)) {
      if (!m[0].startsWith("-") && NAMED_COLORS.has(m[0].toLowerCase())) colors++
    }
  }
  const hairline = isHairlineProp(prop)
  for (const m of v.matchAll(PX_RE)) {
    const num = Number(m[1])
    if (num === 0 || (num === 1 && hairline)) continue
    pixels++
  }
  return { colors, pixels }
}

// ---- inventory ----
export interface CssInventory {
  declared: string[]
  referenced: string[]
  undeclaredReferenced: string[]
  unused: string[]
  literals: { colors: number; pixels: number }
  byFile: Record<string, { colors: number; pixels: number }>
}

const VAR_REF_RE = /var\(\s*(--[A-Za-z0-9_-]+)/g
const cap = <T>(a: readonly T[]): T[] => a.slice(0, MAX_ITEMS)

interface CssAnalysis {
  inventory: CssInventory
  /** Declarations of custom properties: name -> values per scope, from the token scopes. */
  tokenValues: Map<string, { light?: string; dark?: string; any?: string }>
  firstRef: Map<string, string>
  /** path -> lines of declarations with literals. */
  literalLines: Map<string, number[]>
}

function analyze(files: readonly { path: string; content: string }[]): CssAnalysis {
  const declared = new Set<string>()
  const referenced = new Set<string>()
  const firstRef = new Map<string, string>()
  const tokenValues: CssAnalysis["tokenValues"] = new Map()
  const literalLines = new Map<string, number[]>()
  const byFile: CssInventory["byFile"] = {}
  const total = { colors: 0, pixels: 0 }
  for (const f of files) {
    const text = prepareText(f.content, f.path)
    const starts = lineStarts(text)
    const counts = { colors: 0, pixels: 0 }
    const lines: number[] = []
    for (const d of collectDecls(f.path, text)) {
      if (d.prop.startsWith("--")) {
        declared.add(d.prop)
        if (d.inToken) {
          const e = tokenValues.get(d.prop) ?? {}
          e.any = d.value
          if (d.dark) e.dark = d.value
          else e.light = d.value
          tokenValues.set(d.prop, e)
          continue
        }
      }
      const c = countLiterals(d.prop, d.value)
      if (c.colors || c.pixels) {
        counts.colors += c.colors
        counts.pixels += c.pixels
        lines.push(lineOf(starts, d.valueStart))
      }
    }
    VAR_REF_RE.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = VAR_REF_RE.exec(text))) {
      referenced.add(m[1])
      if (!firstRef.has(m[1])) firstRef.set(m[1], `${f.path}:${lineOf(starts, m.index)}`)
    }
    byFile[f.path] = counts
    total.colors += counts.colors
    total.pixels += counts.pixels
    literalLines.set(f.path, lines)
  }
  const sorted = (s: Iterable<string>): string[] => [...s].sort()
  return {
    inventory: {
      declared: cap(sorted(declared)),
      referenced: cap(sorted(referenced)),
      undeclaredReferenced: cap(sorted([...referenced].filter((n) => !declared.has(n)))),
      unused: cap(sorted([...declared].filter((n) => !referenced.has(n)))),
      literals: total,
      byFile,
    },
    tokenValues,
    firstRef,
    literalLines,
  }
}

export function cssInventory(files: readonly { path: string; content: string }[]): CssInventory {
  return analyze(files).inventory
}

// ---- brand tokens vs CSS ----
export interface BrandTokenView { key: string; type: string; value?: string; themes?: { light: string; dark: string } }

/** "token:color.accent" -> "--color-accent". */
export function cssVarNameOfToken(key: string): string {
  return "--" + key.replace(/^token:/, "").replace(/\./g, "-")
}

function normalizeValue(v: string): string {
  let s = v.trim().toLowerCase().replace(/\s*!important\s*$/, "").replace(/\s+/g, " ")
  s = s.replace(/#([0-9a-f]{3,4})(?![\w-])/g, (_m, h: string) => "#" + [...h].map((c) => c + c).join(""))
  s = s.replace(/(-?(?:\d+\.\d+|\d+|\.\d+))(rem|px)(?![\w-])/g, (_m, num: string, unit: string) => {
    const px = unit === "rem" ? Number(num) * 16 : Number(num)
    return `${Math.round(px * 1000) / 1000}px`
  })
  return s
}

export interface CssCheckResult {
  inventory: CssInventory
  findings: DesignFinding[]
  statuses: { rawValue: number; tokenDrift: number; undeclared: number }
}

const normPath = (p: string): string => p.replace(/\\/g, "/").replace(/^\.\//, "")

export function checkCssTokens(
  files: readonly { path: string; content: string }[],
  tokens: readonly BrandTokenView[],
  options: { manifest?: Pick<DesignManifest, "checks"> | null; claimedFiles?: readonly string[]; rawBudget?: number } = {},
): CssCheckResult {
  const a = analyze(files)
  const findings: DesignFinding[] = []
  const statuses = { rawValue: 0, tokenDrift: 0, undeclared: 0 }

  // code.raw-values
  const rawSeverity = effectiveSeverity("code.raw-values", options.manifest)
  if (rawSeverity !== "off") {
    const claimed = options.claimedFiles ? new Set(options.claimedFiles.map(normPath)) : null
    const budget = options.rawBudget ?? 0
    for (const f of files) {
      const c = a.inventory.byFile[f.path]
      if (!c || c.colors + c.pixels <= budget) continue
      const lines = [...new Set(a.literalLines.get(f.path) ?? [])].slice(0, 5)
      const severity = rawSeverity === "block" && claimed && !claimed.has(normPath(f.path)) ? "warn" : rawSeverity
      findings.push({
        rule: "code.raw-values",
        severity,
        where: `${f.path}:${lines[0] ?? 1}`,
        // i18n-ignore: status words of a model-facing finding, not UI
        message: `Сырое значение / raw value: ${c.colors} colour and ${c.pixels} pixel literals outside token declarations (lines ${lines.join(", ")})`,
        fix: "Replace literal colours and pixel sizes with var(--token) from the brand tokens (colour, spacing, radius, type size).",
      })
      statuses.rawValue++
      if (findings.length >= MAX_ITEMS) break
    }
  }

  // css.token-drift
  const driftSeverity = effectiveSeverity("css.token-drift", options.manifest)
  if (driftSeverity !== "off") {
    const brandNames = new Set<string>()
    for (const t of tokens) {
      const name = cssVarNameOfToken(t.key)
      brandNames.add(name)
      const css = a.tokenValues.get(name)
      if (!css) continue
      const checks: { theme: string; want: string; have: string | undefined }[] = []
      if (t.themes) {
        checks.push({ theme: "light", want: t.themes.light, have: css.light })
        checks.push({ theme: "dark", want: t.themes.dark, have: css.dark })
      } else if (t.value !== undefined) {
        checks.push({ theme: "", want: t.value, have: css.light ?? css.any })
      }
      for (const c of checks) {
        if (c.have === undefined || normalizeValue(c.have) === normalizeValue(c.want)) continue
        findings.push({
          rule: "css.token-drift",
          severity: driftSeverity,
          where: t.key,
          // i18n-ignore: status words of a model-facing finding, not UI
          message: `Токен разошёлся с CSS / token drifted from CSS: ${name}${c.theme ? ` (${c.theme})` : ""} is ${c.have.trim()} in CSS but ${c.want.trim()} in the brand`,
          fix: `Set ${name} to ${c.want.trim()} in the CSS token scope${c.theme === "dark" ? " of the dark theme" : ""}, or change the brand token if the CSS is the intended value.`,
        })
        statuses.tokenDrift++
      }
    }
    for (const name of a.inventory.undeclaredReferenced) {
      if (brandNames.has(name)) continue
      findings.push({
        rule: "css.token-drift",
        severity: driftSeverity,
        where: a.firstRef.get(name) ?? name,
        // i18n-ignore: status words of a model-facing finding, not UI
        message: `Токен не объявлен / undeclared token: var(${name}) is used but declared nowhere and is not a brand token`,
        fix: `Declare ${name} in a token scope (:root) from a brand token, or use an existing token instead.`,
      })
      statuses.undeclared++
    }
  }
  return { inventory: a.inventory, findings: findings.slice(0, MAX_ITEMS), statuses }
}
