/**
 * Floating surfaces (menus, dropdowns, popovers, tooltips, palettes, toasts) lie ON the window
 * frame, so their colours come from the frame tokens in globals.css (--raised in dark, --panel in
 * light), never from a theme's dropdown / menu colours. The only thing a theme can still break is
 * text contrast, which these pure helpers check.
 */

export interface Rgb { r: number; g: number; b: number }

export function parseHex(hex: string, backgroundHex?: string): Rgb {
  let h = hex.replace(/^#/, "")
  if (h.length === 3 || h.length === 4) h = h.split("").map((c) => c + c).join("")
  const r = parseInt(h.slice(0, 2), 16)
  const g = parseInt(h.slice(2, 4), 16)
  const b = parseInt(h.slice(4, 6), 16)
  if (h.length === 8 && backgroundHex) {
    const a = parseInt(h.slice(6, 8), 16) / 255
    const bg = parseHex(backgroundHex)
    return {
      r: r * a + bg.r * (1 - a),
      g: g * a + bg.g * (1 - a),
      b: b * a + bg.b * (1 - a),
    }
  }
  return { r, g, b }
}

export function toHex({ r, g, b }: Rgb): string {
  const c = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0")
  return `#${c(r)}${c(g)}${c(b)}`
}

export function relativeLuminance({ r, g, b }: Rgb): number {
  const f = (v: number) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}

export function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/** Mix `from` towards `to` by `amount` (0..1). */
export function mix(from: Rgb, to: Rgb, amount: number): Rgb {
  return {
    r: from.r + (to.r - from.r) * amount,
    g: from.g + (to.g - from.g) * amount,
    b: from.b + (to.b - from.b) * amount,
  }
}

/** Share of --popover-foreground painted over the surface for hover / focus / highlighted items. */
export const OVERLAY_ITEM_MIX = 0.1

const MIN_TEXT = 4.5
const BLACK: Rgb = { r: 0, g: 0, b: 0 }
const WHITE: Rgb = { r: 255, g: 255, b: 255 }
const NEAR_BLACK: Rgb = { r: 17, g: 17, b: 19 }
const NEAR_WHITE: Rgb = { r: 245, g: 245, b: 247 }

/** Text on the highlighted item (surface with OVERLAY_ITEM_MIX of the text colour on top). */
export function highlightedContrast(surface: Rgb, text: Rgb): number {
  return contrastRatio(mix(surface, text, OVERLAY_ITEM_MIX), text)
}

/** True when `text` reads on `surface`, also on a hovered item. */
export function isReadableOn(surface: Rgb, text: Rgb): boolean {
  return contrastRatio(surface, text) >= MIN_TEXT && highlightedContrast(surface, text) >= MIN_TEXT
}

/** The theme text colour if it reads on the surface, otherwise a near-white / near-black. */
export function pickOverlayText(surface: Rgb, preferred?: Rgb): Rgb {
  if (preferred && isReadableOn(surface, preferred)) return preferred
  const fallback = relativeLuminance(surface) > 0.4 ? NEAR_BLACK : NEAR_WHITE
  if (isReadableOn(surface, fallback)) return fallback
  return contrastRatio(surface, BLACK) >= contrastRatio(surface, WHITE) ? BLACK : WHITE
}
