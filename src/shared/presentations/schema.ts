/**
 * Gora presentations: the deck model, the layout catalog and the validator. Pure (no node, no DOM): the tool and
 * the exporters (main), the chat card (renderer) and the tests all use it.
 *
 * A deck is plain data (`Deck`); every slide is `{ layout, notes?, ...fields of that layout }`. The model writes the
 * slides itself (outline -> layout choice -> content happens in its head, guided by `deckRules`); this module only
 * checks the result and refuses with a list of `slide[i].field: N/max` problems, never trims silently.
 */

export const PRESENTATION_TOOL_NAME = "presentation"
export const DECK_ASSET_KIND = "chat-deck"
export const DECK_ASSET_OWNER = "chat"
export const DECK_ID_PATTERN = /^deck_[a-z0-9]{8,24}$/

export const MAX_SLIDES = 60
export const MAX_DECK_JSON_BYTES = 2 * 1024 * 1024
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024
export const MAX_MEDIA_BYTES = 20 * 1024 * 1024
export const MAX_NOTES = 2000
export const MAX_TITLE = 80
export const MAX_VERSIONS = 20
export const IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp"] as const

export const THEME_PRESETS = ["gora-light", "gora-dark", "paper"] as const
export type ThemePreset = (typeof THEME_PRESETS)[number]
export const LAYOUT_NAMES = [
  "title", "section", "bullets", "two-column", "image-text", "quote", "big-number", "table", "chart", "timeline", "comparison", "closing",
] as const
export type LayoutName = (typeof LAYOUT_NAMES)[number]

export interface DeckTheme {
  preset: ThemePreset
  /** #RRGGBB; default Gora blue #0034FF. */
  accent?: string
  /** Take colours from the project's design tokens (`.gora/design/tokens.json` or tokens.css) when there are some. */
  fromProject?: boolean
  /** Font name written into the PPTX (default Arial: PT Sans may be missing on the recipient's machine). */
  pptxFont?: string
}

/** An image as the model passes it, as stored (`media`) and as rendered (`src`, a data: URI). */
export interface DeckImage {
  path?: string
  base64?: string
  mime?: string
  /** Stored form: file name under `<deck>/media/`. */
  media?: string
  /** Rendered form: a data: URI. */
  src?: string
  alt: string
  fit?: "cover" | "contain"
}

export type Slide = { layout: LayoutName; notes?: string } & Record<string, unknown>
export interface Deck {
  id: string
  rev: number
  title: string
  lang: string
  theme: DeckTheme
  slides: Slide[]
}

// ── Layout catalog ──────────────────────────────────────────────────────────

type Spec =
  | { k: "str"; max: number; req?: boolean }
  | { k: "strs"; of: number; max: number; min?: number; req?: boolean }
  | { k: "nums"; max: number }
  | { k: "enum"; values: readonly string[]; req?: boolean }
  | { k: "obj"; f: Record<string, Spec>; req?: boolean }
  | { k: "list"; of: Spec; max: number; min?: number; req?: boolean }
  | { k: "image"; req?: boolean }

const str = (max: number, req = false): Spec => ({ k: "str", max, req })
const bullets = (max = 6, of = 110, req = true): Spec => ({ k: "strs", of, max, min: req ? 1 : 0, req })
const pair: Spec = { k: "obj", f: { value: str(14, true), label: str(70, true) } }

export const LAYOUT_SPECS: Record<LayoutName, { use: string; fields: Record<string, Spec> }> = {
  title: { use: "opening slide", fields: { title: str(MAX_TITLE, true), subtitle: str(160), kicker: str(60) } },
  section: { use: "divider between parts", fields: { title: str(MAX_TITLE, true), subtitle: str(120), number: str(4) } },
  bullets: { use: "3-6 short points", fields: { title: str(MAX_TITLE, true), lead: str(140), bullets: bullets() } },
  "two-column": {
    use: "two lists side by side",
    fields: {
      title: str(MAX_TITLE, true),
      left: { k: "obj", req: true, f: { heading: str(40), bullets: bullets(5, 90) } },
      right: { k: "obj", req: true, f: { heading: str(40), bullets: bullets(5, 90) } },
    },
  },
  "image-text": {
    use: "a picture with text (only when the user gave or asked for images)",
    fields: {
      title: str(MAX_TITLE, true), bullets: bullets(5, 100, false), text: str(420),
      image: { k: "image", req: true }, side: { k: "enum", values: ["left", "right"] },
    },
  },
  quote: { use: "one quotation", fields: { quote: str(240, true), author: str(60), role: str(80) } },
  "big-number": {
    use: "one key figure (plus up to 3 smaller)",
    fields: { title: str(MAX_TITLE), value: str(14, true), label: str(90, true), items: { k: "list", of: pair, max: 3 } },
  },
  table: {
    use: "tabular data",
    fields: {
      title: str(MAX_TITLE, true),
      columns: { k: "strs", of: 40, max: 8, min: 1, req: true },
      rows: { k: "list", of: { k: "strs", of: 60, max: 8, min: 1 }, max: 12, min: 1, req: true },
    },
  },
  chart: {
    use: "numbers over categories",
    fields: {
      title: str(MAX_TITLE, true), type: { k: "enum", values: ["bar", "line", "pie"], req: true },
      categories: { k: "strs", of: 30, max: 12, min: 1, req: true },
      series: { k: "list", of: { k: "obj", f: { name: str(40, true), values: { k: "nums", max: 12 } } }, max: 4, min: 1, req: true },
      unit: str(12), note: str(160),
    },
  },
  timeline: {
    use: "3-6 steps in order",
    fields: {
      title: str(MAX_TITLE, true),
      steps: { k: "list", of: { k: "obj", f: { label: str(40, true), text: str(110) } }, max: 6, min: 3, req: true },
    },
  },
  comparison: {
    use: "2-3 options compared",
    fields: {
      title: str(MAX_TITLE, true),
      columns: { k: "list", of: { k: "obj", f: { heading: str(40, true), points: bullets(6, 80) } }, max: 3, min: 2, req: true },
    },
  },
  closing: { use: "last slide", fields: { title: str(MAX_TITLE, true), subtitle: str(160), contacts: { k: "strs", of: 80, max: 4 } } },
}

function describe(spec: Spec): string {
  switch (spec.k) {
    case "str": return `text<=${spec.max}`
    case "strs": return `[${spec.min ?? 0}..${spec.max} texts<=${spec.of}]`
    case "nums": return `[numbers<=${spec.max}]`
    case "enum": return spec.values.join("|")
    case "image": return "{path|base64+mime, alt, fit?}"
    case "obj": return `{${Object.entries(spec.f).map(([key, value]) => `${key}${value.k !== "enum" && (value as { req?: boolean }).req ? "" : "?"}:${describe(value)}`).join(", ")}}`
    case "list": return `[${spec.min ?? 0}..${spec.max} of ${describe(spec.of)}]`
  }
}

/** Compact catalog for the `layouts` action: one line per layout with fields and limits (a `?` marks an optional field). */
export function layoutCatalog(): string[] {
  return LAYOUT_NAMES.map((name) => {
    const { use, fields } = LAYOUT_SPECS[name]
    const list = Object.entries(fields).map(([key, spec]) => `${key}${(spec as { req?: boolean }).req ? "" : "?"}:${describe(spec)}`).join("; ")
    return `${name} (${use}): ${list}`
  })
}

export const DECK_RULES = [
  "Plan first: outline the story (one message per slide), then pick a layout per slide, then write the content.",
  "Vary neighbouring slides: never the same layout twice in a row except bullets/table.",
  "Tabular data goes in `table`, numbers over categories in `chart`, one key figure in `big-number`.",
  "No images unless the user gave or asked for them (image-text only then).",
  "Titles state the point of the slide; never write 'this slide shows'. Short phrases, no full sentences in bullets; **bold** marks one key phrase, no HTML.",
  "Speaker notes (notes, up to 2000 chars) carry what you would say; slides carry what people read.",
  "Limits are strict: over-long text or too many items is refused with the list of fields, shorten and repeat.",
]

// ── Themes ──────────────────────────────────────────────────────────────────

export const DEFAULT_ACCENT = "#0034FF"
export interface ThemeTokens {
  dark: boolean
  accent: string
  /** Accent for text on bg (lightened on dark). */
  accentText: string
  bg: string
  fg: string
  muted: string
  surface: string
  border: string
  heroBg: string
  onHero: string
  heroMuted: string
  chart: string[]
  radius: number
}

export function isHex(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value)
}

function rgb(hex: string): [number, number, number] {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)]
}
export function mix(a: string, b: string, weightB: number): string {
  const [x, y] = [rgb(a), rgb(b)]
  return "#" + x.map((value, i) => Math.round(value * (1 - weightB) + y[i]! * weightB).toString(16).padStart(2, "0")).join("")
}

const BASE: Record<ThemePreset, Pick<ThemeTokens, "dark" | "bg" | "fg" | "muted" | "surface" | "border">> = {
  "gora-light": { dark: false, bg: "#FFFFFF", fg: "#14161A", muted: "#5D6470", surface: "#F3F5FA", border: "#E3E5E9" },
  "gora-dark": { dark: true, bg: "#0D1017", fg: "#EEF0F4", muted: "#9AA1AD", surface: "#171B24", border: "#2A2E36" },
  paper: { dark: false, bg: "#FAF7F0", fg: "#26221C", muted: "#7A7164", surface: "#F0EADC", border: "#DDD5C3" },
}

/** Tokens of a theme; `overrides` are project design tokens already read (accent, bg, fg, muted, surface). */
export function resolveTheme(theme: DeckTheme, overrides: Partial<Pick<ThemeTokens, "accent" | "bg" | "fg" | "muted" | "surface">> = {}): ThemeTokens {
  const base = { ...BASE[theme.preset] ?? BASE["gora-light"], ...overrides }
  const accent = isHex(theme.accent) ? theme.accent.toUpperCase() : isHex(overrides.accent) ? overrides.accent : DEFAULT_ACCENT
  const heroBg = base.dark ? mix(accent, "#000000", 0.5) : accent
  return {
    ...base,
    accent,
    accentText: base.dark ? mix(accent, "#FFFFFF", 0.45) : accent,
    heroBg,
    onHero: "#FFFFFF",
    heroMuted: mix("#FFFFFF", heroBg, 0.28),
    chart: [base.dark ? mix(accent, "#FFFFFF", 0.35) : accent, "#F08A24", "#12A594", "#8E4EC6"],
    radius: 14,
  }
}

// ── Validation ──────────────────────────────────────────────────────────────

const plain = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

function walk(spec: Spec, value: unknown, path: string, issues: string[]): unknown {
  switch (spec.k) {
    case "str": {
      const text = typeof value === "number" && Number.isFinite(value) ? String(value) : value
      if (typeof text !== "string") { issues.push(`${path}: must be text`); return undefined }
      const clean = text.replace(/\r\n?/g, "\n").trim()
      if (spec.req && !clean) issues.push(`${path}: is empty`)
      if (clean.length > spec.max) issues.push(`${path}: ${clean.length}/${spec.max} chars`)
      return clean
    }
    case "strs": {
      if (!Array.isArray(value)) { issues.push(`${path}: must be a list of texts`); return undefined }
      if (value.length > spec.max) issues.push(`${path}: ${value.length}/${spec.max} items`)
      if (value.length < (spec.min ?? 0)) issues.push(`${path}: ${value.length} items, at least ${spec.min}`)
      return value.map((item, i) => walk({ k: "str", max: spec.of }, item, `${path}[${i}]`, issues))
    }
    case "nums": {
      if (!Array.isArray(value)) { issues.push(`${path}: must be a list of numbers`); return undefined }
      if (value.length > spec.max) issues.push(`${path}: ${value.length}/${spec.max} values`)
      return value.map((item, i) => {
        if (typeof item !== "number" || !Number.isFinite(item)) { issues.push(`${path}[${i}]: must be a finite number`); return 0 }
        return item
      })
    }
    case "enum": {
      if (typeof value !== "string" || !spec.values.includes(value)) { issues.push(`${path}: must be one of ${spec.values.join(", ")}`); return undefined }
      return value
    }
    case "image": {
      if (!plain(value)) { issues.push(`${path}: must be an object {path|base64, alt}`); return undefined }
      const known = ["path", "base64", "mime", "media", "src", "alt", "fit"]
      for (const key of Object.keys(value)) if (!known.includes(key)) issues.push(`${path}.${key}: unknown field`)
      const sources = ["path", "base64", "media", "src"].filter((key) => typeof value[key] === "string" && (value[key] as string).length > 0)
      if (sources.length !== 1) issues.push(`${path}: give exactly one of path, base64 (with mime) or media`)
      if (typeof value.alt !== "string" || !value.alt.trim()) issues.push(`${path}.alt: is required`)
      else if (value.alt.length > 200) issues.push(`${path}.alt: ${value.alt.length}/200 chars`)
      if (value.fit !== undefined && value.fit !== "cover" && value.fit !== "contain") issues.push(`${path}.fit: must be cover or contain`)
      if (typeof value.base64 === "string" && !(IMAGE_MIMES as readonly string[]).includes(String(value.mime))) issues.push(`${path}.mime: base64 needs mime ${IMAGE_MIMES.join(", ")}`)
      return { ...value, alt: typeof value.alt === "string" ? value.alt.trim() : "" }
    }
    case "obj": {
      if (!plain(value)) { issues.push(`${path}: must be an object`); return undefined }
      return walkFields(spec.f, value, path, issues, ".")
    }
    case "list": {
      if (!Array.isArray(value)) { issues.push(`${path}: must be a list`); return undefined }
      if (value.length > spec.max) issues.push(`${path}: ${value.length}/${spec.max} items`)
      if (value.length < (spec.min ?? 0)) issues.push(`${path}: ${value.length} items, at least ${spec.min}`)
      return value.map((item, i) => walk(spec.of, item, `${path}[${i}]`, issues))
    }
  }
}

function walkFields(fields: Record<string, Spec>, value: Record<string, unknown>, path: string, issues: string[], sep: string, extra: string[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value)) if (!(key in fields) && !extra.includes(key)) issues.push(`${path}${sep}${key}: unknown field (allowed: ${[...Object.keys(fields), ...extra].join(", ")})`)
  for (const [key, spec] of Object.entries(fields)) {
    const present = value[key] !== undefined && value[key] !== null && !(typeof value[key] === "string" && (value[key] as string).trim() === "" && !(spec as { req?: boolean }).req)
    if (!present) {
      if ((spec as { req?: boolean }).req) issues.push(`${path}${sep}${key}: is required`)
      continue
    }
    out[key] = walk(spec, value[key], `${path}${sep}${key}`, issues)
  }
  return out
}

export interface DeckDraft { title?: unknown; lang?: unknown; theme?: unknown; slides?: unknown }

export type DeckCheck = { ok: true; deck: Omit<Deck, "id" | "rev"> } | { ok: false; issues: string[] }

/** Check the structure and limits of a whole deck. Layout geometry (does the text fit) is `layoutDeck` in layouts.ts. */
export function validateDeckDraft(raw: DeckDraft): DeckCheck {
  const issues: string[] = []
  const title = typeof raw.title === "string" ? raw.title.replace(/\s+/g, " ").trim() : ""
  if (!title) issues.push("title: is required")
  else if (title.length > MAX_TITLE) issues.push(`title: ${title.length}/${MAX_TITLE} chars`)
  const lang = typeof raw.lang === "string" && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(raw.lang) ? raw.lang : "en"
  const theme: DeckTheme = { preset: "gora-light" }
  if (raw.theme !== undefined) {
    if (!plain(raw.theme)) issues.push("theme: must be an object")
    else {
      const t = raw.theme
      for (const key of Object.keys(t)) if (!["preset", "accent", "fromProject", "pptxFont"].includes(key)) issues.push(`theme.${key}: unknown field`)
      if (t.preset !== undefined) {
        if (!(THEME_PRESETS as readonly unknown[]).includes(t.preset)) issues.push(`theme.preset: must be one of ${THEME_PRESETS.join(", ")}`)
        else theme.preset = t.preset as ThemePreset
      }
      if (t.accent !== undefined) { if (isHex(t.accent)) theme.accent = t.accent.toUpperCase(); else issues.push("theme.accent: must be #RRGGBB") }
      if (t.fromProject !== undefined) theme.fromProject = t.fromProject === true
      if (typeof t.pptxFont === "string" && /^[\p{L}\p{N} ._-]{1,40}$/u.test(t.pptxFont)) theme.pptxFont = t.pptxFont
      else if (t.pptxFont !== undefined) issues.push("theme.pptxFont: a font name up to 40 chars")
    }
  }
  const slides: Slide[] = []
  if (!Array.isArray(raw.slides) || raw.slides.length === 0) issues.push("slides: at least one slide is required")
  else {
    if (raw.slides.length > MAX_SLIDES) issues.push(`slides: ${raw.slides.length}/${MAX_SLIDES} slides`)
    raw.slides.forEach((slide, i) => {
      const path = `slide[${i}]`
      if (!plain(slide)) { issues.push(`${path}: must be an object with a layout`); return }
      const layout = slide.layout
      if (typeof layout !== "string" || !(LAYOUT_NAMES as readonly string[]).includes(layout)) {
        issues.push(`${path}.layout: must be one of ${LAYOUT_NAMES.join(", ")}`)
        return
      }
      const spec = LAYOUT_SPECS[layout as LayoutName]
      const fields = walkFields(spec.fields, slide, path, issues, ".", ["layout", "notes"])
      let notes: string | undefined
      if (slide.notes !== undefined && slide.notes !== null) {
        if (typeof slide.notes !== "string") issues.push(`${path}.notes: must be text`)
        else if (slide.notes.length > MAX_NOTES) issues.push(`${path}.notes: ${slide.notes.length}/${MAX_NOTES} chars`)
        else if (slide.notes.trim()) notes = slide.notes.trim()
      }
      const named = layout as LayoutName
      if (named === "table" && Array.isArray(fields.columns) && Array.isArray(fields.rows)) {
        (fields.rows as string[][]).forEach((row, r) => { if (Array.isArray(row) && row.length !== (fields.columns as string[]).length) issues.push(`${path}.rows[${r}]: ${row.length} cells, ${(fields.columns as string[]).length} columns`) })
      }
      if (named === "chart" && Array.isArray(fields.series) && Array.isArray(fields.categories)) {
        const series = fields.series as Array<{ name: string; values: number[] }>
        series.forEach((s, k) => { if (Array.isArray(s?.values) && s.values.length !== (fields.categories as string[]).length) issues.push(`${path}.series[${k}].values: ${s.values.length} values, ${(fields.categories as string[]).length} categories`) })
        if (fields.type === "pie" && series.length > 1) issues.push(`${path}.series: a pie chart takes one series`)
      }
      if (named === "image-text" && !fields.bullets && !fields.text) issues.push(`${path}: image-text needs bullets or text`)
      slides.push({ layout: named, ...(notes ? { notes } : {}), ...fields } as Slide)
    })
  }
  if (issues.length) return { ok: false, issues }
  return { ok: true, deck: { title, lang, theme, slides } }
}

/** Plain text of a `**bold**` string. */
export function stripMarks(text: string): string {
  return text.replace(/\*\*(.+?)\*\*/g, "$1")
}

export interface Run { text: string; bold?: boolean }
/** Split `a **b** c` into runs; an unclosed `**` stays literal. */
export function parseRuns(text: string): Run[] {
  const runs: Run[] = []
  const pattern = /\*\*(.+?)\*\*/g
  let last = 0
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match.index > last) runs.push({ text: text.slice(last, match.index) })
    runs.push({ text: match[1]!, bold: true })
    last = match.index + match[0].length
  }
  if (last < text.length) runs.push({ text: text.slice(last) })
  return runs.length ? runs : [{ text: "" }]
}

/** `[title](gora-asset://assetId)` of a deck snapshot: the link a chat message carries (desktop shows a deck card). */
export function deckMarkdown(title: string, assetId: string): string {
  const label = title.replace(/[[\]\r\n]+/g, " ").replace(/\s+/g, " ").trim() || "presentation"
  return `[${label}](gora-asset://${assetId})`
}

export const DECK_GUIDE =
  "To make a presentation use the `presentation` tool: action layouts (catalog and rules), create (title, lang, theme, slides), update (ops on a deck by id and expectedRev), export (pptx and/or pdf file), preview (PNG of a slide to check it). Paste the markdown it returns into your reply: it shows as a deck card with a slide viewer. Presentations are editable PowerPoint files (native text, tables and charts)."
