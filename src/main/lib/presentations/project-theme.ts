/**
 * Design tokens of the project for `theme.fromProject`. Gora has no design module yet, so this reads the convention:
 * `<root>/.gora/design/tokens.json` (any nesting: keys accent/primary/brand) or a CSS file with `--accent`-like
 * variables. Only the accent is taken (it is stored in the deck, so exports stay reproducible).
 */
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

function normalizeHex(value: unknown): string | null {
  if (typeof value !== "string") return null
  const v = value.trim()
  if (/^#[0-9a-fA-F]{6}$/.test(v)) return v.toUpperCase()
  if (/^#[0-9a-fA-F]{3}$/.test(v)) return `#${v.slice(1).split("").map((c) => c + c).join("")}`.toUpperCase()
  return null
}

const ACCENT_KEYS = /^(--)?(color-)?(accent|brand|primary)(-color)?$/i

function fromJson(value: unknown, depth = 0): string | null {
  if (!value || typeof value !== "object" || depth > 4) return null
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (ACCENT_KEYS.test(key)) {
      const direct = normalizeHex(item) ?? normalizeHex((item as { value?: unknown } | null)?.value) ?? normalizeHex((item as { light?: unknown } | null)?.light)
      if (direct) return direct
    }
  }
  for (const item of Object.values(value as Record<string, unknown>)) {
    const nested = fromJson(item, depth + 1)
    if (nested) return nested
  }
  return null
}

export function readProjectAccent(root: string): { accent: string; source: string } | null {
  const json = join(root, ".gora", "design", "tokens.json")
  if (existsSync(json)) {
    try {
      const accent = fromJson(JSON.parse(readFileSync(json, "utf8")))
      if (accent) return { accent, source: ".gora/design/tokens.json" }
    } catch { /* unreadable: try the next source */ }
  }
  for (const rel of [".gora/design/tokens.css", "tokens.css", "src/tokens.css", "src/styles/tokens.css", "styles/tokens.css", "src/styles/globals.css", "src/index.css"]) {
    const path = join(root, rel)
    if (!existsSync(path)) continue
    try {
      const css = readFileSync(path, "utf8").slice(0, 400_000)
      for (const match of css.matchAll(/(--[\w-]+)\s*:\s*(#[0-9a-fA-F]{3,6})\b/g)) {
        if (ACCENT_KEYS.test(match[1]!)) {
          const accent = normalizeHex(match[2])
          if (accent) return { accent, source: rel }
        }
      }
    } catch { /* next */ }
  }
  return null
}
