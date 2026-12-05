import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import postcss from "postcss"
import tailwindcss from "tailwindcss"
import { describe, expect, it } from "vitest"

const require = createRequire(import.meta.url)
const config = require("../../../../../tailwind.config.js")
const globals = readFileSync(fileURLToPath(new URL("../../../styles/globals.css", import.meta.url)), "utf8")

// The token classes the area passes build on; each has to compile to a rule.
const TOKEN_CLASSES = [
  "text-ink-secondary",
  "text-positive",
  "text-negative",
  "text-warning",
  "border-hairline",
  "border-hairline-strong",
  "bg-primary-soft",
  "shadow-soft",
  "shadow-float",
  "text-meta",
  "text-caption",
  "text-body",
  "text-lead",
  "text-title",
  "text-display",
  "text-masthead",
  "disabled:shadow-[inset_0_0_0_1px_theme(colors.hairline.DEFAULT)]",
  "rounded",
  "rounded-sm",
  "rounded-md",
  "rounded-lg",
  "rounded-xl",
  "rounded-2xl",
  "rounded-3xl",
  "rounded-full",
  "transition",
  "transition-colors",
  "ease-out",
]

async function compile(classes: string[]): Promise<string> {
  const result = await postcss([
    tailwindcss({ ...config, content: [{ raw: `<div class="${classes.join(" ")}"></div>`, extension: "html" }] }),
  ]).process("@tailwind utilities;", { from: undefined })
  return result.css
}

describe("design tokens", () => {
  it("compiles every token class", async () => {
    const css = await compile(TOKEN_CLASSES)
    expect(css).toContain("color: hsl(var(--text-secondary) / var(--tw-text-opacity")
    expect(css).toContain("border-color: hsl(var(--foreground) / 0.08)")
    expect(css).toContain("border-color: hsl(var(--foreground) / 0.12)")
    expect(css).toContain("background-color: hsl(var(--primary) / 0.1)")
    expect(css).toContain("0 8px 24px rgba(0, 0, 0, 0.06)")
    expect(css).toContain("inset 0 0 0 1px hsl(var(--foreground) / 0.08)")
    for (const [cls, size, lineHeight] of [
      ["meta", 12, 16], ["caption", 13, 20], ["body", 14, 20], ["lead", 16, 24],
      ["title", 20, 28], ["display", 28, 34], ["masthead", 40, 44],
    ] as const) {
      expect(css).toMatch(new RegExp(`\\.text-${cls} \\{\\s*font-size: ${size}px;\\s*line-height: ${lineHeight}px`))
    }
  })

  it("maps the radius classes onto 6 / 8 / 12 / 18 and keeps rounded-full", async () => {
    const css = await compile(TOKEN_CLASSES)
    for (const [cls, token] of [
      ["rounded", "sm"], ["rounded-sm", "sm"], ["rounded-md", "md"], ["rounded-lg", "lg"],
      ["rounded-xl", "xl"], ["rounded-2xl", "xl"], ["rounded-3xl", "xl"],
    ] as const) {
      expect(css).toMatch(new RegExp(`\\.${cls} \\{\\s*border-radius: var\\(--radius-${token}\\)`))
    }
    expect(css).toMatch(/\.rounded-full \{\s*border-radius: 9999px/)
    const [root] = globals.split(/\n\s*\.dark \{/)
    for (const [name, px] of [["sm", 6], ["md", 8], ["lg", 12], ["xl", 18]] as const) {
      expect(root).toContain(`--radius-${name}: ${px}px;`)
    }
  })

  it("uses one 150ms ease-out curve for transitions", async () => {
    const css = await compile(TOKEN_CLASSES)
    expect(css).toContain("transition-duration: 150ms")
    expect(css).toContain("transition-timing-function: cubic-bezier(0.2, 0, 0, 1)")
  })

  it("has one focus style and no scale or transition-all in the global styles", () => {
    expect(globals).toMatch(/:focus-visible \{\s*outline: 2px solid hsl\(var\(--ring\)\);\s*outline-offset: 1px;/)
    expect(globals).not.toMatch(/transition: all|transition-all|scale\(/)
  })

  it("parses the global and agents stylesheets", async () => {
    const agents = readFileSync(fileURLToPath(new URL("../../../styles/agents-styles.css", import.meta.url)), "utf8")
    for (const css of [globals.replace(/@import[^;]+;/, "").replace(/@source[^;]+;/, ""), agents]) {
      const result = await postcss([tailwindcss({ ...config, content: [{ raw: "<div></div>", extension: "html" }] })]).process(css, { from: undefined })
      expect(result.css.length).toBeGreaterThan(0)
    }
  })

  it("defines the text roles and semantic colours in both themes", () => {
    const [root, dark] = globals.split(/\n\s*\.dark \{/)
    for (const block of [root, dark]) {
      for (const name of ["--text-secondary", "--positive", "--negative", "--warning"]) {
        expect(block).toMatch(new RegExp(`${name}: [\\d.]+ [\\d.]+% [\\d.]+%;`))
      }
    }
  })

  it("keeps no hue-gradient text in the global styles", () => {
    expect(globals).not.toMatch(/chroma-(text|slide)/)
    expect(globals).not.toMatch(/text-transform: uppercase/)
  })
})
