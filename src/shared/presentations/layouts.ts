/**
 * Layouts: pure functions `(slide, theme, context) -> primitives` on a 1280x720 canvas. The HTML preview, the PDF and
 * the PPTX are all drawn from the same primitive list, so the preview matches the export.
 */
import type { Deck, DeckImage, Run, Slide, ThemeTokens } from "./schema"
import { parseRuns, resolveTheme } from "./schema"
import { fitText } from "./fit"

export const CANVAS_W = 1280
export const CANVAS_H = 720

export interface TextPara { runs: Run[]; bullet?: boolean }
export interface TextPrim {
  t: "text"; x: number; y: number; w: number; h: number
  paras: TextPara[]; size: number; color: string; bold: boolean
  align: "left" | "center" | "right"; valign: "top" | "middle" | "bottom"
  lh: number; gap: number
}
export interface RectPrim { t: "rect"; x: number; y: number; w: number; h: number; fill?: string; stroke?: string; radius?: number | "full" }
export interface LinePrim { t: "line"; x: number; y: number; w: number; h: number; color: string; width: number }
export interface ImagePrim { t: "image"; x: number; y: number; w: number; h: number; src: string; alt: string; fit: "cover" | "contain" }
export interface TablePrim {
  t: "table"; x: number; y: number; w: number; h: number
  colW: number[]; header: string[]; rows: string[][]; size: number; rowH: number
  headFill: string; headColor: string; fg: string; stripe: string; border: string
}
export interface ChartPrim {
  t: "chart"; x: number; y: number; w: number; h: number
  type: "bar" | "line" | "pie"; categories: string[]; series: Array<{ name: string; values: number[] }>
  colors: string[]; fg: string; muted: string; grid: string; size: number; unit: string
}
export type Primitive = TextPrim | RectPrim | LinePrim | ImagePrim | TablePrim | ChartPrim

export interface SlideLayout { bg: string; prims: Primitive[]; issues: string[]; hero: boolean }
export interface LayoutContext { index: number; total: number }

type Fields = Record<string, any>

interface TextOpts {
  x: number; y: number; w: number; h: number
  max: number; min: number
  color: string
  bold?: boolean
  align?: TextPrim["align"]; valign?: TextPrim["valign"]
  bullet?: boolean
  lh?: number; gap?: number
}

class Builder {
  prims: Primitive[] = []
  issues: string[] = []
  constructor(readonly index: number, readonly th: ThemeTokens) {}

  rect(p: Omit<RectPrim, "t">) { this.prims.push({ t: "rect", ...p }) }

  text(field: string, items: string | string[], o: TextOpts): TextPrim | null {
    const list = (Array.isArray(items) ? items : [items]).filter((item) => item !== "")
    if (list.length === 0) return null
    const lh = o.lh ?? (o.max >= 36 ? 1.15 : 1.28)
    const gap = o.gap ?? (o.bullet ? 0.4 : 0.3)
    const indent = o.bullet ? 0.9 : 0
    const fit = fitText(list, { w: o.w, h: o.h }, { max: o.max, min: o.min, lh, gap, bold: o.bold, indent })
    if (!fit.fits) this.issues.push(`slide[${this.index}].${field}: text does not fit at ${o.min}px (needs ${Math.ceil(fit.need)}px of ${Math.floor(o.h)}px height): shorten it`)
    const prim: TextPrim = {
      t: "text", x: o.x, y: o.y, w: o.w, h: o.h,
      paras: list.map((item) => ({ runs: parseRuns(item), ...(o.bullet ? { bullet: true } : {}) })),
      size: fit.size, color: o.color, bold: o.bold ?? false, align: o.align ?? "left", valign: o.valign ?? "top", lh, gap: gap * fit.size,
    }
    this.prims.push(prim)
    return prim
  }

  title(value: string, color = this.th.fg): TextPrim | null {
    return this.text("title", value, { x: 80, y: 48, w: 1120, h: 88, max: 40, min: 26, color, bold: true, valign: "middle" })
  }

  image(img: DeckImage | undefined, box: { x: number; y: number; w: number; h: number }) {
    if (!img) return
    if (!img.src) { this.issues.push(`slide[${this.index}].image: the picture is not loaded (path/base64 must be stored first)`); return }
    this.prims.push({ t: "image", ...box, src: img.src, alt: img.alt, fit: img.fit ?? "cover" })
  }
}

const f = (v: unknown): Fields => (v && typeof v === "object" ? (v as Fields) : {})

/** Natural height of a text block at its biggest fitting size (+ a little slack so the box never clips). */
function blockHeight(items: string[], w: number, o: { max: number; min: number; bold?: boolean; lh: number; gap?: number; limit: number }): number {
  const fit = fitText(items, { w, h: o.limit }, { max: o.max, min: o.min, bold: o.bold, lh: o.lh, gap: o.gap })
  return Math.min(o.limit, Math.ceil(fit.need) + 8)
}

/** Title and closing slides: the whole text block is centred vertically. */
function heroLayout(b: Builder, slide: Fields, kind: "title" | "closing"): void {
  const th = b.th
  const titleLh = 1.15
  const contacts = (kind === "closing" ? (slide.contacts as string[] | undefined) : undefined) ?? []
  const kicker = kind === "title" && slide.kicker ? 44 : 0
  const titleH = blockHeight([slide.title], 1040, { max: kind === "title" ? 64 : 60, min: kind === "title" ? 36 : 34, bold: true, lh: titleLh, limit: 260 })
  const subH = slide.subtitle ? blockHeight([slide.subtitle], 1000, { max: 28, min: 18, lh: 1.28, limit: 130 }) : 0
  const contactsH = contacts.length ? blockHeight(contacts, 1000, { max: 22, min: 16, lh: 1.28, gap: 0.35, limit: 150 }) : 0
  const total = kicker + titleH + (subH ? 28 + subH : 0) + (contactsH ? 44 + contactsH : 0)
  let y = Math.max(70, Math.round((CANVAS_H - total) / 2))
  if (kicker) { b.text("kicker", slide.kicker, { x: 80, y, w: 1000, h: 30, max: 20, min: 14, color: th.heroMuted, bold: true }); y += kicker }
  b.text("title", slide.title, { x: 80, y, w: 1040, h: titleH, max: kind === "title" ? 64 : 60, min: kind === "title" ? 36 : 34, color: th.onHero, bold: true, lh: titleLh })
  y += titleH
  if (subH) { y += 28; b.text("subtitle", slide.subtitle, { x: 80, y, w: 1000, h: subH, max: 28, min: 18, color: th.heroMuted }); y += subH }
  if (contactsH) { y += 44; b.text("contacts", contacts, { x: 80, y, w: 1000, h: contactsH, max: 22, min: 16, color: th.onHero, gap: 0.35 }) }
}

function columnCards(b: Builder, n: number, y: number, h: number): Array<{ x: number; w: number }> {
  const gap = 24
  const w = (1120 - gap * (n - 1)) / n
  const cards = Array.from({ length: n }, (_, i) => ({ x: 80 + i * (w + gap), w }))
  for (const c of cards) b.rect({ x: c.x, y, w: c.w, h, fill: b.th.surface, radius: b.th.radius })
  return cards
}

export function layoutSlide(slide: Slide, th: ThemeTokens, ctx: LayoutContext): SlideLayout {
  const b = new Builder(ctx.index, th)
  const s = slide as Fields
  let hero = false
  let footer = true
  switch (slide.layout) {
    case "title": hero = true; footer = false; heroLayout(b, s, "title"); break
    case "closing": hero = true; footer = false; heroLayout(b, s, "closing"); break
    case "section": {
      footer = false
      if (s.number) b.text("number", s.number, { x: 80, y: 150, w: 400, h: 150, max: 128, min: 80, color: th.accentText, bold: true, valign: "bottom" })
      b.text("title", s.title, { x: 80, y: 320, w: 1040, h: 160, max: 56, min: 34, color: th.fg, bold: true })
      if (s.subtitle) b.text("subtitle", s.subtitle, { x: 80, y: 496, w: 1000, h: 90, max: 26, min: 16, color: th.muted })
      break
    }
    case "bullets": {
      b.title(s.title)
      let top = 164
      if (s.lead) { b.text("lead", s.lead, { x: 80, y: 156, w: 1120, h: 60, max: 26, min: 16, color: th.muted }); top = 232 }
      b.text("bullets", s.bullets, { x: 80, y: top, w: 1120, h: 640 - top, max: 30, min: 18, color: th.fg, bullet: true, gap: 0.5 })
      break
    }
    case "two-column": {
      b.title(s.title)
      const cols = [f(s.left), f(s.right)]
      const colW = (1120 - 24) / 2 - 56
      const topOf = (col: Fields) => (col.heading ? 76 : 24)
      const need = Math.max(...cols.map((col) => topOf(col) + blockHeight(col.bullets, colW, { max: 24, min: 15, lh: 1.28, gap: 0.5, limit: 380 })))
      const cardH = Math.max(220, Math.min(484, need + 28))
      const cards = columnCards(b, 2, 156, cardH)
      cols.forEach((col, i) => {
        const c = cards[i]!
        let top = 180
        if (col.heading) { b.text(`${i ? "right" : "left"}.heading`, col.heading, { x: c.x + 28, y: top, w: c.w - 56, h: 40, max: 26, min: 18, color: th.accentText, bold: true }); top = 232 }
        b.text(`${i ? "right" : "left"}.bullets`, col.bullets, { x: c.x + 28, y: top, w: c.w - 56, h: 156 + cardH - 24 - top, max: 24, min: 15, color: th.fg, bullet: true, gap: 0.5 })
      })
      break
    }
    case "image-text": {
      b.title(s.title)
      const left = s.side === "left"
      b.image(s.image, { x: left ? 80 : 680, y: 160, w: 520, h: 470 })
      const textX = left ? 640 : 80
      if (s.bullets) b.text("bullets", s.bullets, { x: textX, y: 160, w: 560, h: 470, max: 26, min: 16, color: th.fg, bullet: true, gap: 0.5 })
      else if (s.text) b.text("text", s.text, { x: textX, y: 160, w: 560, h: 470, max: 26, min: 16, color: th.fg })
      break
    }
    case "quote": {
      footer = false
      b.rect({ x: 80, y: 190, w: 8, h: 300, fill: th.accentText })
      b.text("quote", s.quote, { x: 124, y: 176, w: 1060, h: 330, max: 46, min: 24, color: th.fg, valign: "middle", lh: 1.25 })
      if (s.author) b.text("author", s.author, { x: 124, y: 530, w: 1060, h: 36, max: 26, min: 16, color: th.fg, bold: true })
      if (s.role) b.text("role", s.role, { x: 124, y: 570, w: 1060, h: 32, max: 22, min: 14, color: th.muted })
      break
    }
    case "big-number": {
      if (s.title) b.title(s.title)
      const items = (s.items as Array<{ value: string; label: string }> | undefined) ?? []
      const top = s.title ? 150 : 90
      const valueH = items.length ? 180 : 230
      b.text("value", s.value, { x: 80, y: top, w: 1120, h: valueH, max: 168, min: 72, color: th.accentText, bold: true, align: "center", valign: "middle", lh: 1.0 })
      b.text("label", s.label, { x: 160, y: top + valueH + 10, w: 960, h: 84, max: 32, min: 18, color: th.fg, align: "center" })
      if (items.length) {
        const cards = columnCards(b, items.length, 470, 160)
        items.forEach((item, i) => {
          const c = cards[i]!
          b.text(`items[${i}].value`, item.value, { x: c.x + 20, y: 486, w: c.w - 40, h: 62, max: 48, min: 26, color: th.accentText, bold: true, align: "center", valign: "middle", lh: 1 })
          b.text(`items[${i}].label`, item.label, { x: c.x + 20, y: 556, w: c.w - 40, h: 62, max: 20, min: 14, color: th.muted, align: "center" })
        })
      }
      break
    }
    case "table": {
      b.title(s.title)
      const columns = s.columns as string[]
      const rows = s.rows as string[][]
      const size = rows.length <= 6 ? 22 : rows.length <= 9 ? 19 : 16
      const rowH = Math.max(34, Math.min(64, Math.floor(470 / (rows.length + 1))))
      const weights = columns.map((c, i) => Math.max(4, c.length, ...rows.map((r) => (r[i] ?? "").length)))
      const sum = weights.reduce((a, c) => a + c, 0)
      const colW = weights.map((wt) => Math.round((1120 * wt) / sum))
      colW[colW.length - 1] = 1120 - colW.slice(0, -1).reduce((a, c) => a + c, 0)
      const maxLines = Math.max(1, Math.floor((rowH - 10) / (size * 1.2)))
      const over = (text: string, w: number, bold: boolean) => fitText([text], { w: w - 24, h: maxLines * size * 1.2 }, { max: size, min: size, lh: 1.2, bold }).fits === false
      columns.forEach((c, i) => { if (over(c, colW[i]!, true)) b.issues.push(`slide[${ctx.index}].columns[${i}]: does not fit its cell: shorten it`) })
      rows.forEach((r, ri) => r.forEach((cell, ci) => { if (over(cell, colW[ci]!, false)) b.issues.push(`slide[${ctx.index}].rows[${ri}][${ci}]: does not fit its cell (${maxLines} line(s) at ${size}px): shorten it or use fewer rows`) }))
      b.prims.push({ t: "table", x: 80, y: 160, w: 1120, h: rowH * (rows.length + 1), colW, header: columns, rows, size, rowH, headFill: th.accent, headColor: th.onHero, fg: th.fg, stripe: th.surface, border: th.border })
      break
    }
    case "chart": {
      b.title(s.title)
      const h = s.note ? 410 : 480
      b.prims.push({
        t: "chart", x: 80, y: 156, w: 1120, h, type: s.type, categories: s.categories, series: s.series,
        colors: th.chart, fg: th.fg, muted: th.muted, grid: th.border, size: 18, unit: s.unit ?? "",
      })
      if (s.note) b.text("note", s.note, { x: 80, y: 580, w: 1120, h: 60, max: 20, min: 14, color: th.muted })
      break
    }
    case "timeline": {
      b.title(s.title)
      const steps = s.steps as Array<{ label: string; text?: string }>
      const colW = 1120 / steps.length
      b.prims.push({ t: "line", x: 80 + colW / 2, y: 262, w: colW * (steps.length - 1), h: 0, color: th.border, width: 3 })
      steps.forEach((step, i) => {
        const x = 80 + i * colW
        b.rect({ x: x + colW / 2 - 14, y: 248, w: 28, h: 28, fill: th.accentText, radius: "full" })
        b.text(`steps[${i}].label`, step.label, { x: x + 10, y: 304, w: colW - 20, h: 84, max: 26, min: 15, color: th.fg, bold: true, align: "center" })
        if (step.text) b.text(`steps[${i}].text`, step.text, { x: x + 10, y: 398, w: colW - 20, h: 230, max: 21, min: 14, color: th.muted, align: "center" })
      })
      break
    }
    case "comparison": {
      b.title(s.title)
      const columns = s.columns as Array<{ heading: string; points: string[] }>
      const w = (1120 - 24 * (columns.length - 1)) / columns.length - 48
      const need = Math.max(...columns.map((col) => blockHeight(col.points, w, { max: 22, min: 14, lh: 1.28, gap: 0.5, limit: 364 })))
      const cardH = Math.max(240, Math.min(484, 100 + need + 32))
      const cards = columnCards(b, columns.length, 156, cardH)
      columns.forEach((col, i) => {
        const c = cards[i]!
        b.text(`columns[${i}].heading`, col.heading, { x: c.x + 24, y: 178, w: c.w - 48, h: 64, max: 28, min: 18, color: th.accentText, bold: true })
        b.text(`columns[${i}].points`, col.points, { x: c.x + 24, y: 256, w: c.w - 48, h: 156 + cardH - 24 - 256, max: 22, min: 14, color: th.fg, bullet: true, gap: 0.5 })
      })
      break
    }
  }
  if (footer && ctx.total > 1) {
    b.prims.push({ t: "text", x: 1060, y: 676, w: 140, h: 24, paras: [{ runs: [{ text: `${ctx.index + 1} / ${ctx.total}` }] }], size: 14, color: th.muted, bold: false, align: "right", valign: "middle", lh: 1.2, gap: 0 })
  }
  return { bg: hero ? th.heroBg : th.bg, prims: b.prims, issues: b.issues, hero }
}

export interface DeckLayout { slides: SlideLayout[]; issues: string[]; tokens: ThemeTokens }

/** All slides laid out; `issues` lists text that does not fit (empty: the deck can be exported). */
export function layoutDeck(deck: Pick<Deck, "slides" | "theme">, tokens: ThemeTokens = resolveTheme(deck.theme)): DeckLayout {
  const slides = deck.slides.map((slide, index) => layoutSlide(slide, tokens, { index, total: deck.slides.length }))
  return { slides, issues: slides.flatMap((s) => s.issues), tokens }
}
