import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

/**
 * The «Аналитика» page has one spacing scale. jsdom cannot measure layout, so this
 * test reads analytics.css and asserts that every margin / padding / gap value is
 * a token of that scale (var(--sp-8|16|24|40|64)), 0, 1px, or `auto` (for
 * centring the sheet). A raw pixel value here is a regression.
 */

const CSS_PATH = resolve(__dirname, "../analytics.css")
const SPACING_PROPS = /^(margin|padding|gap|row-gap|column-gap|margin-(top|right|bottom|left)|padding-(top|right|bottom|left))$/
const TOKENS = new Set(["--sp-8", "--sp-16", "--sp-24", "--sp-40", "--sp-64"])

function declarations(css: string): Array<{ selector: string; prop: string; value: string }> {
  const out: Array<{ selector: string; prop: string; value: string }> = []
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "")
  // Flatten at-rules by removing their outer braces so inner blocks parse the same way.
  const flat = stripped.replace(/@[^{]+\{/g, "").replace(/\}\s*\}/g, "}")
  const block = /([^{}]+)\{([^{}]*)\}/g
  let match: RegExpExecArray | null
  while ((match = block.exec(flat))) {
    const selector = match[1]!.trim()
    for (const decl of match[2]!.split(";")) {
      const idx = decl.indexOf(":")
      if (idx < 0) continue
      out.push({ selector, prop: decl.slice(0, idx).trim(), value: decl.slice(idx + 1).trim() })
    }
  }
  return out
}

function isAllowed(token: string): boolean {
  if (token === "0" || token === "1px" || token === "auto") return true
  const m = /^var\((--sp-\d+)\)$/.exec(token)
  return m != null && TOKENS.has(m[1]!)
}

describe("analytics.css spacing", () => {
  const css = readFileSync(CSS_PATH, "utf8")
  const decls = declarations(css)

  it("defines the five tokens on the page root", () => {
    for (const token of TOKENS) expect(css).toContain(`${token}:`)
  })

  it("uses only the spacing tokens, 0, 1px or auto for margin, padding and gap", () => {
    const spacing = decls.filter((d) => SPACING_PROPS.test(d.prop))
    expect(spacing.length).toBeGreaterThan(15)
    const offenders = spacing
      .flatMap((d) => d.value.split(/\s+/).map((token) => ({ ...d, token })))
      .filter((d) => !isAllowed(d.token))
      .map((d) => `${d.selector} { ${d.prop}: ${d.value} }`)
    expect(offenders).toEqual([])
  })

  it("sets labels in sentence case: no uppercase, no wide tracking, no faded text shades", () => {
    expect(css).not.toMatch(/text-transform:\s*uppercase/)
    expect(css).not.toMatch(/letter-spacing:\s*0\.\d+em/)
    expect(css).not.toMatch(/hsl\(var\(--muted-foreground\)\s*\/\s*0?\.\d+\)/)
  })

  it("keeps one accent: the primary colour, never a hard-coded hue", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i)
    expect(css).not.toMatch(/\brgb\(/)
  })
})
