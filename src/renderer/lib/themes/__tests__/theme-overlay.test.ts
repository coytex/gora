import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { BUILTIN_THEMES } from "../builtin-themes"
import { CURSOR_DARK, CURSOR_LIGHT, CURSOR_MIDNIGHT } from "../cursor-themes"
import {
  generateCSSVariables, generateOverlayVariables, applyCSSVariables, removeCSSVariables,
  FRAME_SURFACE_DARK_HEX, FRAME_SURFACE_LIGHT_HEX,
} from "../vscode-to-css-mapping"
import {
  contrastRatio, highlightedContrast, isReadableOn, mix, parseHex, pickOverlayText, toHex, OVERLAY_ITEM_MIX,
} from "../overlay-surface"

const THEMES = [...BUILTIN_THEMES, CURSOR_DARK, CURSOR_LIGHT, CURSOR_MIDNIGHT]

const css = readFileSync(join(fileURLToPath(new URL("../../..", import.meta.url)), "styles/globals.css"), "utf8")
const block = (selector: RegExp) => {
  const m = css.match(selector)
  if (!m) throw new Error(`no block ${selector}`)
  return css.slice(m.index!, css.indexOf("\n  }", m.index!))
}
const LIGHT_BLOCK = block(/\n  :root \{/)
const DARK_BLOCK = block(/\n  \.dark \{/)
const decl = (b: string, name: string) => b.match(new RegExp(`--${name}:\\s*([^;]+);`))?.[1].trim()

function hslToRgb(value: string) {
  const [h, s, l] = value.split("/")[0].trim().split(/\s+/).map((x) => parseFloat(x))
  const S = s / 100, L = l / 100
  const k = (n: number) => (n + h / 30) % 12
  const a = S * Math.min(L, 1 - L)
  const f = (n: number) => 255 * (L - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1))))
  return { r: f(0), g: f(8), b: f(4) }
}
const frame = (b: string, name: string) => hslToRgb(decl(b, name)!)

describe("stylesheet defaults (no theme applied)", () => {
  it("dark: popover is the raised frame surface, light: the white panel", () => {
    expect(decl(DARK_BLOCK, "popover")).toBe("var(--raised)")
    expect(decl(LIGHT_BLOCK, "popover")).toBe("var(--panel)")
    expect(decl(DARK_BLOCK, "popover-foreground")).toBe("var(--foreground)")
    expect(decl(LIGHT_BLOCK, "popover-foreground")).toBe("var(--foreground)")
  })
  it("the hex constants match the frame tokens", () => {
    expect(toHex(frame(DARK_BLOCK, "raised"))).toBe(FRAME_SURFACE_DARK_HEX)
    expect(toHex(frame(LIGHT_BLOCK, "panel"))).toBe(FRAME_SURFACE_LIGHT_HEX)
  })
  for (const [name, b, surfaceToken] of [["dark", DARK_BLOCK, "raised"], ["light", LIGHT_BLOCK, "panel"]] as const) {
    it(`${name}: default text and border read on the surface and on the panel`, () => {
      const surface = frame(b, surfaceToken)
      expect(isReadableOn(surface, frame(b, "foreground"))).toBe(true)
      const border = hslToRgb(decl(b, "popover-border")!)
      expect(contrastRatio(border, surface)).toBeGreaterThanOrEqual(1.15)
      expect(contrastRatio(border, frame(b, "panel"))).toBeGreaterThanOrEqual(1.15)
    })
  }
})

describe("every built-in theme leaves menus on the frame", () => {
  it("covers light and dark themes", () => {
    expect(THEMES.some((t) => t.type === "light")).toBe(true)
    expect(THEMES.some((t) => t.type === "dark")).toBe(true)
  })

  for (const theme of THEMES) {
    it(`${theme.id}: surface and border from the frame, text readable`, () => {
      const vars = generateCSSVariables(theme.colors)
      // a theme's dropdown / menu / widget colours never reach the menus
      expect(vars["--popover"]).toBeUndefined()
      expect(vars["--popover-border"]).toBeUndefined()
      const b = theme.type === "light" ? LIGHT_BLOCK : DARK_BLOCK
      const surface = frame(b, theme.type === "light" ? "panel" : "raised")
      const fg = vars["--popover-foreground"] ?? vars["--foreground"] ?? decl(b, "foreground")!
      const text = hslToRgb(fg)
      // HSL rounding to whole percents costs a little contrast, so allow a small margin.
      expect(contrastRatio(surface, text)).toBeGreaterThanOrEqual(4.4)
      expect(highlightedContrast(surface, text)).toBeGreaterThanOrEqual(4.3)
      const border = hslToRgb(decl(b, "popover-border")!)
      expect(contrastRatio(border, surface)).toBeGreaterThanOrEqual(1.15)
      expect(contrastRatio(border, frame(b, "panel"))).toBeGreaterThanOrEqual(1.15)
    })
  }

  it("a theme's dropdown.background does not reach --popover", () => {
    const vars = generateCSSVariables({
      "editor.background": "#101010", foreground: "#eeeeee",
      "dropdown.background": "#2c2f34", "menu.background": "#2c2f34", "editorWidget.background": "#2c2f34",
    })
    expect(vars["--popover"]).toBeUndefined()
    expect(Object.values(vars).join(" ")).not.toContain("217.5 8.3% 18.8%")
  })
})

describe("generateOverlayVariables", () => {
  it("emits nothing when the theme foreground reads on the frame surface", () => {
    expect(generateOverlayVariables({ foreground: "#e6e6e6" }, "#1e1e1e")).toEqual({})
  })
  it("replaces a foreground that does not read on the frame surface", () => {
    const v = generateOverlayVariables({ foreground: "#303030" }, "#1e1e1e")
    expect(hslToRgb(v["--popover-foreground"]).r).toBeGreaterThan(200)
    const light = generateOverlayVariables({ foreground: "#f0f0f0" }, "#ffffff")
    expect(hslToRgb(light["--popover-foreground"]).r).toBeLessThan(60)
  })
  it("pickOverlayText keeps a readable preference", () => {
    const s = parseHex("#262626")
    expect(pickOverlayText(s, parseHex("#cccccc"))).toEqual(parseHex("#cccccc"))
  })
  it("item mix constant keeps text readable", () => {
    const surface = parseHex("#262626")
    expect(contrastRatio(mix(surface, parseHex("#cccccc"), OVERLAY_ITEM_MIX), parseHex("#cccccc"))).toBeGreaterThan(4.5)
  })
})

describe("live theme switch", () => {
  it("applies and removes theme variables on the root element", () => {
    const store = new Map<string, string>()
    const el = { style: { setProperty: (k: string, v: string) => void store.set(k, v), removeProperty: (k: string) => void store.delete(k), getPropertyValue: (k: string) => store.get(k) ?? "" } } as unknown as HTMLElement
    const dark = THEMES.find((t) => t.type === "dark")!
    applyCSSVariables({ ...generateCSSVariables(dark.colors), "--popover-foreground": "0 0% 50%" }, el)
    expect(el.style.getPropertyValue("--popover")).toBe("")
    removeCSSVariables(el)
    expect(el.style.getPropertyValue("--popover-foreground")).toBe("")
  })
})
