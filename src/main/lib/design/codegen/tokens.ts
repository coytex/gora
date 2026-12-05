/**
 * Variables of the design document to the code's tokens: a Tailwind v4 `@theme` block (colour variables become `--color-*`, so
 * `bg-surface` and `text-fg` exist) plus one override block per extra mode (`[data-theme="dark"]`). The names the code uses
 * (`surface`) come from the variable names (`color/surface`), stable and ASCII.
 */
import { translit } from "../../../../shared/design-canvas/translit"
import { defaultVariables, modeFor } from "../../../../shared/design-canvas/variables"
import type { CanvasDocument, VariableCollection } from "../../../../shared/design-canvas/model"
import { TOKEN_RE } from "../../../../shared/design-canvas/model"

/** `color/Surface Alt` to `surface-alt` (the token name in classes), `$` and a leading `color/` dropped. */
export function tokenSlug(variableName: string): string {
  const raw = variableName.replace(/^\$/, "").replace(/^colou?rs?[/.-]/i, "")
  const s = translit(raw).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
  return s || "token"
}

export interface TokenSet {
  /** The text of `tokens.css`. */
  css: string
  /** Variable name (`color/surface`) to the class name part (`surface`). */
  classOf: Map<string, string>
  /** How many colours the theme declares. */
  colors: number
}

const isColor = (s: unknown): s is string => typeof s === "string" && (/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(s) || TOKEN_RE.test(s))
const cssValue = (v: string, byName: Map<string, string>): string => (v.startsWith("$") ? `var(--color-${byName.get(v.slice(1)) ?? tokenSlug(v)})` : v)

/** The theme file. `used` limits the variables to the ones the screens reference when given (the built-in Gora tokens are only written when used). */
export function buildTokens(doc: Pick<CanvasDocument, "variables">, used?: ReadonlySet<string>): TokenSet {
  const classOf = new Map<string, string>()
  const taken = new Set<string>()
  const collections: VariableCollection[] = [...doc.variables.collections, ...defaultVariables().collections]
  const names = new Set<string>()
  const vars: Array<{ c: VariableCollection; name: string; slug: string; values: Record<string, unknown> }> = []
  for (const c of collections) for (const v of c.variables) {
    if (v.type !== "COLOR" || names.has(v.name)) continue
    names.add(v.name)
    if (used && !used.has(v.name) && c.id === "gora:tokens") continue
    let slug = tokenSlug(v.name), n = 2
    const base = slug
    while (taken.has(slug)) slug = `${base}-${n++}`
    taken.add(slug)
    classOf.set(v.name, slug)
    vars.push({ c, name: v.name, slug, values: v.values })
  }
  const light = vars.map((v) => {
    const raw = v.values[modeFor(v.c, "light")] ?? v.values[v.c.defaultModeId]
    return isColor(raw) ? `  --color-${v.slug}: ${cssValue(raw, classOf)};` : null
  }).filter((l): l is string => l !== null)
  const dark = vars.map((v) => {
    const lightMode = modeFor(v.c, "light"), darkMode = modeFor(v.c, "dark")
    if (darkMode === lightMode) return null
    const raw = v.values[darkMode]
    return isColor(raw) ? `  --color-${v.slug}: ${cssValue(raw, classOf)};` : null
  }).filter((l): l is string => l !== null)
  const parts = ["/* @gora-generated: the colour variables of the design (regenerate, do not edit) */", `@theme {\n${light.join("\n")}\n}`]
  if (dark.length) parts.push(`[data-theme="dark"] {\n${dark.join("\n")}\n}`)
  return { css: `${parts.join("\n\n")}\n`, classOf, colors: light.length }
}
