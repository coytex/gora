/**
 * Colour variables and modes: `$name` in a colour is looked up in the document's variable collections (a Figma variable collection
 * with modes), then in the built-in `Gora` collection (the v1 tokens `$bg $fg $accent ...`, light and dark). The theme picks the mode
 * whose name says light or dark (otherwise the collection's default mode). Only validated `#rrggbb[aa]` values ever reach CSS.
 */
import type { VariableCollection, VariablesFile } from "./model"
import { TOKEN_RE } from "./model"
import { DEFAULT_TOKENS, type CanvasTheme } from "./tokens"

export const GORA_COLLECTION_ID = "gora:tokens"

/** The v1 tokens as the collection `Gora` with the modes Light and Dark. */
export function defaultVariables(): VariablesFile {
  const names = Object.keys(DEFAULT_TOKENS.light)
  const collection: VariableCollection = {
    id: GORA_COLLECTION_ID, name: "Gora", defaultModeId: "light",
    modes: [{ modeId: "light", name: "Light" }, { modeId: "dark", name: "Dark" }],
    variables: names.map((name) => ({ id: `gora:${name}`, name, type: "COLOR" as const, values: { light: DEFAULT_TOKENS.light[name]!, dark: DEFAULT_TOKENS.dark[name]! } })),
  }
  return { collections: [collection] }
}

// i18n-ignore: names of Figma modes in the owner's language, matched as data
const LIGHT = /^(light|day|светл|дневн)/i
// i18n-ignore: names of Figma modes in the owner's language, matched as data
const DARK = /^(dark|night|тёмн|темн|ночн)/i

/** The mode of a collection for a theme. */
export function modeFor(c: VariableCollection, theme: CanvasTheme): string {
  const re = theme === "dark" ? DARK : LIGHT
  return c.modes.find((m) => re.test(m.name.trim()))?.modeId ?? c.defaultModeId
}

export interface ColorResolver {
  /** A `#rrggbb[aa]` for a colour value (a token is looked up; an unknown one is null). */
  hex(value: string | undefined): string | null
  has(name: string): boolean
}

export function colorResolver(doc: VariablesFile | undefined, theme: CanvasTheme): ColorResolver {
  const byName = new Map<string, { c: VariableCollection; v: VariableCollection["variables"][number] }>()
  for (const c of [...(doc?.collections ?? []), ...defaultVariables().collections]) {
    for (const v of c.variables) if (v.type === "COLOR" && !byName.has(v.name)) byName.set(v.name, { c, v })
  }
  const lookup = (name: string, depth: number): string | null => {
    if (depth > 8) return null
    const e = byName.get(name)
    if (!e) return null
    const val = e.v.values[modeFor(e.c, theme)] ?? e.v.values[e.c.defaultModeId]
    if (typeof val !== "string") return null
    if (val.startsWith("$")) return TOKEN_RE.test(val) ? lookup(val.slice(1), depth + 1) : null
    return /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/.test(val) ? val : null
  }
  return {
    hex: (value) => (value === undefined ? null : value.startsWith("$") ? (TOKEN_RE.test(value) ? lookup(value.slice(1), 0) : null) : /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/.test(value) ? value : null),
    has: (name) => byName.has(name),
  }
}

/** `#rrggbb[aa]` with an extra opacity to a CSS colour (`#rrggbb` when nothing changes, else `rgba()`). */
export function cssColor(hex: string, opacity = 1): string {
  const a = hex.length === 9 ? parseInt(hex.slice(7, 9), 16) / 255 : 1
  const alpha = Math.round(a * opacity * 1000) / 1000
  if (alpha === 1) return hex.slice(0, 7)
  return `rgba(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},${alpha})`
}
