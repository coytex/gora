/**
 * Anti-slop lint over the code of one screen (stage 3 of the design layer). Pure functions, no I/O.
 * Inputs are agent-written code: every file is capped at 200_000 chars, every scan is linear, at most
 * RULE_CAP findings per rule and MAX_ITEMS in total. The idea of the rule list is common practice; patterns and wording are our own.
 */
import { effectiveSeverity, type DesignCheckId, type DesignManifest } from "./design"
import {
  MAX_ITEMS, blankRanges, collectDecls, cssRegions, isCssPath, lineOf, lineStarts, prepareText, tagBlocks, type CssDecl,
} from "./design-css"
import type { DesignFinding } from "./design-findings"

export type LintPriority = "P0" | "P1" | "P2"
export const LINT_PRIORITY_SEVERITY: Record<LintPriority, "block" | "warn" | "hint"> = { P0: "block", P1: "warn", P2: "hint" }

export type LintRuleId = Extract<DesignCheckId, `lint.${string}`>
export const LINT_RULES: readonly { id: LintRuleId; priority: LintPriority }[] = [
  { id: "lint.emoji-icon", priority: "P0" },
  { id: "lint.raw-hex", priority: "P1" },
  { id: "lint.external-image", priority: "P1" },
  { id: "lint.caps-tracking", priority: "P1" },
  { id: "lint.invented-metric", priority: "P1" },
  { id: "lint.placeholder-text", priority: "P1" },
  { id: "lint.accent-overuse", priority: "P1" },
  { id: "lint.img-alt", priority: "P2" },
]

export interface LintFile { path: string; content: string }
export interface LintOptions {
  /** Schema stages 1-2 are not linted: stage < 3 returns [] (default 3). */
  stage?: 1 | 2 | 3
  manifest?: Pick<DesignManifest, "checks"> | null
  /** Names of the accent token as used in code (var(--accent), bg-accent, text-accent …). Default ["accent"]. */
  accentNames?: readonly string[]
  /** Accent uses allowed per screen. Default 2. */
  accentMax?: number
}
export interface LintResult extends DesignFinding { priority: LintPriority; line?: number; snippet?: string }

const RULE_CAP = 5
const LINE_CAP = 2000

interface Hit { path: string; line: number; message: string; fix: string; snippet?: string }

// ---- markup tokenizer ----
type Tok =
  | { kind: "open"; name: string; attrs: string; self: boolean; start: number }
  | { kind: "close"; name: string; start: number }
  | { kind: "text"; start: number; end: number }

const VOID = new Set(["img", "br", "hr", "input", "meta", "link", "source", "area", "base", "col", "embed", "wbr", "track", "param"])
const isAlpha = (c: string | undefined): boolean => c !== undefined && ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z"))
const isNameChar = (c: string): boolean => isAlpha(c) || (c >= "0" && c <= "9") || c === ":" || c === "." || c === "_" || c === "-"

function findTagEnd(text: string, from: number): number {
  const limit = Math.min(text.length, from + 3000)
  let quote = ""
  let brace = 0
  for (let j = from + 1; j < limit; j++) {
    const c = text[j]
    if (quote) { if (c === quote) quote = "" } else if (c === '"' || c === "'") quote = c
    else if (c === "{") brace++
    else if (c === "}") brace--
    else if (c === ">" && brace <= 0) return j
  }
  return -1
}

function tokenize(text: string): Tok[] {
  const toks: Tok[] = []
  let textStart = 0
  let i = 0
  const n = text.length
  while (i < n && toks.length < 50_000) {
    if (text[i] === "<") {
      const closing = text[i + 1] === "/"
      const first = text[i + (closing ? 2 : 1)]
      if (isAlpha(first)) {
        const end = findTagEnd(text, i)
        if (end >= 0) {
          if (i > textStart) toks.push({ kind: "text", start: textStart, end: i })
          let k = i + (closing ? 2 : 1)
          const nameStart = k
          while (k < end && isNameChar(text[k])) k++
          const name = text.slice(nameStart, k)
          if (closing) toks.push({ kind: "close", name, start: i })
          else {
            const attrs = text.slice(k, end)
            toks.push({ kind: "open", name, attrs, self: attrs.trimEnd().endsWith("/"), start: i })
          }
          i = end + 1
          textStart = i
          continue
        }
      }
    }
    i++
  }
  if (n > textStart) toks.push({ kind: "text", start: textStart, end: n })
  return toks
}

// ---- per-file preparation ----
interface Prep {
  path: string
  /** Comments blanked, offsets kept. */
  text: string
  /** <style> and <script> blocks blanked. */
  markup: string
  starts: number[]
  css: boolean
  decls: CssDecl[]
  /** Visible text only: every tag and block replaced by a single space, newlines kept. Empty for stylesheets. */
  visible: string
  toks: Tok[]
}

function prepare(f: LintFile): Prep {
  const text = prepareText(f.content)
  const css = isCssPath(f.path)
  const markup = css ? "" : blankRanges(text, [...tagBlocks(text, "style"), ...tagBlocks(text, "script")].sort((a, b) => a.start - b.start))
  const toks = css ? [] : tokenize(markup)
  let visible = ""
  if (!css) {
    let pos = 0
    for (const t of toks) {
      if (t.kind !== "text") continue
      visible += text.slice(pos, t.start).replace(/[^\n]+/g, " ") + markup.slice(t.start, t.end)
      pos = t.end
    }
    visible += text.slice(pos).replace(/[^\n]+/g, " ")
  }
  return { path: f.path, text, markup, starts: lineStarts(text), css, decls: collectDecls(f.path, text), visible, toks }
}

const snippetAt = (p: Prep, line: number): string => {
  const a = p.starts[line - 1] ?? 0
  const b = p.starts[line] ?? p.text.length
  return p.text.slice(a, b).trim().slice(0, 120)
}
const hit = (p: Prep, offset: number, message: string, fix: string): Hit => {
  const line = lineOf(p.starts, offset)
  return { path: p.path, line, message, fix, snippet: snippetAt(p, line) }
}

// ---- lint.raw-hex ----
const HEX_RE = /#([0-9a-fA-F]{3,8})(?![\w-])/g
const VALUE_PREV = new Set(['"', "'", "`", "(", ":", "=", ",", "["])

function ruleRawHex(p: Prep): Hit[] {
  const hits: Hit[] = []
  const t = p.text
  const scan = (from: number, to: number, cssMode: boolean): void => {
    HEX_RE.lastIndex = from
    let m: RegExpExecArray | null
    while ((m = HEX_RE.exec(t)) && m.index < to && hits.length < 50) {
      const len = m[1].length
      if (m.index + m[0].length > to || ![3, 4, 6, 8].includes(len)) continue
      const prev = t[m.index - 1]
      if (prev !== undefined && (/\w/.test(prev) || prev === "&")) continue
      let k = m.index - 1
      while (k >= 0 && /\s/.test(t[k])) k--
      const before = t.slice(Math.max(0, k - 10), k + 1).replace(/["']$/, "").toLowerCase()
      if (before.endsWith("url(") || before.endsWith("href=") || before.endsWith("href={")) continue
      let e = m.index + m[0].length
      while (e < t.length && /\s/.test(t[e])) e++
      if (t[e] === "{") continue
      if (!cssMode && !VALUE_PREV.has(t[k] ?? "")) continue
      hits.push(hit(p, m.index, `Raw hex colour ${m[0]} outside token declarations`, "Use var(--token) or the token's utility class instead of a literal colour."))
    }
  }
  for (const d of p.decls) {
    if (d.inline || (d.inToken && d.prop.startsWith("--"))) continue
    scan(d.valueStart, d.end, true)
  }
  let pos = 0
  for (const r of cssRegions(p.path, p.text)) {
    if (r.start > pos) scan(pos, r.start, false)
    pos = Math.max(pos, r.end)
  }
  if (pos < t.length) scan(pos, t.length, false)
  return hits.sort((a, b) => a.line - b.line)
}

// ---- lint.external-image ----
const SRC_RE = /\bsrc\s*=\s*\{?\s*["'`]\s*((?:https?:)?\/\/)([^/"'`\s?#]+)/i
const FONT_FILE_RE = /\.(?:woff2?|ttf|otf|eot)(?:[?#]|$)/i

function ruleExternalImage(p: Prep): Hit[] {
  const hits: Hit[] = []
  const fix = "Use a local asset (a file in the project), an inline SVG or a gradient instead of a hotlinked image."
  for (const t of p.toks) {
    if (t.kind !== "open" || (t.name !== "img" && t.name !== "Image")) continue
    const m = SRC_RE.exec(t.attrs)
    if (m) hits.push(hit(p, t.start, `Image loaded from the external host ${m[2]}`, fix))
  }
  const lower = p.text.toLowerCase()
  let from = 0
  while (hits.length < 50) {
    const a = lower.indexOf("url(", from)
    if (a < 0) break
    from = a + 4
    const b = lower.indexOf(")", from)
    const inner = p.text.slice(from, b < 0 ? from + 600 : Math.min(b, from + 600)).trim().replace(/^["']|["']$/g, "")
    const m = /^(?:https?:)?\/\/([^/?#\s]+)/i.exec(inner)
    if (!m || FONT_FILE_RE.test(inner) || /^fonts\.(?:googleapis|gstatic)\.com$/i.test(m[1])) continue
    hits.push(hit(p, a, `CSS image loaded from the external host ${m[1]}`, fix))
  }
  return hits.sort((a, b) => a.line - b.line)
}

// ---- lint.caps-tracking ----
const MIN_TRACKING_EM = 0.06

function trackingPasses(raw: string, vars: Map<string, string>, depth = 0): boolean {
  const v = raw.trim().toLowerCase()
  if (!v) return false
  const vm = /^var\(\s*(--[\w-]+)\s*(?:,\s*([^)]*))?\)$/.exec(v)
  if (vm) {
    const found = vars.get(vm[1])
    if (found !== undefined && depth < 4) return trackingPasses(found, vars, depth + 1)
    return vm[2] !== undefined ? trackingPasses(vm[2], vars, depth + 1) : false
  }
  if (["normal", "0", "none", "initial", "unset", "inherit"].includes(v)) return false
  const nm = /^(-?(?:\d+\.\d+|\d+|\.\d+))(em|rem|px)$/.exec(v)
  if (nm) {
    const num = Number(nm[1])
    return nm[2] === "px" ? num >= 1 : num >= MIN_TRACKING_EM
  }
  if (/^-?(?:\d+\.\d+|\d+|\.\d+)$/.test(v)) return Number(v) >= 1 // a bare number in a JSX style object means px
  return true // calc(), clamp(): the benefit of the doubt
}

const CLASS_ATTR_RE = /\b(?:class|className)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{([^}]{0,2000})\})/g
const CAPS_FIX = "Add letter-spacing of at least 0.06em next to text-transform: uppercase (Tailwind: tracking-wide or wider), or drop the capitals."

function ruleCapsTracking(p: Prep, vars: Map<string, string>): Hit[] {
  const hits: Hit[] = []
  const byBlock = new Map<number, CssDecl[]>()
  for (const d of p.decls) byBlock.set(d.block, [...(byBlock.get(d.block) ?? []), d])
  for (const d of p.decls) {
    if (d.prop !== "text-transform" || !d.value.toLowerCase().includes("uppercase")) continue
    const ls = (byBlock.get(d.block) ?? []).filter((x) => x.prop === "letter-spacing").pop()
    if (ls && trackingPasses(ls.value, vars)) continue
    hits.push(hit(p, d.valueStart, ls ? `Uppercase text with letter-spacing ${ls.value} (below 0.06em)` : "Uppercase text without letter-spacing", CAPS_FIX))
  }
  if (p.css) return hits
  CLASS_ATTR_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = CLASS_ATTR_RE.exec(p.markup)) && hits.length < 50) {
    const value = m[1] ?? m[2] ?? m[3] ?? ""
    const classes = value.split(/[\s"'`{}(),]+/).filter(Boolean).map((c) => c.slice(c.lastIndexOf(":") + 1))
    if (!classes.includes("uppercase")) continue
    const ok = classes.some((c) => {
      if (/^tracking-(?:wide|wider|widest)$/.test(c)) return true
      const am = /^tracking-\[(.+)\]$/.exec(c)
      return am ? trackingPasses(am[1], vars) : false
    })
    if (!ok) hits.push(hit(p, m.index, "Tailwind class uppercase without tracking-wide, tracking-wider or tracking-widest", CAPS_FIX))
  }
  const re = /\btextTransform\s*:\s*["']uppercase["']/g
  while ((m = re.exec(p.markup)) && hits.length < 50) {
    const around = p.markup.slice(Math.max(0, m.index - 300), m.index + 300)
    const lm = /\bletterSpacing\s*:\s*(?:["']([^"']+)["']|(-?[\d.]+))/.exec(around)
    const value = lm ? (lm[1] ?? lm[2]) : undefined
    if (value !== undefined && trackingPasses(value, vars)) continue
    hits.push(hit(p, m.index, "Uppercase text without enough letter-spacing in a style object", CAPS_FIX))
  }
  return hits.sort((a, b) => a.line - b.line)
}

// ---- lint.invented-metric / lint.placeholder-text ----
const NUM = "(\\d{1,3}(?:[,. \\u00a0\\u202f]\\d{3})+|\\d+(?:[.,]\\d+)?)"
const EN_NOUNS = "(?:users|customers|clients|companies|teams|businesses|developers|downloads|installs|reviews|members|people|stores|projects|brands|creators|students|countries|orders|sales)"
// i18n-ignore: patterns over what agents write, not UI
const RU_NOUNS = "(?:клиентов|пользователей|компаний|покупателей|заказов|отзывов|команд|проектов|разработчиков|партнёров|партнеров|магазинов|человек|скачиваний|студентов)"
// i18n-ignore: patterns over what agents write, not UI
const numValue = (s: string): number => {
  // i18n-ignore: patterns over what agents write, not UI
  const m = new RegExp(NUM).exec(s)
  // i18n-ignore: patterns over what agents write, not UI
  if (!m) return 0
  // i18n-ignore: patterns over what agents write, not UI
  const raw = m[1]
  // i18n-ignore: patterns over what agents write, not UI
  if (/^\d+,\d{1,2}$/.test(raw)) return Number(raw.replace(",", "."))
  // i18n-ignore: patterns over what agents write, not UI
  return Number(raw.replace(/[,.   ]/g, "")) || 0
// i18n-ignore: patterns over what agents write, not UI
}
// i18n-ignore: patterns over what agents write, not UI
const bigClaim = (s: string): boolean => /\+|\d\s*(?:k|m|b|mn|bn|тыс|млн|млрд)\b/i.test(s) || /\d\s*(?:тыс|млн|млрд)/i.test(s) || numValue(s) >= 100
// i18n-ignore: patterns over what agents write, not UI
const METRICS: { re: RegExp; check?: (s: string) => boolean }[] = [
  // i18n-ignore: patterns over what agents write, not UI
  { re: new RegExp(`${NUM}\\s*(?:k|m|b|mn|bn)?\\s*\\+?\\s*${EN_NOUNS}`, "i"), check: bigClaim },
  // i18n-ignore: patterns over what agents write, not UI
  { re: new RegExp(`${NUM}\\s*%\\s*(?:uptime|of\\s+(?:customers|users|clients|teams|people|businesses|developers)|satisfaction|success rate|(?:faster|cheaper|more|less|better)|accuracy)`, "i") },
  // i18n-ignore: patterns over what agents write, not UI
  { re: new RegExp(`${NUM}\\s*[x×]\\s+(?:faster|quicker|more|better|cheaper|less)`, "i") },
  // i18n-ignore: patterns over what agents write, not UI
  { re: new RegExp(`(?:trusted by|used by|loved by|relied on by|joined by|join)\\s+(?:over\\s+|more than\\s+)?${NUM}`, "i"), check: bigClaim },
  // i18n-ignore: patterns over what agents write, not UI
  { re: new RegExp(`(?:более|свыше|около|больше)\\s+${NUM}\\s*(?:тыс\\.?|млн|млрд)?\\s*${RU_NOUNS}`, "i") },
  // i18n-ignore: patterns over what agents write, not UI
  { re: new RegExp(`${NUM}\\s*(?:тыс\\.?|млн|млрд)?\\s*\\+?\\s*${RU_NOUNS}`, "i"), check: bigClaim },
  // i18n-ignore: patterns over what agents write, not UI
  { re: new RegExp(`в\\s+${NUM}\\s+раза?\\s+(?:быстрее|больше|лучше|дешевле|меньше|эффективнее)`, "i") },
  // i18n-ignore: patterns over what agents write, not UI
  { re: new RegExp(`${NUM}\\s*%\\s*(?:аптайм|uptime|клиентов|пользователей|довольных|удовлетворённости|удовлетворенности|точности|успеха)`, "i") },
  // i18n-ignore: patterns over what agents write, not UI
  { re: new RegExp(`(?:нам доверяют|доверяют нам|нас выбрали|нас выбирают)\\s+${NUM}`, "i") },
// i18n-ignore: patterns over what agents write, not UI
]
// i18n-ignore: patterns over what agents write, not UI
const PLACEHOLDERS: RegExp[] = [
  // i18n-ignore: patterns over what agents write, not UI
  /lorem\s+ipsum/i, /dolor sit amet/i, /placeholder text/i, /sample content/i, /your text here/i, /заглушк/i, /текст[- ]рыба/i,
  // i18n-ignore: patterns over what agents write, not UI
  /\blorem\b/i, /лорем/i, /todo:\s*copy/i,
]

function visibleLines(p: Prep): { text: string; line: number }[] {
  const out: { text: string; line: number }[] = []
  const lines = p.visible.split("\n")
  for (let i = 0; i < lines.length && out.length < 20_000; i++) if (/\S/.test(lines[i])) out.push({ text: lines[i].slice(0, LINE_CAP), line: i + 1 })
  return out
}
const lineHit = (p: Prep, line: number, message: string, fix: string): Hit => ({ path: p.path, line, message, fix, snippet: snippetAt(p, line) })

function ruleInventedMetric(p: Prep): Hit[] {
  const hits: Hit[] = []
  for (const l of visibleLines(p)) {
    for (const { re, check } of METRICS) {
      const m = re.exec(l.text)
      if (!m || (check && !check(m[0]))) continue
      hits.push(lineHit(p, l.line, `Unsourced figure presented as a claim: "${m[0].trim().slice(0, 60)}"`, "Remove the figure, or state its source and date; do not invent numbers for a screen."))
      break
    }
  }
  return hits
}

function rulePlaceholder(p: Prep): Hit[] {
  const hits: Hit[] = []
  for (const l of visibleLines(p)) {
    const re = PLACEHOLDERS.find((r) => r.test(l.text))
    if (re) hits.push(lineHit(p, l.line, `Placeholder copy: "${(re.exec(l.text)?.[0] ?? "").trim()}"`, "Write the real text for this place, or remove the block."))
  }
  return hits
}

// ---- lint.accent-overuse ----
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const PREFIXES = "(?:bg|text|border|ring|fill|stroke|outline|decoration|from|to|via)"

function accentUses(p: Prep, names: readonly string[]): number[] {
  if (p.css) return []
  const offsets: number[] = []
  for (const name of names) {
    const n = escapeRe(name)
    const re = new RegExp(`var\\(\\s*--(?:color-)?${n}\\s*[,)]|(?<![\\w-])${PREFIXES}-${n}(?![\\w-])|(?<![\\w-])data-${n}(?![\\w-])`, "g")
    let m: RegExpExecArray | null
    while ((m = re.exec(p.markup)) && offsets.length < 1000) offsets.push(m.index)
  }
  return offsets
}

// ---- lint.emoji-icon ----
const EMOJI_ELEMENTS = new Set(["button", "li", "h1", "h2", "h3", "h4", "h5", "h6", "label"])
const PICTO_RE = /\p{Extended_Pictographic}/u
const isIconEmoji = (ch: string): boolean => {
  const cp = ch.codePointAt(0) ?? 0
  if (cp === 0xa9 || cp === 0xae || cp === 0x203c || cp === 0x2049 || cp === 0x2122 || cp === 0x2139) return false
  if ((cp >= 0x2190 && cp <= 0x21ff) || (cp >= 0x2300 && cp <= 0x23ff && !(cp === 0x231a || cp === 0x231b || (cp >= 0x23e9 && cp <= 0x23f3) || (cp >= 0x23f8 && cp <= 0x23fa)))) return false
  if (cp >= 0x25a0 && cp <= 0x25ff && cp !== 0x25b6 && cp !== 0x25c0) return false
  if (cp >= 0x2b00 && cp <= 0x2bff && cp !== 0x2b50 && cp !== 0x2b55 && cp !== 0x2b1b && cp !== 0x2b1c) return false
  return PICTO_RE.test(ch)
}
const ICON_CLASS_RE = /\b(?:class|className)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{([^}]*)\})/

function ruleEmojiIcon(p: Prep): Hit[] {
  const hits: Hit[] = []
  const stack: { name: string; ctx: string | null }[] = []
  for (const t of p.toks) {
    if (t.kind === "open") {
      const lower = t.name.toLowerCase()
      if (t.self || VOID.has(lower)) continue
      let ctx: string | null = EMOJI_ELEMENTS.has(lower) ? lower : null
      if (!ctx) {
        const cm = ICON_CLASS_RE.exec(t.attrs)
        const cls = (cm?.[1] ?? cm?.[2] ?? cm?.[3] ?? "").toLowerCase()
        if (cls.includes("icon") || cls.includes("badge")) ctx = `${lower}.${cls.includes("icon") ? "icon" : "badge"}`
      }
      stack.push({ name: lower, ctx })
    } else if (t.kind === "close") {
      const lower = t.name.toLowerCase()
      for (let i = stack.length - 1; i >= 0; i--) if (stack[i].name === lower) { stack.length = i; break }
    } else {
      const ctx = [...stack].reverse().find((e) => e.ctx)?.ctx
      if (!ctx) continue
      const s = p.markup.slice(t.start, t.end)
      let idx = 0
      for (const ch of s) {
        if (isIconEmoji(ch)) {
          hits.push(hit(p, t.start + idx, `Emoji ${ch} used as an interface icon inside <${ctx}>`, "Use an icon from the project's icon set (an SVG) instead of an emoji."))
          break
        }
        idx += ch.length
      }
    }
    if (hits.length >= 50) break
  }
  return hits
}

// ---- lint.img-alt ----
function ruleImgAlt(p: Prep): Hit[] {
  const hits: Hit[] = []
  for (const t of p.toks) {
    if (t.kind !== "open" || t.name.toLowerCase() !== "img") continue
    if (/(?:^|\s)alt(?=[\s=/]|$)/i.test(t.attrs) || t.attrs.includes("{...")) continue
    hits.push(hit(p, t.start, "Image without an alt attribute", 'Add alt="a short description", or alt="" if the image is purely decorative.'))
  }
  return hits
}

// ---- driver ----
const SEV_ORDER: Record<string, number> = { block: 0, warn: 1, hint: 2 }

export function lintDesignCode(files: readonly LintFile[], options: LintOptions = {}): LintResult[] {
  if ((options.stage ?? 3) < 3) return []
  const preps = files.map(prepare)
  const vars = new Map<string, string>()
  for (const p of preps) for (const d of p.decls) if (d.prop.startsWith("--")) vars.set(d.prop, d.value)
  const accentNames = options.accentNames?.length ? options.accentNames : ["accent"]
  const accentMax = options.accentMax ?? 2

  const results: LintResult[] = []
  for (const rule of LINT_RULES) {
    const severity = effectiveSeverity(rule.id, options.manifest)
    if (severity === "off") continue
    let hits: Hit[] = []
    if (rule.id === "lint.accent-overuse") {
      const uses: { path: string; line: number; snippet: string }[] = []
      for (const p of preps) for (const off of accentUses(p, accentNames)) {
        const line = lineOf(p.starts, off)
        uses.push({ path: p.path, line, snippet: snippetAt(p, line) })
      }
      if (uses.length > accentMax) {
        const first = uses.slice(0, 5)
        hits = [{
          path: first[0].path, line: first[0].line, snippet: first[0].snippet,
          message: `The accent colour is used ${uses.length} times on this screen (at most ${accentMax}); first uses: ${first.map((u) => `${u.path}:${u.line}`).join(", ")}`,
          fix: "Keep the accent for the one or two things that matter (the main action); use neutral tokens for everything else.",
        }]
      }
    } else {
      for (const p of preps) {
        const found =
          rule.id === "lint.raw-hex" ? ruleRawHex(p)
          : rule.id === "lint.external-image" ? ruleExternalImage(p)
          : rule.id === "lint.caps-tracking" ? ruleCapsTracking(p, vars)
          : rule.id === "lint.invented-metric" ? ruleInventedMetric(p)
          : rule.id === "lint.placeholder-text" ? rulePlaceholder(p)
          : rule.id === "lint.emoji-icon" ? ruleEmojiIcon(p)
          : ruleImgAlt(p)
        hits.push(...found)
        if (hits.length >= RULE_CAP) break
      }
    }
    for (const h of hits.slice(0, RULE_CAP)) {
      results.push({
        rule: rule.id, severity, priority: rule.priority, where: `${h.path}:${h.line}`, message: h.message, fix: h.fix, line: h.line, snippet: h.snippet,
      })
    }
  }
  results.sort((a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity] || a.where.split(":")[0].localeCompare(b.where.split(":")[0]) || (a.line ?? 0) - (b.line ?? 0))
  return results.slice(0, MAX_ITEMS)
}
