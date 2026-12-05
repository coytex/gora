/**
 * The stage 1 rules about the identity of ONE brand per project (docs/design-contract.md, section 8): that it says why it follows from this
 * product, that it is complete, and that it does not fall back on the picks every generated interface makes (a default indigo accent,
 * gradient and glow tokens, the default font stack, grey plus one blue). Pure functions over a `DesignModel`; `design-checks.ts` runs them
 * with the manifest's strictness. Everything here is a heuristic over what an agent wrote: a rule that is not sure only warns, and every
 * finding says how to fix it. The one rule that needs the code scan (`brand.ignores-scan`) lives in main (design/brand-rules.ts).
 */
import { isHexColor, parseOklch, type DesignBrand, type DesignModel, type DesignToken } from "./design"
import type { DesignViolation } from "./design-findings"

// ---- colour: hue and chroma of an OKLch string or a hex value ----
export interface Lch { l: number; c: number; h: number }

const lin = (c: number): number => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }

/** `#rgb`, `#rrggbb` or `#rrggbbaa` as OKLch; null when it is not a hex colour. */
export function hexToLch(hex: string): Lch | null {
  const raw = hex.trim()
  if (!isHexColor(raw)) return null
  let h = raw.slice(1)
  if (h.length <= 4) h = [...h].map((c) => c + c).join("")
  const [r, g, b] = [0, 2, 4].map((i) => lin(parseInt(h.slice(i, i + 2), 16))) as [number, number, number]
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  const hue = (Math.atan2(bb, a) * 180) / Math.PI
  return { l: L, c: Math.hypot(a, bb), h: hue < 0 ? hue + 360 : hue }
}

export function oklchToLch(raw: string): Lch | null {
  const p = parseOklch(raw)
  return p ? { l: p.l, c: p.c, h: p.h } : null
}

/** The hue range of the default indigo and violet of generated interfaces, and the chroma from which it is a colour and not a grey. */
export const INDIGO_VIOLET = { hueMin: 258, hueMax: 302, chromaMin: 0.14 } as const
export const isIndigoViolet = (c: Lch): boolean => c.h >= INDIGO_VIOLET.hueMin && c.h <= INDIGO_VIOLET.hueMax && c.c >= INDIGO_VIOLET.chromaMin
/** The "one blue" of a grey-plus-blue palette: blue and cyan-blue hues with real chroma. */
const isBlue = (c: Lch): boolean => c.h >= 200 && c.h <= 275 && c.c >= 0.1
const isNeutral = (c: Lch): boolean => c.c < 0.035

/** The Tailwind and shadcn indigo, violet and purple steps that stand for "no choice was made". */
const DEFAULT_INDIGO_HEX = new Set([
  "#818cf8", "#6366f1", "#4f46e5", "#4338ca", "#a78bfa", "#8b5cf6", "#7c3aed", "#6d28d9", "#c084fc", "#a855f7", "#9333ea", "#7e22ce",
])

/** The accent colours the brand declares: its palettes (OKLch) and its accent colour tokens (hex), each with where it was found. */
export function accentsOf(brand: DesignBrand): { label: string; lch: Lch; hex?: string }[] {
  const out: { label: string; lch: Lch; hex?: string }[] = []
  for (const [theme, palette] of [["light", brand.palette], ["dark", brand.paletteDark]] as const) {
    const lch = palette ? oklchToLch(palette.accent) : null
    if (lch) out.push({ label: `the ${theme} palette's accent`, lch })
  }
  for (const t of brand.tokens) {
    if (t.type !== "color" || t.role !== "accent" || !t.themes) continue
    for (const theme of ["light", "dark"] as const) {
      const hex = t.themes[theme].toLowerCase()
      const lch = hexToLch(hex)
      if (lch) out.push({ label: `${t.key} (${theme})`, lch, hex })
    }
  }
  return out
}

// ---- the text of the rationale ----
const rationaleParts = (b: DesignBrand): string[] => [b.rationale?.why ?? "", b.rationale?.projectDetail ?? "", ...(b.rationale?.sources ?? [])]
/** The rationale as one lower-case text, to look for a word a rule is satisfied by. */
export const rationaleText = (b: DesignBrand): string => rationaleParts(b).join("\n").toLowerCase()

/** The brand is taken from the project (its code or the owner's reference), not made up: its picks are the project's. */
const fromProject = (b: DesignBrand): boolean => b.rationale?.basedOn === "extracted" || b.rationale?.basedOn === "owner-reference"

/** Words that name a blue, indigo or violet colour: a rationale that uses one has made the choice on purpose. A different hue's word (teal, red) does not excuse it. */
// i18n-ignore: patterns over what agents write, not UI
const BLUE_VIOLET_WORDS = /(?<![\p{L}])(?:indigo|violet|purple|lilac|lavender|blue|navy|cobalt|ultramarine|azure|фиолет\p{L}*|лилов\p{L}*|сирен\p{L}*|индиго|пурпур\p{L}*|син(?:ий|яя|ее|его|ие|их|им|ем|юю)|голуб\p{L}*|лазур\p{L}*|кобальт\p{L}*)(?![\p{L}])/iu
// i18n-ignore: patterns over what agents write, not UI
const BLUE_WORDS = /(?<![\p{L}])(?:blue|navy|cobalt|ultramarine|azure|sky|cyan|син(?:ий|яя|ее|его|ие|их|им|ем|юю)|голуб\p{L}*|лазур\p{L}*|кобальт\p{L}*)(?![\p{L}])/iu

// ---- rule: brand.rationale ----
export function checkBrandRationale(model: Pick<DesignModel, "brand">): DesignViolation[] {
  const b = model.brand
  if (!b) return []
  const r = b.rationale
  if (!r || (!r.why?.trim() && !r.projectDetail?.trim() && !r.sources?.length && !r.basedOn)) {
    return [{
      where: "brand", message: "The brand has no rationale, so nothing says why these decisions follow from this product",
      fix: "add rationale {why, projectDetail, sources, basedOn} with set_brand (replace the brand with replace:true if you are writing a new one)",
    }]
  }
  const out: DesignViolation[] = []
  if (!r.why?.trim()) out.push({ where: "brand", message: "The rationale has no why", fix: "say in a few sentences why these colours, fonts and rules follow from THIS product, its audience and its domain" })
  if (!r.projectDetail?.trim()) out.push({ where: "brand", message: "The rationale has no projectDetail", fix: "name at least one detail that only this project has (a concrete object, number, place, phrase or file) and show where the brand uses it" })
  return out
}

// ---- rule: brand.complete ----
export function checkBrandComplete(model: Pick<DesignModel, "brand">): DesignViolation[] {
  const b = model.brand
  if (!b) return []
  const out: DesignViolation[] = []
  if (!b.palette) out.push({ where: "brand", message: "The brand has no palette", fix: "add palette {bg, surface, fg, muted, border, accent} as oklch(L C H) strings for the light theme" })
  else if (!b.paletteDark) out.push({ where: "brand", message: "The brand has no dark palette", fix: "add paletteDark with the same six colours for the dark theme" })
  if (!b.fonts) out.push({ where: "brand", message: "The brand has no fonts", fix: "add fonts {display, body, mono?}: the real faces, with the reason in the rationale" })
  const rules = b.directionRules?.length ?? 0
  if (rules < 3) out.push({ where: "brand", message: `The brand has ${rules} directionRules; it needs 3-5`, fix: "write 3-5 rules a reviewer can observe on a finished screen (\"one accent, at most twice per screen\")" })
  return out
}

// ---- rule: brand.effects ----
const EFFECT_WORD = /(gradient|glow|neon|halo)/i
/** A shadow that only glows: no offset, a wide blur. */
const GLOW_SHADOW = /^\s*(?:inset\s+)?0(?:px)?\s+0(?:px)?\s+(\d+(?:\.\d+)?)px/i

const isEffectToken = (t: DesignToken): string | null => {
  const text = `${t.key} ${t.value ?? ""} ${t.note ?? ""}`
  if (EFFECT_WORD.test(text)) return "a gradient or glow"
  if (t.type === "shadow" && t.value) {
    const m = GLOW_SHADOW.exec(t.value)
    if (m && Number(m[1]) >= 16) return "a glow (a wide shadow with no offset)"
  }
  return null
}

export function checkBrandEffects(model: Pick<DesignModel, "brand">): DesignViolation[] {
  const b = model.brand
  if (!b) return []
  const tokens = [...b.tokens, ...(b.overrides ?? []).flatMap((o) => o.tokens)]
  return tokens.flatMap((t) => {
    const what = isEffectToken(t)
    return what ? [{ where: t.key, message: `${t.key} is ${what}; the brand is flat colour and real contrast`, fix: "remove the token; a surface is a colour from the palette, depth comes from borders and spacing" }] : []
  })
}

// ---- rule: brand.accent-default ----
export function checkAccentDefault(model: Pick<DesignModel, "brand">): DesignViolation[] {
  const b = model.brand
  if (!b || fromProject(b)) return []
  const hits = accentsOf(b).filter((a) => isIndigoViolet(a.lch) || (a.hex !== undefined && DEFAULT_INDIGO_HEX.has(a.hex)))
  if (!hits.length) return []
  const text = rationaleText(b)
  if (BLUE_VIOLET_WORDS.test(text)) return [] // the rationale names the colour: a choice, not a default
  const first = hits[0]!
  return [{
    where: "brand", message: `The accent is the default indigo or violet (${first.label}: hue ${Math.round(first.lch.h)}, chroma ${first.lch.c.toFixed(2)}), the colour most generated interfaces start with`,
    fix: "pick an accent that comes from the project (its domain, its objects, its materials) and say so in the rationale; if the project really is this colour, say that in the rationale or set basedOn to extracted",
  }]
}

// ---- rule: brand.generic ----
const DEFAULT_FONTS = new Set([
  "inter", "system-ui", "system", "ui-sans-serif", "-apple-system", "blinkmacsystemfont", "segoe ui", "roboto", "arial", "helvetica", "helvetica neue",
  "sf pro", "sf pro text", "sf pro display", "san francisco", "open sans", "sans-serif", "default",
])
const fontName = (raw: string): string => (raw.split(",")[0] ?? "").replace(/["']/g, "").trim().toLowerCase()

export function checkBrandGeneric(model: Pick<DesignModel, "brand">): DesignViolation[] {
  const b = model.brand
  if (!b || fromProject(b)) return []
  const out: DesignViolation[] = []
  const text = rationaleText(b)
  if (b.fonts) {
    const names = [fontName(b.fonts.display), fontName(b.fonts.body)]
    if (names.every((n) => DEFAULT_FONTS.has(n)) && !names.some((n) => n.length > 0 && new RegExp(`(^|[^a-z])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z]|$)`, "i").test(text))) {
      out.push({
        where: "brand", message: `Both fonts are the default stack (${b.fonts.display}, ${b.fonts.body}) and the rationale does not mention them`,
        fix: "choose faces for this product, or keep the default and say in the rationale why it suits this project",
      })
    }
  }
  const p = b.palette
  if (p && !accentsOf(b).some((a) => isIndigoViolet(a.lch))) {
    const neutrals = [p.bg, p.surface, p.fg, p.muted, p.border].map(oklchToLch)
    const accent = oklchToLch(p.accent)
    if (accent && isBlue(accent) && neutrals.every((n) => n !== null && isNeutral(n)) && !BLUE_WORDS.test(text)) {
      out.push({
        where: "brand", message: `The palette is neutral grey plus one blue (accent hue ${Math.round(accent.h)}), and the rationale does not tie the blue to the project`,
        fix: "tint the neutrals toward the project's own colour, or say in the rationale where this blue comes from",
      })
    }
  }
  return out
}

// ---- rule: brand.rationale-quality (heuristics, warn only) ----
// i18n-ignore: patterns over what agents write, not UI
const BUZZ = /\b(modern|clean|professional|intuitive|user[- ]friendly|sleek|minimali(?:st|stic)|beautiful|elegant|cutting[- ]edge|state[- ]of[- ]the[- ]art|современн\w*|чист\w+|профессиональн\w*|интуитивн\w*|удобн\w*|стильн\w*|элегантн\w*)/gi
const MIN_WHY = 60
const MIN_DETAIL = 16
const words = (text: string): string[] => (text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [])

/** The words of this project: what its brand and screens call things. A why that shares none of them could be about any product. */
function projectWords(model: Pick<DesignModel, "brand"> & Partial<Pick<DesignModel, "screens" | "components">>): Set<string> {
  const b = model.brand!
  const own = [b.essence, b.summary ?? "", ...(model.screens ?? []).flatMap((s) => [s.name ?? "", s.purpose]), ...(model.components ?? []).map((c) => `${c.name ?? ""} ${c.purpose}`)]
  return new Set(own.flatMap(words))
}

export function checkRationaleQuality(model: Pick<DesignModel, "brand"> & Partial<Pick<DesignModel, "screens" | "components">>): DesignViolation[] {
  const b = model.brand
  const r = b?.rationale
  if (!b || !r) return [] // no rationale at all is brand.rationale's finding
  const out: DesignViolation[] = []
  const why = r.why?.trim() ?? "", detail = r.projectDetail?.trim() ?? ""
  if (!r.sources?.length) out.push({ where: "brand", message: "The rationale names no sources", fix: "list what you studied: file paths (README, docs, styles), links the owner gave, or \"owner brief in chat\"" })
  if (!r.basedOn) out.push({ where: "brand", message: "The rationale does not say what the brand is based on", fix: "set basedOn to new, extracted (taken from the project's code) or owner-reference" })
  if (why && why.length < MIN_WHY) out.push({ where: "brand", message: `The why is ${why.length} characters: too short to say why these decisions follow from this product`, fix: "explain the link between the product, its audience and the choices (colour, type, rules), in a few sentences" })
  if (detail && detail.length < MIN_DETAIL) out.push({ where: "brand", message: `The projectDetail is ${detail.length} characters: it names no concrete detail`, fix: "name a concrete detail only this project has and where the brand uses it" })
  if (why && detail && why.toLowerCase() === detail.toLowerCase()) out.push({ where: "brand", message: "The projectDetail repeats the why word for word", fix: "give a separate, concrete detail of this project" })
  const buzz = [...new Set((why.match(BUZZ) ?? []).map((w) => w.toLowerCase()))]
  if (buzz.length >= 2) out.push({ where: "brand", message: `The why leans on generic words (${buzz.slice(0, 4).join(", ")}) that fit any product`, fix: "replace them with what is true of this product: who uses it, for what, in what situation" })
  const vocab = projectWords(model)
  if (why.length >= MIN_WHY && vocab.size >= 6) {
    const own = new Set(words(`${why} ${detail}`))
    if (![...own].some((w) => vocab.has(w))) out.push({ where: "brand", message: "The rationale shares no words with what the project says about itself (its essence, summary, screens, components)", fix: "tie the why to the product: use its own terms for its users, objects and tasks" })
  }
  return out
}
