/**
 * PPTX export with pptxgenjs: the same primitives as the preview, but as native PowerPoint objects (editable text
 * boxes, tables and charts, speaker notes). Coordinates are px / 96 inches on a 13.333 x 7.5 in slide.
 */
import PptxGenJSModule from "pptxgenjs"
import type { Deck } from "../../../shared/presentations/schema"
import { resolveTheme, type ThemeTokens } from "../../../shared/presentations/schema"
import { layoutDeck, type ChartPrim, type Primitive, type TablePrim, type TextPrim } from "../../../shared/presentations/layouts"
import { sniffImage } from "./image-size"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PptxCtor = new () => any
const PptxGenJS = ((PptxGenJSModule as unknown as { default?: PptxCtor }).default ?? PptxGenJSModule) as unknown as PptxCtor

const inch = (px: number) => px / 96
const pt = (px: number) => Math.round(px * 0.75 * 10) / 10
const hex = (color: string) => color.replace(/^#/, "").toUpperCase()

type Slide = {
  background: unknown
  addText: (text: unknown, options: unknown) => void
  addShape: (type: unknown, options: unknown) => void
  addImage: (options: unknown) => void
  addTable: (rows: unknown, options: unknown) => void
  addChart: (type: unknown, data: unknown, options: unknown) => void
  addNotes: (text: string) => void
}

function addText(slide: Slide, p: TextPrim, font: string): void {
  const runs: Array<{ text: string; options: Record<string, unknown> }> = []
  p.paras.forEach((para, pi) => {
    const last = pi === p.paras.length - 1
    para.runs.forEach((run, ri) => {
      const options: Record<string, unknown> = { bold: p.bold || run.bold === true, color: hex(p.color), fontSize: pt(p.size), fontFace: font }
      if (ri === 0 && para.bullet) options.bullet = { indent: Math.round(pt(p.size) * 0.9) }
      if (ri === para.runs.length - 1 && !last) options.breakLine = true
      runs.push({ text: run.text, options })
    })
  })
  slide.addText(runs, {
    x: inch(p.x), y: inch(p.y), w: inch(p.w), h: inch(p.h), fontFace: font, fontSize: pt(p.size), color: hex(p.color),
    align: p.align, valign: p.valign, margin: 0, wrap: true, fit: "none", autoFit: false,
    lineSpacingMultiple: Math.round((p.lh / 1.2) * 100) / 100, paraSpaceAfter: pt(p.gap),
  })
}

function addTable(slide: Slide, p: TablePrim, font: string): void {
  const margin = [0, 9, 0, 9]
  const none = { type: "none" }
  const head = p.header.map((text) => ({ text, options: { bold: true, color: hex(p.headColor), fill: { color: hex(p.headFill) }, border: [none, none, none, none], valign: "middle", margin } }))
  const rows = p.rows.map((row, ri) => row.map((text) => ({
    text,
    options: { color: hex(p.fg), valign: "middle", margin, ...(ri % 2 ? { fill: { color: hex(p.stripe) } } : {}), border: [none, none, { type: "solid", pt: 0.75, color: hex(p.border) }, none] },
  })))
  slide.addTable([head, ...rows], { x: inch(p.x), y: inch(p.y), w: inch(p.w), colW: p.colW.map(inch), rowH: inch(p.rowH), fontFace: font, fontSize: pt(p.size), autoPage: false })
}

function addChart(pres: { charts: Record<string, unknown> }, slide: Slide, p: ChartPrim, font: string): void {
  const data = p.series.map((s) => ({ name: s.name, labels: p.categories, values: s.values }))
  const base = {
    x: inch(p.x), y: inch(p.y), w: inch(p.w), h: inch(p.h), showLegend: p.series.length > 1 || p.type === "pie",
    legendPos: p.type === "pie" ? "r" : "t", legendFontSize: pt(p.size), legendColor: hex(p.fg), legendFontFace: font,
    dataLabelFontFace: font, dataLabelFontSize: pt(p.size - 3), dataLabelColor: hex(p.fg),
  }
  if (p.type === "pie") {
    slide.addChart(pres.charts.PIE, [data[0]], {
      ...base, chartColors: p.categories.map((_, i) => hex(p.colors[i % p.colors.length]!)), showPercent: true, showValue: false, showLabel: false, dataBorder: { pt: 0, color: "FFFFFF" },
    })
    return
  }
  slide.addChart(p.type === "bar" ? pres.charts.BAR : pres.charts.LINE, data, {
    ...base, ...(p.type === "bar" ? { barDir: "col", barGapWidthPct: 60, barGrouping: "clustered" } : { lineSize: 3, lineDataSymbolSize: 9 }),
    chartColors: p.series.map((_, i) => hex(p.colors[i % p.colors.length]!)), showValue: p.series.length * p.categories.length <= 18,
    catAxisLabelColor: hex(p.fg), valAxisLabelColor: hex(p.muted), catAxisLabelFontSize: pt(p.size - 1), valAxisLabelFontSize: pt(p.size - 2),
    catAxisLabelFontFace: font, valAxisLabelFontFace: font, valGridLine: { color: hex(p.grid), size: 0.75 }, catGridLine: { style: "none" },
    valAxisLineShow: false, catAxisLineShow: true, ...(p.unit ? { showValAxisTitle: true, valAxisTitle: p.unit, valAxisTitleFontSize: pt(p.size - 3), valAxisTitleColor: hex(p.muted) } : {}),
  })
}

function addPrimitive(pres: { charts: Record<string, unknown>; ShapeType: Record<string, unknown> }, slide: Slide, p: Primitive, font: string): void {
  switch (p.t) {
    case "text": return addText(slide, p, font)
    case "table": return addTable(slide, p, font)
    case "chart": return addChart(pres, slide, p, font)
    case "rect": {
      const radius = p.radius === "full" ? 0 : (p.radius ?? 0)
      slide.addShape(p.radius === "full" ? pres.ShapeType.ellipse : radius ? pres.ShapeType.roundRect : pres.ShapeType.rect, {
        x: inch(p.x), y: inch(p.y), w: inch(p.w), h: inch(p.h), ...(p.fill ? { fill: { color: hex(p.fill) } } : { fill: { type: "none" } }),
        line: p.stroke ? { color: hex(p.stroke), width: 0.75 } : { type: "none" }, ...(radius ? { rectRadius: inch(radius) } : {}),
      })
      return
    }
    case "line":
      slide.addShape(pres.ShapeType.line, { x: inch(p.x), y: inch(p.y), w: inch(p.w), h: inch(p.h), line: { color: hex(p.color), width: pt(p.width) } })
      return
    case "image": {
      const match = /^data:(image\/[a-z+]+);base64,(.*)$/s.exec(p.src)
      if (!match) return
      const size = sniffImage(Buffer.from(match[2]!, "base64")) ?? { width: p.w, height: p.h }
      const data = `${match[1]};base64,${match[2]}`
      const rounding = false
      if (p.fit === "contain") {
        const k = Math.min(p.w / size.width, p.h / size.height)
        const w = size.width * k
        const h = size.height * k
        slide.addImage({ data, x: inch(p.x + (p.w - w) / 2), y: inch(p.y + (p.h - h) / 2), w: inch(w), h: inch(h), altText: p.alt, rounding })
      } else {
        // cover: the picture's own proportions as w/h, the box as the area to cover (pptxgenjs crops the overflow)
        slide.addImage({ data, x: inch(p.x), y: inch(p.y), w: inch(size.width), h: inch(size.height), sizing: { type: "cover", w: inch(p.w), h: inch(p.h) }, altText: p.alt, rounding })
      }
    }
  }
}

/** The deck as a PPTX file. Throws when text does not fit (layoutDeck issues): the tool checks that earlier. */
export async function exportPptx(deck: Pick<Deck, "title" | "lang" | "theme" | "slides">, tokens?: ThemeTokens): Promise<Buffer> {
  const resolved = tokens ?? resolveTheme(deck.theme)
  const layout = layoutDeck(deck, resolved)
  if (layout.issues.length) throw new Error(`the deck does not fit:\n${layout.issues.join("\n")}`)
  const font = deck.theme.pptxFont ?? "Arial"
  const pres = new PptxGenJS()
  pres.defineLayout({ name: "GORA", width: 1280 / 96, height: 720 / 96 })
  pres.layout = "GORA"
  pres.title = deck.title
  pres.author = "Gora"
  pres.lang = deck.lang
  pres.theme = { headFontFace: font, bodyFontFace: font }
  deck.slides.forEach((source, index) => {
    const slide = pres.addSlide() as unknown as Slide
    const laid = layout.slides[index]!
    slide.background = { color: hex(laid.bg) }
    for (const prim of laid.prims) addPrimitive(pres as never, slide, prim, font)
    if (typeof source.notes === "string" && source.notes) slide.addNotes(source.notes)
  })
  const out = await pres.write({ outputType: "nodebuffer" })
  return Buffer.isBuffer(out) ? out : Buffer.from(out as ArrayBuffer)
}
