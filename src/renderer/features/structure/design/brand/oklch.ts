/**
 * OKLch to sRGB for the brand views: a pure conversion with gamut mapping, so a colour a screen cannot show (a very chromatic
 * blue at high lightness) is brought into sRGB by lowering its chroma, keeping its lightness and hue, instead of being
 * clipped channel by channel into another colour. Follows the CSS Color 4 recipe (OKLab, then linear sRGB); no dependency.
 */
import { parseOklch } from "../../../../../shared/design"

export interface Srgb {
  /** 0-255, whole numbers. */
  r: number
  g: number
  b: number
  /** 0-1. */
  alpha: number
  hex: string
  /** The colour was outside sRGB and its chroma was lowered to fit. */
  mapped: boolean
}

const EPS = 1e-4

/** OKLab to linear sRGB (not clamped). */
function oklabToLinear(l: number, a: number, b: number): [number, number, number] {
  const l_ = l + 0.3963377774 * a + 0.2158037573 * b
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b
  const s_ = l - 0.0894841775 * a - 1.291485548 * b
  const L = l_ ** 3, M = m_ ** 3, S = s_ ** 3
  return [
    4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
    -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
    -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
  ]
}

const inGamut = (rgb: readonly number[]): boolean => rgb.every((v) => v >= -EPS && v <= 1 + EPS)
const encode = (v: number): number => {
  const c = Math.min(Math.max(v, 0), 1)
  return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055
}
const byte = (v: number): number => Math.round(encode(v) * 255)
const hexByte = (n: number): string => n.toString(16).padStart(2, "0")

/**
 * The sRGB colour of an OKLch triple. Lightness is clamped to 0-1 (white and black are exact), a negative or missing
 * chroma is zero, any hue (also beyond 360 or negative) is turned into a direction; NaN is read as zero.
 */
export function oklchToSrgb(l: number, c: number, h: number, alpha = 1): Srgb {
  const L = Number.isFinite(l) ? Math.min(Math.max(l, 0), 1) : 0
  const C0 = Number.isFinite(c) ? Math.max(c, 0) : 0
  const rad = ((Number.isFinite(h) ? h : 0) * Math.PI) / 180
  const A = Number.isFinite(alpha) ? Math.min(Math.max(alpha, 0), 1) : 1
  const make = (rgb: readonly number[], mapped: boolean): Srgb => {
    const [r, g, b] = rgb.map(byte) as [number, number, number]
    return { r, g, b, alpha: A, hex: `#${hexByte(r)}${hexByte(g)}${hexByte(b)}${A < 1 ? hexByte(Math.round(A * 255)) : ""}`, mapped }
  }
  if (L >= 1 - EPS) return make([1, 1, 1], false)
  if (L <= EPS) return make([0, 0, 0], false)
  const at = (chroma: number) => oklabToLinear(L, chroma * Math.cos(rad), chroma * Math.sin(rad))
  const first = at(C0)
  if (inGamut(first)) return make(first, false)
  // the largest chroma of this lightness and hue that sRGB can show: bisection, the way a browser maps an out-of-gamut colour
  let lo = 0, hi = C0
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2
    if (inGamut(at(mid))) lo = mid
    else hi = mid
  }
  return make(at(lo), true)
}

/** The sRGB colour of an `oklch(...)` string; null when it is not one. */
export function oklchStringToSrgb(raw: string): Srgb | null {
  const parsed = parseOklch(raw)
  return parsed ? oklchToSrgb(parsed.l, parsed.c, parsed.h, parsed.alpha) : null
}

/** `#rrggbb` (`#rrggbbaa` with transparency) of an `oklch(...)` string, or `fallback` when it is not one. */
export function oklchToHex(raw: string, fallback = "#808080"): string {
  return oklchStringToSrgb(raw)?.hex ?? fallback
}

/** Relative luminance (WCAG) of an sRGB colour. */
export function luminance({ r, g, b }: Pick<Srgb, "r" | "g" | "b">): number {
  const lin = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/** The WCAG contrast ratio of two colours, 1 to 21. */
export function contrast(a: Pick<Srgb, "r" | "g" | "b">, b: Pick<Srgb, "r" | "g" | "b">): number {
  const x = luminance(a), y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/** Black or white, whichever reads better on the colour (the text of a button filled with it). */
export function readableOn(color: Pick<Srgb, "r" | "g" | "b">): "#ffffff" | "#0a0a0a" {
  return contrast(color, { r: 255, g: 255, b: 255 }) >= contrast(color, { r: 10, g: 10, b: 10 }) ? "#ffffff" : "#0a0a0a"
}
