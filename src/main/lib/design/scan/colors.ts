/**
 * CSS colour values to sRGB and OKLab, and a perceptual comparison. Used to tell a drifted token from a re-written one
 * (`#0034ff` and `oklch(0.4634 0.2635 264.1)` are the same colour) and to turn adopted CSS colours into the hex the brand wants.
 * Pure. Understands hex, rgb(), hsl(), hwb(), oklch(), oklab(), a few named colours and (opt-in) the bare `H S% L%` triplets of shadcn-style CSS.
 */

export interface Rgba { r: number; g: number; b: number; /** 0-1 */ a: number }
export interface Oklab { l: number; a: number; b: number }

const NAMED: Record<string, string> = {
  white: "#ffffff", black: "#000000", red: "#ff0000", green: "#008000", blue: "#0000ff", yellow: "#ffff00", orange: "#ffa500", purple: "#800080",
  pink: "#ffc0cb", gray: "#808080", grey: "#808080", silver: "#c0c0c0", navy: "#000080", teal: "#008080", cyan: "#00ffff", aqua: "#00ffff",
  magenta: "#ff00ff", fuchsia: "#ff00ff", lime: "#00ff00", maroon: "#800000", olive: "#808000", brown: "#a52a2a", gold: "#ffd700", indigo: "#4b0082",
  violet: "#ee82ee", coral: "#ff7f50", crimson: "#dc143c", tomato: "#ff6347", salmon: "#fa8072", khaki: "#f0e68c", ivory: "#fffff0", beige: "#f5f5dc",
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
const byte = (n: number) => Math.round(clamp(n, 0, 255))

function fromHex(raw: string): Rgba | null {
  const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(raw)
  if (!m) return null
  let h = m[1]!
  if (h.length <= 4) h = [...h].map((c) => c + c).join("")
  return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: h.length === 8 ? Math.round((parseInt(h.slice(6, 8), 16) / 255) * 1000) / 1000 : 1 }
}

/** Splits the inside of a colour function on commas, spaces and `/`. */
const parts = (inner: string): string[] => inner.trim().split(/[\s,/]+/).filter(Boolean)
const num = (s: string | undefined, percentOf = 1): number | null => {
  if (s === undefined) return null
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(%|deg|turn|rad)?$/i.exec(s)
  if (!m) return null
  let v = Number(m[1])
  if (m[2] === "%") v = (v / 100) * percentOf
  else if (m[2] === "turn") v *= 360
  else if (m[2] === "rad") v = (v * 180) / Math.PI
  return Number.isFinite(v) ? v : null
}
const alphaOf = (s: string | undefined): number | null => (s === undefined ? 1 : num(s, 1))

function hslToRgb(h: number, s: number, l: number, a: number): Rgba {
  const hh = (((h % 360) + 360) % 360) / 360
  const ss = clamp(s, 0, 1)
  const ll = clamp(l, 0, 1)
  const q = ll < 0.5 ? ll * (1 + ss) : ll + ss - ll * ss
  const p = 2 * ll - q
  const f = (t: number) => {
    const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t
    return x < 1 / 6 ? p + (q - p) * 6 * x : x < 1 / 2 ? q : x < 2 / 3 ? p + (q - p) * (2 / 3 - x) * 6 : p
  }
  return { r: byte(f(hh + 1 / 3) * 255), g: byte(f(hh) * 255), b: byte(f(hh - 1 / 3) * 255), a: clamp(a, 0, 1) }
}

const gamma = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)
const linear = (c: number) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }

export function oklabToRgba(l: number, a: number, b: number, alpha = 1): Rgba {
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3
  const r = 4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_
  const g = -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_
  const bl = -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_
  return { r: byte(gamma(clamp(r, 0, 1)) * 255), g: byte(gamma(clamp(g, 0, 1)) * 255), b: byte(gamma(clamp(bl, 0, 1)) * 255), a: clamp(alpha, 0, 1) }
}

export function toOklab(c: Rgba): Oklab {
  const r = linear(c.r), g = linear(c.g), b = linear(c.b)
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return { l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s }
}

/** `hslTriplet`: also read a bare `222.2 47.4% 11.2%` (the shadcn way of writing `hsl(var(--x))` values). */
export function parseColor(value: string, opts: { hslTriplet?: boolean } = {}): Rgba | null {
  const v = value.trim().toLowerCase().replace(/\s*!important$/, "")
  if (!v || v.length > 120) return null
  if (v === "transparent") return { r: 0, g: 0, b: 0, a: 0 }
  if (v.startsWith("#")) return fromHex(v)
  if (NAMED[v]) return fromHex(NAMED[v]!)
  const fn = /^(rgba?|hsla?|hwb|oklch|oklab)\(\s*([^()]*)\)$/.exec(v)
  if (fn) {
    const p = parts(fn[2]!)
    if (p.some((x) => x.includes("var") || x === "none")) return null
    const name = fn[1]!
    if (name === "rgb" || name === "rgba") {
      const [r, g, b] = [0, 1, 2].map((i) => (p[i]?.endsWith("%") ? num(p[i], 255) : num(p[i])))
      const a = alphaOf(p[3])
      return r === null || g === null || b === null || r === undefined || g === undefined || b === undefined || a === null ? null : { r: byte(r), g: byte(g), b: byte(b), a: clamp(a, 0, 1) }
    }
    if (name === "hsl" || name === "hsla") {
      const h = num(p[0]), s = num(p[1], 1), l = num(p[2], 1), a = alphaOf(p[3])
      return h === null || s === null || l === null || a === null ? null : hslToRgb(h, s, l, a)
    }
    if (name === "hwb") {
      const h = num(p[0]), w = num(p[1], 1), bk = num(p[2], 1), a = alphaOf(p[3])
      if (h === null || w === null || bk === null || a === null) return null
      const sum = w + bk
      const [ww, bb] = sum > 1 ? [w / sum, bk / sum] : [w, bk]
      const base = hslToRgb(h, 1, 0.5, a)
      const mix = (c: number) => byte((c / 255) * (1 - ww - bb) * 255 + ww * 255)
      return { r: mix(base.r), g: mix(base.g), b: mix(base.b), a: base.a }
    }
    if (name === "oklch") {
      const l = num(p[0], 1), c = num(p[1], 0.4), h = num(p[2]), a = alphaOf(p[3])
      if (l === null || c === null || h === null || a === null) return null
      return oklabToRgba(l, c * Math.cos((h * Math.PI) / 180), c * Math.sin((h * Math.PI) / 180), a)
    }
    const l = num(p[0], 1), aa = num(p[1], 0.4), bb = num(p[2], 0.4), a = alphaOf(p[3])
    return l === null || aa === null || bb === null || a === null ? null : oklabToRgba(l, aa, bb, a)
  }
  if (opts.hslTriplet) {
    const m = /^(-?\d+(?:\.\d+)?)(?:deg)?[\s,]+(\d+(?:\.\d+)?)%[\s,]+(\d+(?:\.\d+)?)%(?:\s*\/\s*(\d*\.?\d+%?))?$/.exec(v)
    if (m) {
      const a = m[4] === undefined ? 1 : m[4].endsWith("%") ? Number(m[4].slice(0, -1)) / 100 : Number(m[4])
      return hslToRgb(Number(m[1]), Number(m[2]) / 100, Number(m[3]) / 100, a)
    }
  }
  return null
}

const hex2 = (n: number) => byte(n).toString(16).padStart(2, "0")
/** `#rrggbb`, or `#rrggbbaa` when the colour is not opaque. */
export function toHex(c: Rgba): string {
  return `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}${c.a < 1 ? hex2(c.a * 255) : ""}`
}

/** OKLab distance times 100 (about 2 is the smallest difference an eye notices), plus the alpha difference times 100. */
export function colorDelta(x: Rgba, y: Rgba): number {
  const p = toOklab(x), q = toOklab(y)
  return 100 * (Math.hypot(p.l - q.l, p.a - q.a, p.b - q.b) + Math.abs(x.a - y.a))
}

/** Below this distance two colours count as the same value (rounding in hex or OKLch must not read as drift). */
export const COLOR_TOLERANCE = 2

/** True when both parse as colours and are within the tolerance. False when either is not a colour. */
export function sameColor(a: string, b: string, tolerance = COLOR_TOLERANCE, opts: { hslTriplet?: boolean } = {}): boolean {
  const x = parseColor(a, opts), y = parseColor(b, opts)
  return !!x && !!y && colorDelta(x, y) <= tolerance
}
