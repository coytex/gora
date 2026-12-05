/**
 * What the brand views draw, made from the brand or a history entry: the six colours of each theme as hex (from the OKLch palette
 * of a brand, or from the colour tokens of a brand that has none), the font stacks, and the violation count of every
 * brand rule from the checks and from the code scan. Pure: no React, so the numbers are testable.
 */
import { isHexColor, PALETTE_KEYS, type DesignBrand, type DesignBrandOption, type DesignPalette } from "../../../../../shared/design"
import type { DesignFinding } from "../../../../../shared/design-findings"
import { isEmptyScan, type DesignScan } from "../../../../../shared/design-scan"
import { oklchToHex, readableOn, contrast } from "./oklch"

export type PaletteKey = (typeof PALETTE_KEYS)[number]
export type ThemeId = "light" | "dark"
/** The six colours of one theme as `#rrggbb`. */
export type Hexes = Record<PaletteKey, string>

const FALLBACK: Hexes = { bg: "#ffffff", surface: "#f5f5f5", fg: "#111111", muted: "#6b6b6b", border: "#e0e0e0", accent: "#0034ff" }

export const hexesOfPalette = (palette: DesignPalette): Hexes =>
  Object.fromEntries(PALETTE_KEYS.map((k) => [k, oklchToHex(palette[k], FALLBACK[k])])) as Hexes

/** The roles of the colour tokens that stand in for the six palette colours when a brand has no palette. */
const ROLE_OF: Record<PaletteKey, string> = { bg: "background", surface: "surface", fg: "text", muted: "text-muted", border: "border", accent: "accent" }

function hexesOfTokens(brand: Pick<DesignBrand, "tokens">, theme: ThemeId): Hexes | null {
  const found = {} as Partial<Hexes>
  for (const key of PALETTE_KEYS) {
    const token = brand.tokens.find((t) => t.type === "color" && t.role === ROLE_OF[key])
    const hex = token?.themes?.[theme]
    if (hex && isHexColor(hex)) found[key] = hex.slice(0, 7)
  }
  // a brand with a background and a text colour can be drawn; the other four come from what is missing
  if (!found.bg || !found.fg) return null
  return { ...FALLBACK, surface: found.bg, muted: found.fg, border: found.fg, ...found } as Hexes
}

export interface BrandPalettes { light: Hexes; dark: Hexes | null; source: "palette" | "tokens" }

/** The palettes of a brand or history entry: its OKLch palette, else its colour tokens by role; null when neither can be drawn. */
export function brandPalettes(brand: Pick<DesignBrand, "tokens" | "palette" | "paletteDark"> | Pick<DesignBrandOption, "tokens" | "palette" | "paletteDark">): BrandPalettes | null {
  if (brand.palette) return { light: hexesOfPalette(brand.palette), dark: brand.paletteDark ? hexesOfPalette(brand.paletteDark) : null, source: "palette" }
  const light = hexesOfTokens(brand, "light")
  if (!light) return null
  return { light, dark: hexesOfTokens(brand, "dark"), source: "tokens" }
}

export const SWATCH_NAMES = PALETTE_KEYS

/** The `oklch(...)` text of a colour of a palette, as the file says it. */
export const paletteText = (palette: DesignPalette | undefined, key: PaletteKey): string | null => palette?.[key] ?? null

/** A CSS font stack for a family name from the model: the name first, then the system face of its kind. */
export function fontStack(name: string | undefined, kind: "display" | "body" | "mono" = "body"): string {
  const family = (name ?? "").trim().replace(/["\\;{}]/g, "")
  // a face that is not installed falls back to the system face of its kind; a display face is set serif only when its name says so
  const serif = /serif|fraunces|playfair|garamond|georgia|lora|merriweather|newsreader|times|baskerville|cormorant|literata/i.test(family)
  const fallback = kind === "mono" ? "ui-monospace, SFMono-Regular, Menlo, monospace" : kind === "display" && serif ? "ui-serif, Georgia, serif" : "system-ui, -apple-system, Segoe UI, sans-serif"
  return family ? `"${family}", ${fallback}` : fallback
}

/** The text colour that reads on a hex fill (a button filled with the accent). */
export function onColor(hex: string): string {
  return readableOn(parseHex(hex) ?? { r: 0, g: 0, b: 0 })
}

export function parseHex(hex: string): { r: number; g: number; b: number } | null {
  const m = /^#([0-9a-f]{6})/i.exec(hex)
  if (!m) return null
  const n = parseInt(m[1]!, 16)
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }
}

/** The contrast ratio of two hex colours (1 when one cannot be read). */
export function contrastOfHex(a: string, b: string): number {
  const x = parseHex(a), y = parseHex(b)
  return x && y ? contrast(x, y) : 1
}

// ---- violations per brand rule ----
/** The checks that count a kind of raw value in the code (the model checks do not see code; these arrive with the code checks). */
const CHECKS_OF: Record<string, readonly string[]> = {
  "raw-color": ["lint.raw-hex", "code.raw-values"],
  "raw-size": ["code.raw-values"],
  "raw-spacing": ["code.raw-values"],
  "raw-radius": ["code.raw-values"],
}

export interface RuleViolations {
  id: string
  text: string
  check?: string
  /** How many findings of the rule's checks are open; null when the rule has no machine check. */
  fromChecks: number | null
  /** How many raw values the last code scan found of the rule's kind; null without a scan, or when the scan does not count that kind. */
  fromScan: number | null
}

/**
 * The number of violations of each brand rule: from the open findings of its checks, and from the code scan when there is one.
 * A rule with no `check` is a human rule (null, null); the scan counts colours, sizes and spacing but not radii.
 */
export function ruleViolations(rules: ReadonlyArray<{ id: string; text: string; check?: string }>, findings: readonly Pick<DesignFinding, "rule">[], scan: DesignScan | null): RuleViolations[] {
  const scanned = scan !== null && !isEmptyScan(scan)
  const sum = (pick: (r: DesignScan["rawValues"][number]) => number) => (scan ? scan.rawValues.reduce((n, r) => n + pick(r), 0) : 0)
  return rules.map((rule) => {
    const checks = rule.check ? CHECKS_OF[rule.check] : undefined
    const fromChecks = checks ? findings.filter((f) => checks.includes(f.rule)).length : null
    const fromScan = !scanned || !rule.check ? null : rule.check === "raw-color" ? sum((r) => r.colors) : rule.check === "raw-size" ? sum((r) => r.sizes) : rule.check === "raw-spacing" ? sum((r) => r.spacing) : null
    return { id: rule.id, text: rule.text, ...(rule.check ? { check: rule.check } : {}), fromChecks, fromScan }
  })
}

/** The one number a rule row shows: the larger of the two counts, null when neither exists. */
export function violationTotal(v: Pick<RuleViolations, "fromChecks" | "fromScan">): number | null {
  if (v.fromChecks === null && v.fromScan === null) return null
  return Math.max(v.fromChecks ?? 0, v.fromScan ?? 0)
}

// ---- the owner's side: findings, history rows, the brand as data for the agent ----
/** The findings that are about the brand: the brand rules, and any rule on the brand or one of its tokens. */
export function brandFindings<T extends Pick<DesignFinding, "rule" | "where">>(findings: readonly T[]): T[] {
  return findings.filter((f) => f.rule.startsWith("brand.") || f.where === "brand" || f.where.startsWith("token:"))
}

/** How a history entry reads in a row: its own words if it has them, else the essence, else nothing. */
export const historyLine = (entry: Pick<DesignBrandOption, "title" | "summary" | "essence">): string | null => entry.summary ?? entry.title ?? (entry.essence || null)

/** The rationale of a brand or history entry as the view shows it: the structured one, or the one-line text of an earlier file. */
export function rationaleOf(entry: { rationale?: DesignBrand["rationale"] | string }): { why?: string; projectDetail?: string; sources: string[]; basedOn?: string; legacy?: string } | null {
  const r = entry.rationale
  if (!r) return null
  if (typeof r === "string") return { sources: [], legacy: r }
  return { ...(r.why ? { why: r.why } : {}), ...(r.projectDetail ? { projectDetail: r.projectDetail } : {}), sources: r.sources ?? [], ...(r.basedOn ? { basedOn: r.basedOn } : {}) }
}

/** True when the brand says nothing about why it is what it is: the rule `brand.rationale` blocks such a brand. */
export const lacksRationale = (brand: Pick<DesignBrand, "rationale">): boolean => !brand.rationale?.why?.trim() && !brand.rationale?.projectDetail?.trim()
