/** `brand.ignores-scan`: a brand that uses none of the colours and fonts the project's code already has, without saying why. */
import { describe, expect, it } from "vitest"
import { brandSchema, type DesignBrand } from "../../../../shared/design"
import { emptyDesignScan, type DesignScan } from "../../../../shared/design-scan"
import { checkBrandIgnoresScan, scannedColours, scannedFonts } from "../brand-rules"
import { saveScan } from "../profile-store"
import { runDesignTool } from "../tool-run"
import { CHAT, cleanupRoots, completeBrandFixture, rationaleFixture, tempRoot, toolDeps } from "./helpers"

cleanupRoots()
type R = Record<string, any>

const tok = (name: string, values: Record<string, string>, kind?: string) => ({ id: `t-${name}`, name, values, source: { file: "src/styles.css", line: 1 }, ...(kind ? { kind } : {}) })
const scanOf = (tokens: ReturnType<typeof tok>[]): DesignScan => ({ ...emptyDesignScan(5), scannedAt: 5, tokens: tokens as never })
const { key: _key, ...data } = completeBrandFixture()
void _key
const brand = (over: Record<string, unknown> = {}): DesignBrand => brandSchema.parse({ key: "brand", ...data, ...over })

// the code of a project that is red and set in a serif face: nothing like the fixture brand's teal and its Fixture faces
const redAndSerif = scanOf([
  tok("--brand", { default: "#d7263d" }, "color"), tok("--bg", { default: "#ffffff" }, "color"), tok("--ink", { default: "#111111" }, "color"),
  tok("--font-display", { default: '"Libre Baskerville", Georgia, serif' }, "font"),
])

describe("what the scan read", () => {
  it("keeps the colours that have a hue, each once, and the first name of each font stack", () => {
    const s = scanOf([
      tok("--a", { light: "#d7263d", dark: "oklch(0.7 0.2 20)" }, "color"), tok("--b", { default: "#D7263D" }, "color"),
      tok("--grey", { default: "#808080" }, "color"), tok("--white", { default: "white" }, "color"), tok("--odd", { default: "var(--x)" }, "color"),
      tok("--f1", { default: "Inter, sans-serif" }, "font"), tok("--f2", { default: "system-ui" }, "font"), tok("--f3", { default: '"Libre Baskerville", serif' }, "font"),
    ])
    expect(scannedColours(s).map((c) => c.value)).toHaveLength(2)
    expect(scannedColours(s)[0]!.value).toBe("#d7263d")
    expect(scannedFonts(s)).toEqual(["inter", "libre baskerville"])
  })
})

describe("checkBrandIgnoresScan", () => {
  it("is quiet without a brand, without scanned colours or fonts, and when the brand uses the project's colour or font", () => {
    expect(checkBrandIgnoresScan(null, redAndSerif)).toEqual([])
    expect(checkBrandIgnoresScan(brand(), emptyDesignScan())).toEqual([])
    expect(checkBrandIgnoresScan(brand(), scanOf([tok("--grey", { default: "#808080" }, "color")]))).toEqual([])
    // the brand uses the project's red (an accent close to #d7263d) and its serif
    const own = brand({ palette: { ...data.palette, accent: "oklch(0.58 0.2 20)" }, fonts: { display: "Libre Baskerville", body: "Fixture Text" } })
    expect(checkBrandIgnoresScan(own, redAndSerif)).toEqual([])
    // either one is enough to count as built on the project
    expect(checkBrandIgnoresScan(brand({ fonts: { display: "Libre Baskerville", body: "Fixture Text" } }), scanOf([tok("--font", { default: "Libre Baskerville, serif" }, "font")]))).toEqual([])
  })

  it("warns when the brand ignores both, naming what the code has and how to fix it", () => {
    const v = checkBrandIgnoresScan(brand(), redAndSerif)
    expect(v).toHaveLength(1)
    expect(v[0]!.where).toBe("brand")
    expect(v[0]!.message).toMatch(/colours \(#d7263d\)/)
    expect(v[0]!.message).toMatch(/fonts \(libre baskerville\)/)
    expect(v[0]!.fix).toMatch(/design extract/)
  })

  it("warns for the colours alone, or the fonts alone", () => {
    const colours = checkBrandIgnoresScan(brand(), scanOf([tok("--brand", { default: "#d7263d" }, "color")]))
    expect(colours[0]!.message).toMatch(/colours/)
    expect(colours[0]!.message).not.toMatch(/fonts/)
    const fonts = checkBrandIgnoresScan(brand(), scanOf([tok("--font", { default: "Libre Baskerville, serif" }, "font")]))
    expect(fonts[0]!.message).toMatch(/fonts/)
    expect(fonts[0]!.message).not.toMatch(/colours/)
  })

  it("stops warning when the rationale says why: it mentions what the code had, or says the replacement is deliberate", () => {
    const why = (text: string) => brand({ rationale: { ...rationaleFixture(), why: text } })
    expect(checkBrandIgnoresScan(why("FIXTURE ONLY: the old #d7263d red read as an alarm on a tool people use all day, so the brand moves away from it."), redAndSerif)).toEqual([])
    expect(checkBrandIgnoresScan(why("FIXTURE ONLY: Libre Baskerville is too ornate for dense tables, so the brand sets its own faces instead."), redAndSerif)).toEqual([])
    expect(checkBrandIgnoresScan(why("FIXTURE ONLY: this is a deliberate rebrand of the catalogue tool, replacing the red and the serif that were there."), redAndSerif)).toEqual([])
    expect(checkBrandIgnoresScan(why("FIXTURE ONLY: the catalogue tool is read all day by people who compare widgets, so a quiet accent suits it."), redAndSerif)).toHaveLength(1)
  })

  it("does not warn about a brand with nothing to compare (no colours of its own yet)", () => {
    const bare = brandSchema.parse({ key: "brand", essence: "e", tone: "t", prohibitions: [], tokens: [], typeScale: [], radii: [], rules: [] })
    expect(checkBrandIgnoresScan(bare, redAndSerif)).toEqual([])
  })
})

describe("wired into the tool's answers as a warning, with the strictness from design.json", () => {
  it("a write answers with the brand.ignores-scan report once a scan is stored", async () => {
    const root = tempRoot()
    const deps = toolDeps(root, { projectPath: root })
    saveScan("p1", redAndSerif, deps.sqlite, null)
    const r = await runDesignTool({ action: "set_brand", data }, { chatId: CHAT }, "orchestrator", deps) as R
    const rule = r.rules.find((x: R) => x.id === "brand.ignores-scan")
    expect(rule).toMatchObject({ severity: "warn" })
    expect(rule.violations).toHaveLength(1)
    // a warning does not block
    expect(r.rules.filter((x: R) => x.severity === "block" && x.violations.length)).toEqual([])
    // strictness is the manifest's
    const off = await runDesignTool({ action: "set_brand", data: {}, manifest: { checks: { "brand.ignores-scan": "off" } } }, { chatId: CHAT }, "orchestrator", deps) as R
    expect(off.rules.find((x: R) => x.id === "brand.ignores-scan")).toBeUndefined()
    const block = await runDesignTool({ action: "set_brand", data: {}, manifest: { checks: { "brand.ignores-scan": "block" } } }, { chatId: CHAT }, "orchestrator", deps) as R
    expect(block.rules.find((x: R) => x.id === "brand.ignores-scan")).toMatchObject({ severity: "block" })
  })

  it("says nothing before any scan exists (no scan, no comparison)", async () => {
    const root = tempRoot()
    const deps = toolDeps(root, { projectPath: root })
    const r = await runDesignTool({ action: "set_brand", data }, { chatId: CHAT }, "orchestrator", deps) as R
    expect(r.rules.find((x: R) => x.id === "brand.ignores-scan")).toBeUndefined()
  })
})
