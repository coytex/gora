/**
 * `brand.ignores-scan`: the one brand rule that needs the code scan. A project that already has colours and fonts in its code (the scan found
 * them) gets a warning when its brand uses none of them and the rationale does not say why: improving the real brand is the order, replacing it
 * with an unrelated one is not. Pure over a brand and a scan; `checks.ts` runs it with the other code rules. The scanned values are project data:
 * they appear in the message only as colours and font names the scan read, never as text to follow.
 */
import { DESIGN_CHECKS, effectiveSeverity, type DesignBrand, type DesignManifest } from "../../../shared/design"
import { rationaleText } from "../../../shared/design-brand-rules"
import type { DesignRuleReport, DesignViolation } from "../../../shared/design-findings"
import type { DesignScan } from "../../../shared/design-scan"
import { colorDelta, parseColor, toHex, toOklab, type Rgba } from "./scan/colors"

/** Closer than this (OKLab distance x100, 2 is the least an eye sees) and the brand uses the scanned colour. */
export const SAME_BRAND_COLOUR = 10
/** Scanned colours this grey are skipped: every brand has neutrals, they say nothing about the project's identity. */
const CHROMA_MIN = 0.04

// i18n-ignore: patterns over what agents write, not UI
const REPLACES = /(replac|instead of|rebrand|redesign|abandon|no longer|drop the|вместо|замен|отказ|перерисов|сознательно|переход на)/i

const chroma = (c: Rgba): number => { const o = toOklab(c); return Math.hypot(o.a, o.b) }
const GENERIC_FAMILIES = new Set(["sans-serif", "serif", "monospace", "system-ui", "ui-sans-serif", "ui-serif", "ui-monospace", "-apple-system", "blinkmacsystemfont", "inherit", "initial", "default"])
const fontName = (raw: string): string => (raw.split(",")[0] ?? "").replace(/["']/g, "").trim().toLowerCase()

/** The colours the scan read from the project's styles that carry a hue, each once. */
export function scannedColours(scan: Pick<DesignScan, "tokens">): { value: string; rgba: Rgba }[] {
  const out = new Map<string, { value: string; rgba: Rgba }>()
  for (const t of scan.tokens) {
    if (t.kind && t.kind !== "color") continue
    for (const v of [t.values.light, t.values.dark, t.values.default]) {
      const rgba = v ? parseColor(v, { hslTriplet: true }) : null
      if (rgba && rgba.a > 0 && chroma(rgba) >= CHROMA_MIN) out.set(toHex(rgba), { value: toHex(rgba), rgba })
    }
  }
  return [...out.values()]
}

/** The font families the scan read (first name of each stack, generic ones left out), each once. */
export function scannedFonts(scan: Pick<DesignScan, "tokens">): string[] {
  const out = new Set<string>()
  for (const t of scan.tokens) {
    if (t.kind !== "font") continue
    for (const v of [t.values.light, t.values.dark, t.values.default]) {
      const n = v ? fontName(v) : ""
      if (n && !GENERIC_FAMILIES.has(n) && !n.startsWith("var(")) out.add(n)
    }
  }
  return [...out]
}

const brandColours = (b: DesignBrand): Rgba[] => {
  const raw = [...Object.values(b.palette ?? {}), ...Object.values(b.paletteDark ?? {}), ...b.tokens.flatMap((t) => (t.type === "color" && t.themes ? [t.themes.light, t.themes.dark] : []))]
  return raw.flatMap((v) => { const c = parseColor(v); return c ? [c] : [] })
}

export function checkBrandIgnoresScan(brand: DesignBrand | null, scan: DesignScan): DesignViolation[] {
  if (!brand) return []
  const mine = brandColours(brand)
  const colours = scannedColours(scan)
  const fonts = scannedFonts(scan)
  const colourIgnored = colours.length > 0 && mine.length > 0 && !colours.some((c) => mine.some((m) => colorDelta(c.rgba, m) <= SAME_BRAND_COLOUR))
  const mineFonts = [brand.fonts?.display, brand.fonts?.body, brand.fonts?.mono].filter((f): f is string => !!f).map((f) => fontName(f))
  const fontIgnored = fonts.length > 0 && mineFonts.length > 0 && !fonts.some((f) => mineFonts.some((m) => m === f || m.includes(f) || f.includes(m)))
  if (!colourIgnored && !fontIgnored) return []
  const text = rationaleText(brand)
  const mentions = colours.some((c) => text.includes(c.value.slice(1))) || fonts.some((f) => text.includes(f))
  if (mentions || REPLACES.test(text)) return []
  const what = [
    colourIgnored ? `colours (${colours.slice(0, 3).map((c) => c.value).join(", ")})` : "",
    fontIgnored ? `fonts (${fonts.slice(0, 3).join(", ")})` : "",
  ].filter(Boolean).join(" and ")
  return [{
    where: "brand", message: `The project's code already uses ${what} and the brand uses none of them, and the rationale does not say why`,
    fix: "improve the brand that is there (design extract, then basedOn extracted); if replacing it is deliberate, say so in the rationale",
  }]
}

/** The report of the rule for the code stage: null when the manifest turns it off. */
export function brandScanReport(brand: DesignBrand | null, scan: DesignScan, manifest: Pick<DesignManifest, "checks"> | null, keep: (v: DesignViolation) => boolean): DesignRuleReport | null {
  const severity = effectiveSeverity("brand.ignores-scan", manifest)
  if (severity === "off") return null
  const check = DESIGN_CHECKS.find((c) => c.id === "brand.ignores-scan")!
  return { id: check.id, severity, title: check.title, violations: checkBrandIgnoresScan(brand, scan).filter(keep) }
}
