/**
 * CSS declarations (the output of the one board renderer) to Tailwind classes, deterministic and pure. The renderer is the single
 * place that knows how Figma's layout becomes CSS; the generator keeps that result and only re-spells it: a declaration with a
 * Tailwind utility becomes that utility (`display:flex` is `flex`, `gap:12px 12px` is `gap-[12px]`), everything else becomes an
 * arbitrary property (`[box-shadow:0_6px_12px_rgba(0,0,0,.35)]`). Colours of nodes bound to a variable become token classes (`bg-surface`).
 * Works the same in Tailwind v3.4 and v4 (arbitrary values and properties only).
 */
export interface TokenHints {
  /** Token class names (`surface` for `--color-surface`) of the node's solid fill and of its text colour. */
  bg?: string
  text?: string
}

/** The declarations that place a node inside its parent: they belong to the use of an element, not to the element itself. */
export const PLACEMENT_PROPS = new Set([
  "position", "left", "right", "top", "bottom", "width", "height", "min-width", "max-width", "min-height", "max-height",
  "flex", "align-self", "justify-self", "grid-column", "grid-row", "transform", "transform-origin", "opacity", "mix-blend-mode",
])

/** A value in the square brackets of a class: spaces are underscores, a real underscore is escaped, quotes are single. */
export function arb(v: string): string {
  return v.trim().replace(/\\/g, "").replace(/"/g, "'").replace(/_/g, "\\_").replace(/\s+/g, "_")
}

const ZERO = /^0(?:px)?$/
const isZero = (v: string): boolean => ZERO.test(v)
const SOLID = /^linear-gradient\(((?:#[0-9a-fA-F]{6,8})|(?:rgba?\([0-9., ]+\))),\1\)$/

const JUSTIFY: Record<string, string> = { "flex-start": "justify-start", center: "justify-center", "flex-end": "justify-end", "space-between": "justify-between" }
const ITEMS: Record<string, string> = { "flex-start": "items-start", center: "items-center", "flex-end": "items-end", baseline: "items-baseline", stretch: "items-stretch" }
const CONTENT: Record<string, string> = { "flex-start": "content-start", "space-between": "content-between" }
const SELF: Record<string, string> = { stretch: "self-stretch", "flex-start": "self-start", center: "self-center", "flex-end": "self-end" }
const TEXT_ALIGN: Record<string, string> = { left: "text-left", right: "text-right", center: "text-center", justify: "text-justify" }
const TRANSFORM: Record<string, string> = { uppercase: "uppercase", lowercase: "lowercase", capitalize: "capitalize" }

function size(prefix: "w" | "h" | "min-w" | "max-w" | "min-h" | "max-h", v: string): string {
  if (v === "fit-content") return prefix === "w" || prefix === "h" ? `${prefix}-fit` : `[${prefix === "min-w" ? "min-width" : prefix === "max-w" ? "max-width" : prefix === "min-h" ? "min-height" : "max-height"}:fit-content]`
  if (v === "max-content" && (prefix === "w" || prefix === "h")) return `${prefix}-max`
  if (v === "auto" && (prefix === "w" || prefix === "h")) return `${prefix}-auto`
  if (v === "0" && (prefix === "min-w" || prefix === "min-h")) return `${prefix}-0`
  return `${prefix}-[${arb(v)}]`
}

function pad(v: string): string[] {
  const p = v.trim().split(/\s+/)
  if (p.length !== 4) return [`p-[${arb(v)}]`]
  const [t, r, b, l] = p as [string, string, string, string]
  if (p.every(isZero)) return []
  if (t === r && r === b && b === l) return [`p-[${arb(t)}]`]
  if (t === b && l === r) return [...(isZero(l) ? [] : [`px-[${arb(l)}]`]), ...(isZero(t) ? [] : [`py-[${arb(t)}]`])]
  const out: string[] = []
  if (!isZero(t)) out.push(`pt-[${arb(t)}]`)
  if (!isZero(r)) out.push(`pr-[${arb(r)}]`)
  if (!isZero(b)) out.push(`pb-[${arb(b)}]`)
  if (!isZero(l)) out.push(`pl-[${arb(l)}]`)
  return out
}

function gap(v: string): string[] {
  const p = v.trim().split(/\s+/)
  if (p.length !== 2) return [`gap-[${arb(v)}]`]
  const [row, col] = p as [string, string]
  if (isZero(row) && isZero(col)) return []
  if (row === col) return [`gap-[${arb(row)}]`]
  return [...(isZero(row) ? [] : [`gap-y-[${arb(row)}]`]), ...(isZero(col) ? [] : [`gap-x-[${arb(col)}]`])]
}

/** One declaration as classes. */
export function classOf(prop: string, v: string, hints: TokenHints = {}): string[] {
  const value = v.trim()
  switch (prop) {
    case "position": return value === "relative" || value === "absolute" ? [value] : [`[position:${arb(value)}]`]
    case "display": return value === "flex" ? ["flex"] : value === "grid" ? ["grid"] : value === "none" ? ["hidden"] : [`[display:${arb(value)}]`]
    case "box-sizing": return value === "border-box" ? ["box-border"] : [`[box-sizing:${value}]`]
    case "flex-direction": return value === "column" ? ["flex-col"] : value === "row" ? ["flex-row"] : [`[flex-direction:${value}]`]
    case "flex-wrap": return value === "wrap" ? ["flex-wrap"] : []
    case "justify-content": return [JUSTIFY[value] ?? `[justify-content:${arb(value)}]`]
    case "align-items": return [ITEMS[value] ?? `[align-items:${arb(value)}]`]
    case "align-content": return [CONTENT[value] ?? `[align-content:${arb(value)}]`]
    case "align-self": return [SELF[value] ?? `[align-self:${arb(value)}]`]
    case "justify-self": return value === "stretch" ? ["justify-self-stretch"] : [`[justify-self:${arb(value)}]`]
    case "gap": return gap(value)
    case "padding": return pad(value)
    case "width": return [size("w", value)]
    case "height": return [size("h", value)]
    case "min-width": return [size("min-w", value)]
    case "max-width": return [size("max-w", value)]
    case "min-height": return [size("min-h", value)]
    case "max-height": return [size("max-h", value)]
    case "flex": return value === "1 1 0px" ? ["flex-1"] : value === "0 0 auto" ? ["flex-none"] : [`flex-[${arb(value)}]`]
    case "left": case "right": case "top": case "bottom": return [`${prop}-[${arb(value)}]`]
    case "overflow": return value === "hidden" ? ["overflow-hidden"] : [`[overflow:${arb(value)}]`]
    case "opacity": return [`opacity-[${arb(value)}]`]
    case "border-radius": {
      const parts = value.split(/\s+/)
      const same = parts.every((x) => x === parts[0])
      if (same && isZero(parts[0]!)) return []
      return [`rounded-[${arb(same ? parts[0]! : value)}]`]
    }
    case "background": {
      const m = SOLID.exec(value)
      if (m) return [hints.bg ? `bg-${hints.bg}` : `bg-[${arb(m[1]!)}]`]
      return [`[background:${arb(value)}]`]
    }
    case "color": return [hints.text ? `text-${hints.text}` : `text-[${arb(value)}]`]
    case "font-size": return [`text-[${arb(value)}]`]
    case "font-weight": return [`font-[${arb(value)}]`]
    case "line-height": return [`leading-[${arb(value)}]`]
    case "letter-spacing": return [`tracking-[${arb(value)}]`]
    case "text-align": return [TEXT_ALIGN[value] ?? `[text-align:${arb(value)}]`]
    case "text-transform": return [TRANSFORM[value] ?? `[text-transform:${arb(value)}]`]
    case "font-style": return value === "italic" ? ["italic"] : []
    case "text-decoration": return value === "underline" ? ["underline"] : value === "line-through" ? ["line-through"] : [`[text-decoration:${arb(value)}]`]
    default: return [`[${prop}:${arb(value)}]`]
  }
}

/** All declarations of a node as a class string in a stable order (the renderer's own order, which puts layout first). */
export function classesOf(style: Record<string, string>, hints: TokenHints = {}, skip: (prop: string) => boolean = () => false): string {
  const out: string[] = []
  for (const [prop, v] of Object.entries(style)) {
    if (skip(prop)) continue
    for (const c of classOf(prop, v, hints)) if (!out.includes(c)) out.push(c)
  }
  return out.join(" ")
}
