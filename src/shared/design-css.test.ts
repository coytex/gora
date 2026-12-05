import { describe, expect, it } from "vitest"
import { checkCssTokens, cssInventory, cssVarNameOfToken, prepareText, stripComments, type BrandTokenView } from "./design-css"

const CSS = `
:root { --accent: #ff0000; --space-4: 16px; --unused: 1px; }
.dark { --accent: #aa0000; }
.btn { color: var(--accent); padding: var(--space-4); margin: 12px 8px; border: 1px solid #ccc; background: white; }
.x { color: var(--missing, #000); border-width: 0; top: 0px }
@media (min-width: 768px) { .y { width: 300px } }
`

describe("cssInventory", () => {
  const inv = cssInventory([{ path: "a.css", content: CSS }])
  it("lists declared, referenced, undeclared and unused tokens", () => {
    expect(inv.declared).toEqual(["--accent", "--space-4", "--unused"])
    expect(inv.referenced).toEqual(["--accent", "--missing", "--space-4"])
    expect(inv.undeclaredReferenced).toEqual(["--missing"])
    expect(inv.unused).toEqual(["--unused"])
  })
  it("counts literals outside token declarations", () => {
    // colours: #ccc, white, #000 (fallback) ; pixels: 12px 8px (margin), 300px; 1px hairline, 0px not counted
    expect(inv.literals).toEqual({ colors: 3, pixels: 3 })
    expect(inv.byFile["a.css"]).toEqual({ colors: 3, pixels: 3 })
  })
  it("reads <style> blocks and style attributes of html, per file", () => {
    const r = cssInventory([
      { path: "p.html", content: '<style>:root{--a:1}.k{color:#fff}</style><p style="margin:10px;color:var(--a)">x</p>' },
      { path: "q.css", content: ".z{color:var(--b)}" },
    ])
    expect(r.byFile["p.html"]).toEqual({ colors: 1, pixels: 1 })
    expect(r.undeclaredReferenced).toEqual(["--b"])
    expect(r.declared).toEqual(["--a"])
  })
  it("does not count rgb with var() or token declarations", () => {
    const r = cssInventory([{ path: "a.css", content: ":root{--c: rgb(1 2 3)} .a{color: rgb(var(--c)); background: rgba(0,0,0,.5)}" }])
    expect(r.literals.colors).toBe(1)
  })
})

describe("cssVarNameOfToken", () => {
  it("maps keys to css names", () => {
    expect(cssVarNameOfToken("token:color.accent")).toBe("--color-accent")
    expect(cssVarNameOfToken("token:space.4")).toBe("--space-4")
  })
})

describe("checkCssTokens", () => {
  const tokens: BrandTokenView[] = [
    { key: "token:accent", type: "color", themes: { light: "#FF0000", dark: "#aa0000" } },
    { key: "token:space.4", type: "spacing", value: "1rem" },
  ]
  it("finds no drift when values match (case, short hex, rem/px)", () => {
    const r = checkCssTokens([{ path: "a.css", content: ":root{--accent:#ff0000;--space-4:16px}.dark{--accent:#AA0000}" }], tokens)
    expect(r.findings).toEqual([])
    expect(r.statuses).toEqual({ rawValue: 0, tokenDrift: 0, undeclared: 0 })
  })
  it("detects drift per theme and an undeclared token", () => {
    const r = checkCssTokens(
      [{ path: "a.css", content: ":root{--accent:#00ff00;--space-4:20px}.dark{--accent:#aa0000}.a{color:var(--nope)}" }],
      tokens,
    )
    const drift = r.findings.filter((f) => f.rule === "css.token-drift")
    expect(r.statuses.tokenDrift).toBe(2)
    expect(r.statuses.undeclared).toBe(1)
    expect(drift.find((f) => f.where === "token:accent")?.message).toContain("token drifted from CSS")
    expect(drift.find((f) => f.where === "token:accent")?.severity).toBe("warn")
    expect(drift.find((f) => f.message.includes("undeclared token"))?.where).toBe("a.css:1")
  })
  it("compares the dark value in the dark scope", () => {
    const r = checkCssTokens([{ path: "a.css", content: ":root{--accent:#ff0000}.dark{--accent:#123456}" }], tokens.slice(0, 1))
    expect(r.statuses.tokenDrift).toBe(1)
    expect(r.findings[0].message).toContain("(dark)")
  })
  it("a brand token missing from CSS is not an undeclared reference", () => {
    const r = checkCssTokens([{ path: "a.css", content: ".a{color:var(--accent)}" }], tokens)
    expect(r.statuses.undeclared).toBe(0)
  })
  it("raw values block in claimed files and warn elsewhere; default all claimed", () => {
    const files = [
      { path: "new.css", content: ".a{color:#fff;padding:13px}" },
      { path: "old.css", content: ".b{color:#000}" },
      { path: "clean.css", content: ".c{color:var(--x)}" },
    ]
    const claimed = checkCssTokens(files, [], { claimedFiles: ["new.css"] })
    expect(claimed.statuses.rawValue).toBe(2)
    expect(claimed.findings.find((f) => f.where.startsWith("new.css"))).toMatchObject({ rule: "code.raw-values", severity: "block" })
    expect(claimed.findings.find((f) => f.where.startsWith("old.css"))?.severity).toBe("warn")
    expect(claimed.findings.find((f) => f.where.startsWith("new.css"))?.message).toContain("raw value")
    const all = checkCssTokens(files, [])
    expect(all.findings.filter((f) => f.severity === "block")).toHaveLength(2)
  })
  it("honours manifest overrides and rawBudget", () => {
    const files = [{ path: "a.css", content: ".a{color:#fff}.b{margin:5px}" }]
    expect(checkCssTokens(files, [], { manifest: { checks: { "code.raw-values": "off" } } }).findings).toEqual([])
    expect(checkCssTokens(files, [], { manifest: { checks: { "code.raw-values": "hint" } } }).findings[0].severity).toBe("hint")
    expect(checkCssTokens(files, [], { rawBudget: 2 }).findings).toEqual([])
  })
})

function naiveStrip(text: string): string {
  let out = text
  for (const [open, close] of [["/*", "*/"], ["<!--", "-->"]] as const) {
    let from = 0
    for (;;) {
      const a = out.indexOf(open, from)
      if (a < 0) break
      const b = out.indexOf(close, a + open.length)
      const end = b < 0 ? out.length : b + close.length
      out = out.slice(0, a) + out.slice(a, end).replace(/[^\n]/g, " ") + out.slice(end)
      from = end
    }
  }
  return out
}

describe("stripComments", () => {
  it("matches the naive reference on random inputs", () => {
    const pieces = ["/*", "*/", "<!--", "-->", "\n", "a", " ", "{", "}", "--x:1;", "/", "*", "<", "!", "-", ">"]
    let seed = 12345
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
    for (let t = 0; t < 400; t++) {
      let s = ""
      const len = Math.floor(rnd() * 40)
      for (let i = 0; i < len; i++) s += pieces[Math.floor(rnd() * pieces.length)]
      expect(stripComments(s)).toBe(naiveStrip(s))
      expect(stripComments(s).length).toBe(s.length)
    }
  })
  it("is linear on a large input", () => {
    const big = "/* c */ a{b:c}\n".repeat(16_000).slice(0, 200_000)
    const t0 = performance.now()
    const out = stripComments(big)
    expect(performance.now() - t0).toBeLessThan(150)
    expect(out.length).toBe(big.length)
  })
  it("blanks // comments only for scss/less paths", () => {
    const src = "// :root { --primary: #f00 }\n:root { --primary: #00f; background: url(//cdn/x.png); content: \"//\" } // tail\n"
    const scss = prepareText(src, "a.scss")
    expect(scss.length).toBe(src.length)
    expect(scss).not.toContain("#f00")
    expect(scss).toContain("url(//cdn/x.png)")
    expect(scss).toContain("\"//\"")
    expect(scss).not.toContain("tail")
    expect(scss.split("\n").length).toBe(src.split("\n").length)
    expect(prepareText(src, "a.less")).toBe(scss)
    expect(prepareText(src, "a.css")).toBe(src)
    expect(prepareText(src)).toBe(src)
    expect(prepareText("a{background:url(http://x)}", "a.css")).toBe("a{background:url(http://x)}")
  })
  it("handles block comments next to // in scss", () => {
    const s = "a { /* x // y */ --a: 1 }\n// z /* open\n--b: 2"
    const out = stripComments(s, true)
    expect(out).toContain("--a: 1")
    expect(out).toContain("--b: 2")
    expect(out.length).toBe(s.length)
  })
})
