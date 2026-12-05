import { PT_SANS_FONTS } from "./fonts-data"

const RANGES = {
  cyrillic: "U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116",
  ruble: "U+20BD",
  symbols: "U+2190-2193,U+2605,U+2713",
  latin: "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2212,U+2215,U+FEFF,U+FFFD",
}

let cached: string | null = null

/** `@font-face` rules of PT Sans (SIL OFL), base64: embedded in the preview and PDF pages, never fetched. */
export function presentationFontCss(): string {
  cached ??= PT_SANS_FONTS.map((font) => `@font-face{font-family:'PT Sans';font-style:normal;font-weight:${font.weight};font-display:block;src:url(data:font/woff2;base64,${font.base64}) format('woff2');unicode-range:${RANGES[font.subset]}}`).join("")
  return cached
}
