import { describe, expect, it } from "vitest"
import type { DesignBrand } from "../../../../../shared/design"
import { emptyDesignScan, type DesignScan } from "../../../../../shared/design-scan"
import { brandFindings, brandPalettes, contrastOfHex, fontStack, hexesOfPalette, historyLine, lacksRationale, onColor, rationaleOf, ruleViolations, violationTotal } from "./brand-model"

const palette = (accent: string, bg = "oklch(0.99 0 0)") => ({ bg, surface: "oklch(0.97 0.005 190)", fg: "oklch(0.2 0.02 190)", muted: "oklch(0.55 0.02 190)", border: "oklch(0.9 0.01 190)", accent })
const color = (key: string, role: string, light: string, dark: string) => ({ key, type: "color" as const, role: role as never, themes: { light, dark } })

describe("brandPalettes", () => {
  it("takes the OKLch palette of a brand in both themes", () => {
    const p = brandPalettes({ tokens: [], palette: palette("oklch(0.55 0.1 190)"), paletteDark: palette("oklch(0.7 0.1 190)", "oklch(0.15 0 0)") })!
    expect(p.source).toBe("palette")
    expect(p.light.bg).toBe("#fcfcfc")
    expect(p.light.accent).toMatch(/^#[0-9a-f]{6}$/)
    expect(p.dark!.bg).not.toBe(p.light.bg)
  })

  it("has no dark palette when the brand has none", () => {
    expect(brandPalettes({ tokens: [], palette: palette("oklch(0.55 0.1 190)") })!.dark).toBeNull()
  })

  it("falls back to the colour tokens by role for a brand without a direction", () => {
    const brand = { tokens: [color("token:color.bg", "background", "#ffffff", "#0b0b0c"), color("token:color.fg", "text", "#111111", "#eeeeee"), color("token:color.accent", "accent", "#0034ff", "#4d79ff")] } as unknown as Pick<DesignBrand, "tokens">
    const p = brandPalettes(brand as never)!
    expect(p.source).toBe("tokens")
    expect(p.light).toMatchObject({ bg: "#ffffff", fg: "#111111", accent: "#0034ff" })
    expect(p.dark).toMatchObject({ bg: "#0b0b0c", accent: "#4d79ff" })
  })

  it("is null when a brand has neither a direction nor a background and a text colour", () => {
    expect(brandPalettes({ tokens: [] } as never)).toBeNull()
    expect(brandPalettes({ tokens: [color("token:color.accent", "accent", "#0034ff", "#4d79ff")] } as never)).toBeNull()
  })

  it("turns a malformed colour into a fallback instead of throwing", () => {
    const h = hexesOfPalette({ ...palette("oklch(0.55 0.1 190)"), bg: "nope" } as never)
    expect(h.bg).toBe("#ffffff")
  })
})

describe("fonts and colours", () => {
  it("builds a font stack with a system fallback, and strips quotes and braces from the name", () => {
    expect(fontStack("Inter Tight")).toBe('"Inter Tight", system-ui, -apple-system, Segoe UI, sans-serif')
    expect(fontStack('Evil"; } body {', "display")).not.toMatch(/[;{}]/)
    expect(fontStack(undefined, "mono")).toContain("monospace")
  })

  it("picks a readable text colour and measures contrast", () => {
    expect(onColor("#0034ff")).toBe("#ffffff")
    expect(onColor("#f5f5dc")).toBe("#0a0a0a")
    expect(contrastOfHex("#000000", "#ffffff")).toBeCloseTo(21, 0)
    expect(contrastOfHex("nope", "#ffffff")).toBe(1)
  })
})

const scan = (over: Partial<DesignScan> = {}): DesignScan => ({ ...emptyDesignScan(10), stacks: ["tailwind4"], rawValues: [{ file: "a.tsx", colors: 4, sizes: 2, spacing: 1 }, { file: "b.tsx", colors: 3, sizes: 0, spacing: 5 }], ...over })

describe("ruleViolations", () => {
  const rules = [
    { id: "colors", text: "No raw colours", check: "raw-color" }, { id: "sizes", text: "Sizes from the scale", check: "raw-size" },
    { id: "space", text: "Space by the grid", check: "raw-spacing" }, { id: "radius", text: "Round corners", check: "raw-radius" }, { id: "tone", text: "Plain words" },
  ]

  it("counts what the scan found per kind, and says nothing for a rule with no check or a kind the scan does not count", () => {
    const v = ruleViolations(rules, [], scan())
    expect(v.map((x) => x.fromScan)).toEqual([7, 2, 6, null, null])
  })

  it("counts the open findings of the rule's checks", () => {
    const v = ruleViolations(rules, [{ rule: "lint.raw-hex" }, { rule: "lint.raw-hex" }, { rule: "code.raw-values" }, { rule: "brand.contrast" }], null)
    expect(v.map((x) => x.fromChecks)).toEqual([3, 1, 1, 1, null])
  })

  it("works with an empty scan or none: no scan numbers, the checks still count", () => {
    for (const s of [null, emptyDesignScan()]) {
      const v = ruleViolations(rules, [], s)
      expect(v.every((x) => x.fromScan === null)).toBe(true)
      expect(v.slice(0, 4).every((x) => x.fromChecks === 0)).toBe(true)
    }
  })

  it("gives one number per row: the larger of the two, null when there is no count at all", () => {
    expect(violationTotal({ fromChecks: 3, fromScan: 7 })).toBe(7)
    expect(violationTotal({ fromChecks: 0, fromScan: null })).toBe(0)
    expect(violationTotal({ fromChecks: null, fromScan: null })).toBeNull()
  })
})

describe("the owner's side of the brand", () => {
  const finding = (rule: string, where: string, severity = "warn") => ({ rule, where, severity, message: "m", fix: "f" })
  it("keeps the findings that are about the brand: its rules, the brand itself and its tokens", () => {
    const all = [finding("brand.rationale", "brand", "block"), finding("brand.contrast", "token:color.text"), finding("lint.raw-hex", "a.tsx:1"), finding("screen.states", "screen:web/a"), finding("links.dangling", "token:color.x")]
    expect(brandFindings(all as never).map((f) => f.rule)).toEqual(["brand.rationale", "brand.contrast", "links.dangling"])
  })

  it("reads a history row from its own words: summary, then title, then essence", () => {
    expect(historyLine({ summary: "S", title: "T", essence: "E" })).toBe("S")
    expect(historyLine({ title: "T", essence: "E" })).toBe("T")
    expect(historyLine({ essence: "E" })).toBe("E")
    expect(historyLine({ essence: "" })).toBeNull()
  })

  it("reads the rationale of a brand and the one-line rationale of an earlier file", () => {
    expect(rationaleOf({})).toBeNull()
    expect(rationaleOf({ rationale: "one line" })).toEqual({ sources: [], legacy: "one line" })
    expect(rationaleOf({ rationale: { why: "w", projectDetail: "d", sources: ["README.md"], basedOn: "extracted" } })).toEqual({ why: "w", projectDetail: "d", sources: ["README.md"], basedOn: "extracted" })
    expect(rationaleOf({ rationale: { basedOn: "new" } })).toEqual({ sources: [], basedOn: "new" })
  })

  it("says a brand lacks a rationale when it has neither a why nor a projectDetail", () => {
    expect(lacksRationale({})).toBe(true)
    expect(lacksRationale({ rationale: { sources: ["a"], basedOn: "new" } })).toBe(true)
    expect(lacksRationale({ rationale: { why: "  " } })).toBe(true)
    expect(lacksRationale({ rationale: { why: "w" } })).toBe(false)
    expect(lacksRationale({ rationale: { projectDetail: "d" } })).toBe(false)
  })
})
