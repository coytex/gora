import { describe, expect, it } from "vitest"
import { DESIGN_CHECKS } from "./design"
import { LINT_PRIORITY_SEVERITY, LINT_RULES, lintDesignCode, type LintFile } from "./design-lint"

const html = (body: string, extra = ""): LintFile[] => [{ path: "screen.html", content: `<main>${body}</main>${extra}` }]
const rulesOf = (files: LintFile[], opts = {}) => lintDesignCode(files, opts).map((r) => r.rule)
const has = (files: LintFile[], rule: string, opts = {}) => rulesOf(files, opts).includes(rule as never)

describe("rule catalogue", () => {
  it("maps priorities to severities", () => {
    expect(LINT_PRIORITY_SEVERITY).toEqual({ P0: "block", P1: "warn", P2: "hint" })
  })
  it("agrees with the DESIGN_CHECKS defaults", () => {
    expect(LINT_RULES).toHaveLength(8)
    for (const r of LINT_RULES) {
      const check = DESIGN_CHECKS.find((c) => c.id === r.id)
      expect(check, r.id).toBeTruthy()
      expect(check!.severity).toBe(LINT_PRIORITY_SEVERITY[r.priority])
    }
  })
})

describe("lint.raw-hex", () => {
  it("flags a hex colour in a rule and in markup", () => {
    const r = lintDesignCode([{ path: "a.css", content: ".card {\n  color: #ff0000;\n}" }])
    expect(r.find((x) => x.rule === "lint.raw-hex")).toMatchObject({ where: "a.css:2", line: 2, severity: "warn", priority: "P1" })
    expect(has(html('<p style="color: #abc">x</p>'), "lint.raw-hex")).toBe(true)
    expect(has(html('<svg><path fill="#112233"/></svg>'), "lint.raw-hex")).toBe(true)
  })
  it("does not flag token declarations, url(#id), anchors and entities", () => {
    const css = ":root { --accent: #ff0000; --bg: #fff }\n[data-theme=dark] { --bg: #111 }\n@theme { --color-x: #abcdef; }\n.a { fill: url(#abc); color: var(--accent) }"
    expect(has([{ path: "t.css", content: css }], "lint.raw-hex")).toBe(false)
    expect(has(html('<a href="#fade">x</a>&#039; Order #123'), "lint.raw-hex")).toBe(false)
  })
  it("flags a custom property declared outside a token scope", () => {
    expect(has([{ path: "t.css", content: ".card { --c: #fff }" }], "lint.raw-hex")).toBe(true)
  })
  it("ignores hex inside comments", () => {
    expect(has([{ path: "t.css", content: "/* #fff */ .a { color: var(--x) }" }], "lint.raw-hex")).toBe(false)
  })
  it("caps findings at 5 per rule", () => {
    const css = Array.from({ length: 12 }, (_, i) => `.c${i} { color: #ff00${(10 + i).toString(16)} }`).join("\n")
    expect(lintDesignCode([{ path: "a.css", content: css }]).filter((r) => r.rule === "lint.raw-hex")).toHaveLength(5)
  })
})

describe("lint.external-image", () => {
  it("flags an external img and a CSS url, naming the host", () => {
    const r = lintDesignCode(html('<img src="https://images.unsplash.com/x.jpg" alt="">'))
    expect(r.find((x) => x.rule === "lint.external-image")?.message).toContain("images.unsplash.com")
    expect(has([{ path: "a.css", content: ".h { background: url(https://cdn.example.com/a.png) }" }], "lint.external-image")).toBe(true)
  })
  it("accepts relative, data: and font urls", () => {
    expect(has(html('<img src="/img/a.png" alt=""><img src="data:image/png;base64,AAAA" alt="">'), "lint.external-image")).toBe(false)
    expect(has([{ path: "a.css", content: "@font-face { src: url(https://fonts.gstatic.com/x.woff2) }" }], "lint.external-image")).toBe(false)
  })
})

describe("lint.caps-tracking", () => {
  it("flags uppercase without enough tracking", () => {
    expect(has([{ path: "a.css", content: ".t { text-transform: uppercase; }" }], "lint.caps-tracking")).toBe(true)
    expect(has([{ path: "a.css", content: ".t { text-transform: uppercase; letter-spacing: 0.02em }" }], "lint.caps-tracking")).toBe(true)
    expect(has(html('<span class="uppercase text-xs">A</span>'), "lint.caps-tracking")).toBe(true)
    expect(has(html('<span style="text-transform:uppercase">A</span>'), "lint.caps-tracking")).toBe(true)
  })
  it("accepts enough tracking, also through a variable", () => {
    expect(has([{ path: "a.css", content: ".t { text-transform: uppercase; letter-spacing: 0.08em }" }], "lint.caps-tracking")).toBe(false)
    expect(has([{ path: "a.css", content: ".t { text-transform: uppercase; letter-spacing: 1px }" }], "lint.caps-tracking")).toBe(false)
    expect(has([{ path: "a.css", content: ":root{--track: 0.1em}.t { text-transform: uppercase; letter-spacing: var(--track) }" }], "lint.caps-tracking")).toBe(false)
    expect(has([{ path: "a.css", content: ":root{--track: 0.01em}.t { text-transform: uppercase; letter-spacing: var(--track) }" }], "lint.caps-tracking")).toBe(true)
    expect(has(html('<span class="uppercase tracking-wider">A</span>'), "lint.caps-tracking")).toBe(false)
  })
})

describe("lint.invented-metric", () => {
  it.each(["10,000+ users", "99.9% uptime", "5x faster", "Trusted by 500 companies", "98% of customers", "over 1M downloads", "более 10 000 клиентов", "в 5 раз быстрее", "99,9% аптайм"])(
    "flags %s", (text) => expect(has(html(`<p>${text}</p>`), "lint.invented-metric")).toBe(true),
  )
  it("ignores ordinary numbers, scripts and styles", () => {
    expect(has(html("<p>3 users selected</p><p>Step 2 of 4</p>"), "lint.invented-metric")).toBe(false)
    expect(has(html("<p>ok</p>", "<script>const t='10,000+ users'</script>"), "lint.invented-metric")).toBe(false)
  })
})

describe("lint.placeholder-text", () => {
  it.each(["Lorem ipsum dolor sit amet", "Your text here", "Sample content", "Здесь заглушка", "Лорем ипсум"])("flags %s", (text) =>
    expect(has(html(`<p>${text}</p>`), "lint.placeholder-text")).toBe(true))
  it("passes real copy", () => expect(has(html("<p>Create your first invoice</p>"), "lint.placeholder-text")).toBe(false))
})

describe("lint.accent-overuse", () => {
  const uses = (n: number) => Array.from({ length: n }, () => '<button class="bg-accent">x</button>').join("\n")
  it("flags more than two uses with one finding", () => {
    const r = lintDesignCode(html(uses(3))).filter((x) => x.rule === "lint.accent-overuse")
    expect(r).toHaveLength(1)
    expect(r[0].message).toContain("3 times")
  })
  it("passes two uses, ignores -accent-foreground, css files and style blocks", () => {
    expect(has(html(uses(2)), "lint.accent-overuse")).toBe(false)
    expect(has(html('<i class="text-accent-foreground bg-accent-foreground border-accent-foreground">x</i>'), "lint.accent-overuse")).toBe(false)
    expect(has([{ path: "a.css", content: ".a{color:var(--accent)}.b{color:var(--accent)}.c{color:var(--accent)}" }], "lint.accent-overuse")).toBe(false)
    expect(has(html("<p>x</p>", "<style>.a{color:var(--accent)}.b{color:var(--accent)}.c{color:var(--accent)}</style>"), "lint.accent-overuse")).toBe(false)
  })
  it("counts var(--accent), data-accent and custom names/max", () => {
    expect(has(html('<p style="color:var(--accent)" data-accent>a</p><b class="ring-accent">b</b>'), "lint.accent-overuse")).toBe(true)
    expect(has(html(uses(3)), "lint.accent-overuse", { accentMax: 3 })).toBe(false)
    expect(has(html('<i class="bg-brand text-brand ring-brand"></i>'), "lint.accent-overuse", { accentNames: ["brand"] })).toBe(true)
  })
})

describe("lint.emoji-icon", () => {
  it("flags emoji icons in buttons, list items, headings and icon classes as block", () => {
    const r = lintDesignCode(html("<button>🚀 Launch</button>"))
    expect(r.find((x) => x.rule === "lint.emoji-icon")).toMatchObject({ severity: "block", priority: "P0" })
    expect(has(html("<ul><li>✅ Done</li></ul>"), "lint.emoji-icon")).toBe(true)
    expect(has(html("<h2>Welcome 👋</h2>"), "lint.emoji-icon")).toBe(true)
    expect(has(html('<span class="card-icon">🔥</span>'), "lint.emoji-icon")).toBe(true)
  })
  it("does not flag plain text, digits, ©, ™, arrows or emoji outside those elements", () => {
    expect(has(html("<button>Next → 2</button><li>© 2025 Acme™</li>"), "lint.emoji-icon")).toBe(false)
    expect(has(html("<p>Thanks 🙂</p>"), "lint.emoji-icon")).toBe(false)
  })
})

describe("lint.img-alt", () => {
  it("flags img without alt as hint", () => {
    const r = lintDesignCode(html('<img src="/a.png">'))
    expect(r.find((x) => x.rule === "lint.img-alt")).toMatchObject({ severity: "hint", priority: "P2" })
  })
  it("allows alt and empty alt", () => {
    expect(has(html('<img src="/a.png" alt="Logo"><img src="/b.png" alt="">'), "lint.img-alt")).toBe(false)
  })
})

describe("options", () => {
  const bad = html('<button>🚀</button><p>Lorem ipsum</p><img src="/a.png">')
  it("returns [] for stages 1 and 2", () => {
    expect(lintDesignCode(bad, { stage: 2 })).toEqual([])
    expect(lintDesignCode(bad, { stage: 1 })).toEqual([])
    expect(lintDesignCode(bad).length).toBeGreaterThan(0)
  })
  it("applies manifest overrides: off skips, block raises", () => {
    const r = lintDesignCode(bad, { manifest: { checks: { "lint.emoji-icon": "off", "lint.placeholder-text": "block", "lint.img-alt": "warn" } } })
    expect(r.some((x) => x.rule === "lint.emoji-icon")).toBe(false)
    expect(r.find((x) => x.rule === "lint.placeholder-text")?.severity).toBe("block")
    expect(r.find((x) => x.rule === "lint.img-alt")?.severity).toBe("warn")
  })
  it("sorts block, warn, hint", () => {
    const sev = lintDesignCode(bad).map((x) => x.severity)
    expect(sev).toEqual([...sev].sort((a, b) => ["block", "warn", "hint"].indexOf(a) - ["block", "warn", "hint"].indexOf(b)))
    expect(sev[0]).toBe("block")
    expect(sev[sev.length - 1]).toBe("hint")
  })
  it("survives a big input quickly", () => {
    const big = "<p>" + "a < b ".repeat(30_000) + "</p>" + "#fff".repeat(40_000)
    const t = Date.now()
    lintDesignCode([{ path: "x.html", content: big }])
    expect(Date.now() - t).toBeLessThan(3000)
  })
})
