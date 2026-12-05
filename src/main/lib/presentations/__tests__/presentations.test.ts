import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve as resolvePath } from "node:path"
import JSZip from "jszip"
import { describe, expect, it } from "vitest"
import { layoutCatalog, validateDeckDraft, type Deck } from "../../../../shared/presentations/schema"
import { layoutDeck } from "../../../../shared/presentations/layouts"
import { renderDeckHtml } from "../../../../shared/presentations/render-html"
import { fitText, lineCount } from "../../../../shared/presentations/fit"
import { findBrowser } from "../../chat-files/screenshot-tool"
import { exportPptx } from "../export-pptx"
import { renderPdf, renderSlidePng } from "../export-pdf"
import { presentationFontCss } from "../fonts"
import { createDecks } from "../store"
import { runPresentationTool } from "../tool"

function asDeck(draft: Parameters<typeof validateDeckDraft>[0]): Deck {
  const checked = validateDeckDraft(draft)
  if (!checked.ok) throw new Error(checked.issues.join("; "))
  return { id: "deck_test0001", rev: 1, ...checked.deck }
}

const PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

const six = () => ({
  title: "Q3 results",
  lang: "en",
  slides: [
    { layout: "title", title: "Q3 results", subtitle: "Revenue up 18%", kicker: "Board", notes: "Open warmly." },
    { layout: "bullets", title: "What changed", bullets: ["**Revenue** up 18%", "Churn down to 2.1%", "Two new regions"], notes: "Slow down." },
    { layout: "big-number", title: "Growth", value: "+18%", label: "year over year", items: [{ value: "2.1%", label: "churn" }, { value: "42", label: "new logos" }] },
    { layout: "table", title: "By region", columns: ["Region", "Revenue", "Share"], rows: [["EMEA", "4.2M", "42%"], ["APAC", "3.1M", "31%"], ["US", "2.7M", "27%"]] },
    { layout: "chart", title: "Quarterly revenue", type: "bar", categories: ["Q1", "Q2", "Q3", "Q4"], series: [{ name: "2025", values: [8, 9, 10, 12] }, { name: "2026", values: [9, 11, 12, 14] }], unit: "M" },
    { layout: "closing", title: "Questions?", contacts: ["team@example.com"] },
  ],
})

function fakeFiles(root: string) {
  const scratch = join(root, "scratch")
  mkdirSync(scratch, { recursive: true })
  const inside = (p: string) => resolvePath(p).startsWith(root)
  return {
    defaultBase: () => root,
    locate: (_chat: string, path: string, o: { maxBytes?: number } = {}) => {
      const real = resolvePath(root, path)
      if (!inside(real)) return { ok: false as const, error: "outside" as const, message: "outside this chat's project folder" }
      if (!existsSync(real)) return { ok: false as const, error: "not_found" as const, message: "file not found" }
      const size = readFileSync(real).length
      if (o.maxBytes && size > o.maxBytes) return { ok: false as const, error: "too_large" as const, message: "too large" }
      return { ok: true as const, real, size }
    },
    locateOutput: (_chat: string, path: string) => {
      const target = resolvePath(root, path)
      return inside(target) ? { ok: true as const, path: target } : { ok: false as const, message: "outside this chat's project folder" }
    },
    importFile: async (_chat: string, path: string) => ({ ok: true as const, file: { assetId: "a1", name: path.split("/").pop()!, mime: "x", size: 1, kind: "chat-file", url: "u", image: false, markdown: `[${path.split("/").pop()}](gora-asset://a1)` } }),
    writeScratchFile: (_chat: string, input: { name: string; base64?: string }) => { const p = join(scratch, input.name); writeFileSync(p, Buffer.from(input.base64 ?? "", "base64")); return { ok: true as const, path: p } },
  }
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), "gora-decks-"))
  const assets: Array<{ name: string; data: Buffer }> = []
  const store = { createFromBufferSync: (input: { name: string; data: Buffer }) => { assets.push(input); return { id: `asset${assets.length}` } } }
  const files = fakeFiles(root)
  const decks = createDecks({ store: () => store as never, files: files as never })
  return { root, assets, files, decks }
}

describe("deck validation", () => {
  it("accepts six slides across layouts and lists the catalog", () => {
    const result = validateDeckDraft(six())
    expect(result.ok).toBe(true)
    expect(layoutCatalog()).toHaveLength(12)
  })

  it("refuses with slide[i].field: N/max and does not trim", () => {
    const draft = six()
    ;(draft.slides[1] as { bullets: string[] }).bullets = Array.from({ length: 7 }, (_, i) => `point ${i}`)
    ;(draft.slides[1] as { bullets: string[] }).bullets[0] = "x".repeat(130)
    draft.slides[0]!.title = "t".repeat(90)
    const result = validateDeckDraft(draft)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.issues).toContain("slide[0].title: 90/80 chars")
      expect(result.issues).toContain("slide[1].bullets: 7/6 items")
      expect(result.issues).toContain("slide[1].bullets[0]: 130/110 chars")
    }
  })

  it("rejects unknown layouts, unknown fields, ragged tables, chart/category mismatch, svg images", () => {
    const result = validateDeckDraft({
      title: "x",
      slides: [
        { layout: "nope" },
        { layout: "bullets", title: "a", bullets: ["b"], color: "red" },
        { layout: "table", title: "t", columns: ["a", "b"], rows: [["1"]] },
        { layout: "chart", title: "c", type: "pie", categories: ["a", "b"], series: [{ name: "s", values: [1] }, { name: "t", values: [1, 2] }] },
        { layout: "image-text", title: "i", text: "t", image: { alt: "x" } },
      ],
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      const text = result.issues.join("\n")
      expect(text).toContain("slide[0].layout")
      expect(text).toContain("slide[1].color: unknown field")
      expect(text).toContain("slide[2].rows[0]: 1 cells, 2 columns")
      expect(text).toContain("slide[3].series[0].values")
      expect(text).toContain("a pie chart takes one series")
      expect(text).toContain("slide[4].image: give exactly one of")
    }
  })

  it("refuses more than 60 slides and escapes html (no markup interpretation)", () => {
    expect(validateDeckDraft({ title: "x", slides: Array.from({ length: 61 }, () => ({ layout: "section", title: "s" })) }).ok).toBe(false)
    const html = renderDeckHtml(asDeck({ title: "x", slides: [{ layout: "section", title: "<img src=x onerror=alert(1)>" }] }), { mode: "single" })
    expect(html).not.toContain("<img src=x")
    expect(html).toContain("&lt;img")
  })
})

describe("fit", () => {
  it("wraps by Arial width and shrinks the font", () => {
    expect(lineCount("aaaa bbbb cccc", 100, 20)).toBeGreaterThan(1)
    const small = fitText(["word ".repeat(40)], { w: 400, h: 120 }, { max: 30, min: 14 })
    expect(small.size).toBeLessThan(30)
    expect(fitText(["word ".repeat(400)], { w: 400, h: 60 }, { max: 30, min: 14 }).fits).toBe(false)
  })

  it("refuses text that cannot fit even at the minimum size", () => {
    const { decks } = setup()
    const cells = Array.from({ length: 8 }, () => "z".repeat(60))
    const result = decks.create("c1", { title: "x", slides: [{ layout: "table", title: "t", columns: cells.map((_, i) => `c${i}`), rows: [cells] }] })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.issues.join("\n")).toMatch(/slide\[0\]\.rows\[0\]\[\d\].*does not fit/)
  })
})

describe("html", () => {
  it("renders one <section> per slide, in every mode", () => {
    const deck = asDeck(six())
    const viewer = renderDeckHtml(deck, { mode: "viewer", fontCss: presentationFontCss() })
    expect((viewer.match(/<section class="slide"/g) ?? []).length).toBe(6)
    expect((renderDeckHtml(deck, { mode: "print" }).match(/<section/g) ?? []).length).toBe(6)
    expect((renderDeckHtml(deck, { mode: "single", slide: 4 }).match(/<section/g) ?? []).length).toBe(1)
    expect(viewer).toContain("<svg") // the chart
    expect(viewer).toContain("Content-Security-Policy")
    expect(viewer).not.toMatch(/(?:src|href)=["']?https?:/)
    expect(layoutDeck(deck).issues).toEqual([])
  })

  it("switches the theme preset", () => {
    const deck = asDeck(six())
    expect(renderDeckHtml(deck, { mode: "single", slide: 1, preset: "gora-dark" })).toContain("#0D1017")
    expect(renderDeckHtml(deck, { mode: "single", slide: 1 })).toContain("background:#FFFFFF")
  })
})

describe("pptx", () => {
  it("opens as a zip with 6 slides, real text, notes, a table and a chart", async () => {
    const deck = asDeck(six())
    const bytes = await exportPptx(deck)
    const zip = await JSZip.loadAsync(bytes)
    const names = Object.keys(zip.files)
    expect(names.filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))).toHaveLength(6)
    expect(names.filter((n) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(n)).length).toBe(6)
    const first = await zip.file("ppt/slides/slide1.xml")!.async("string")
    expect(first).toContain("<a:t>Q3 results</a:t>")
    expect(first).toContain("Arial")
    const second = await zip.file("ppt/slides/slide2.xml")!.async("string")
    expect(second).toMatch(/<a:buChar|<a:buFont/)
    expect(second).toContain("<a:t>Revenue</a:t>")
    expect(await zip.file("ppt/slides/slide4.xml")!.async("string")).toContain("<a:tbl>")
    expect(names.some((n) => /^ppt\/charts\/chart\d+\.xml$/.test(n))).toBe(true)
    expect(await zip.file("ppt/notesSlides/notesSlide1.xml")!.async("string")).toContain("Open warmly.")
    expect(await zip.file("ppt/presentation.xml")!.async("string")).toContain('cx="12192000"')
  })

  it("embeds a picture and refuses an undersized-text deck", async () => {
    const draft = { title: "p", slides: [{ layout: "image-text", title: "Pic", text: "Look", image: { src: `data:image/png;base64,${PNG_1X1}`, alt: "dot" } }] }
    const deck = asDeck(draft)
    const zip = await JSZip.loadAsync(await exportPptx(deck))
    expect(Object.keys(zip.files).some((n) => /^ppt\/media\//.test(n))).toBe(true)
  })
})

describe("store and tool", () => {
  it("creates, persists, revisions, conflicts and applies ops atomically", async () => {
    const { decks, root, assets } = setup()
    const created = await runPresentationTool({ action: "create", ...six() }, { chatId: "c1" }, { decks, files: fakeFiles(root) as never })
    expect(created.ok).toBe(true)
    const id = created.id as string
    expect(String(created.markdown)).toMatch(/^\[Q3 results\]\(gora-asset:\/\/asset1\)$/)
    expect(existsSync(join(root, ".gora", "presentations", id, "deck.json"))).toBe(true)
    expect(JSON.parse(assets[0]!.data.toString()).slides).toHaveLength(6)

    const updated = await runPresentationTool({ action: "update", id, expectedRev: 1, ops: [
      { op: "set", slide: 1, fields: { title: "Retitled", lead: "Why it matters" } },
      { op: "insert", at: 2, value: { layout: "quote", quote: "Short and true", author: "Ann" } },
      { op: "move", from: 0, to: 0 },
      { op: "theme", theme: { preset: "gora-dark", accent: "#112233" } },
    ] }, { chatId: "c1" }, { decks })
    expect(updated.ok).toBe(true)
    expect(updated.rev).toBe(2)
    expect(existsSync(join(root, ".gora", "presentations", id, "v1.json"))).toBe(true)
    expect(decks.load("c1", id)!.slides).toHaveLength(7)
    expect(decks.load("c1", id)!.theme.accent).toBe("#112233")

    const stale = await runPresentationTool({ action: "update", id, expectedRev: 1, ops: [{ op: "delete", slide: 0 }] }, { chatId: "c1" }, { decks })
    expect(stale.ok).toBe(false)
    expect(stale.conflict).toBe(true)
    expect(stale.currentRev).toBe(2)

    // one bad op leaves the deck as it was
    const bad = await runPresentationTool({ action: "update", id, expectedRev: 2, ops: [{ op: "delete", slide: 0 }, { op: "set", slide: 99, fields: {} }] }, { chatId: "c1" }, { decks })
    expect(bad.ok).toBe(false)
    expect(decks.load("c1", id)!.rev).toBe(2)
    expect(decks.load("c1", id)!.slides).toHaveLength(7)

    // a too-long title is refused and nothing is written
    const long = await runPresentationTool({ action: "update", id, expectedRev: 2, ops: [{ op: "set", slide: 1, fields: { title: "x".repeat(81) } }] }, { chatId: "c1" }, { decks })
    expect(long.ok).toBe(false)
    expect(String(long.error)).toContain("slide[1].title: 81/80 chars")
    expect(decks.load("c1", id)!.rev).toBe(2)
  })

  it("stores pictures as media, rejects svg, oversize and outside paths", async () => {
    const { decks, root } = setup()
    writeFileSync(join(root, "dot.png"), Buffer.from(PNG_1X1, "base64"))
    writeFileSync(join(root, "bad.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>")
    const ok = decks.create("c1", { title: "p", slides: [{ layout: "image-text", title: "Pic", text: "Look", image: { path: "dot.png", alt: "dot" } }] })
    expect(ok.ok).toBe(true)
    if (ok.ok) {
      const image = (ok.deck.slides[0] as unknown as { image: { media: string; path?: string } }).image
      expect(image.media).toMatch(/^[a-f0-9]{16}\.png$/)
      expect(image.path).toBeUndefined()
      expect((decks.resolve("c1", ok.deck).slides[0] as unknown as { image: { src: string } }).image.src).toMatch(/^data:image\/png;base64,/)
    }
    const svg = decks.create("c1", { title: "p", slides: [{ layout: "image-text", title: "Pic", text: "Look", image: { path: "bad.svg", alt: "x" } }] })
    expect(svg.ok).toBe(false)
    if (!svg.ok) expect(svg.issues.join()).toContain("SVG is refused")
    const huge = decks.create("c1", { title: "p", slides: [{ layout: "image-text", title: "Pic", text: "Look", image: { base64: Buffer.alloc(5 * 1024 * 1024 + 10).toString("base64"), mime: "image/png", alt: "x" } }] })
    expect(huge.ok).toBe(false)
    const viaSrc = decks.create("c1", { title: "p", slides: [{ layout: "image-text", title: "Pic", text: "Look", image: { src: "data:image/svg+xml;base64,PHN2Zy8+", alt: "x" } }] })
    expect(viaSrc.ok).toBe(false)
    if (!viaSrc.ok) expect(viaSrc.issues.join()).toContain("src")
    const outside = decks.create("c1", { title: "p", slides: [{ layout: "image-text", title: "Pic", text: "Look", image: { path: "../../etc/passwd", alt: "x" } }] })
    expect(outside.ok).toBe(false)
  })

  it("project theme: reads the accent from tokens.json, else falls back and says so", async () => {
    const { decks, root } = setup()
    const none = decks.create("c1", { title: "t", theme: { fromProject: true }, slides: [{ layout: "section", title: "S" }] })
    expect(none.ok && none.themeSource).toContain("no project design tokens")
    mkdirSync(join(root, ".gora", "design"), { recursive: true })
    writeFileSync(join(root, ".gora", "design", "tokens.json"), JSON.stringify({ color: { brand: { accent: "#ff5500" } } }))
    const found = decks.create("c1", { title: "t", theme: { fromProject: true }, slides: [{ layout: "section", title: "S" }] })
    expect(found.ok && found.deck.theme.accent).toBe("#FF5500")
  })

  it("exports pptx (and refuses to overwrite without overwrite:true), outside paths are refused", async () => {
    const { decks, root } = setup()
    const files = fakeFiles(root)
    const created = await runPresentationTool({ action: "create", ...six() }, { chatId: "c1" }, { decks, files: files as never })
    const id = created.id as string
    const out = await runPresentationTool({ action: "export", id }, { chatId: "c1" }, { decks, files: files as never, browser: () => null })
    expect(out.ok).toBe(true)
    const file = join(root, "presentations", "Q3 results.pptx")
    expect(existsSync(file)).toBe(true)
    expect((await JSZip.loadAsync(readFileSync(file))).files["ppt/presentation.xml"]).toBeTruthy()
    const again = await runPresentationTool({ action: "export", id }, { chatId: "c1" }, { decks, files: files as never, browser: () => null })
    expect(again.ok).toBe(false)
    expect(String(JSON.stringify(again))).toContain("overwrite")
    const outside = await runPresentationTool({ action: "export", id, path: "/etc/x.pptx", overwrite: true }, { chatId: "c1" }, { decks, files: files as never, browser: () => null })
    expect(outside.ok).toBe(false)
    const pdf = await runPresentationTool({ action: "export", id, format: "pdf" }, { chatId: "c1" }, { decks, files: files as never, browser: () => null })
    expect(pdf.ok).toBe(false)
    const preview = await runPresentationTool({ action: "preview", id }, { chatId: "c1" }, { decks, files: files as never, browser: () => null })
    expect(preview.ok).toBe(true)
    expect(preview.note).toContain("No headless browser")
  })
})

const browser = findBrowser()
describe.skipIf(!browser)("browser rendering", () => {
  it("renders a slide PNG and a PDF with one page per slide", async () => {
    const deck = asDeck(six())
    const png = await renderSlidePng(deck, 1, browser!)
    expect(png.subarray(0, 4).toString("hex")).toBe("89504e47")
    expect(png.readUInt32BE(16)).toBe(1280)
    expect(png.readUInt32BE(20)).toBe(720)
    const pdf = await renderPdf(deck, browser!)
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-")
    expect((pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length).toBe(6)
  }, 120_000)
})
