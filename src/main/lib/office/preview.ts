/**
 * In-app preview of docx/xlsx/pptx. With LibreOffice (`soffice`) the file goes through PDF; without it a JS
 * renderer draws HTML: mammoth for Word, a table renderer for Excel, a simplified slide renderer for PowerPoint.
 * Every HTML result is a full page with a CSP that allows nothing but inline styles and data: images.
 */
import { execFile } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import mammoth from "mammoth"
import type ExcelJS from "exceljs"
import { OFFICE_LIMITS, officeKindOf, type OfficeKind } from "./limits"
import { numberToCol } from "./cells"
import { plainValue, loadWorkbook } from "./read-xlsx"
import { openSafeZip } from "./safe-zip"
import { readPptxModel, type PShape } from "./pptx-model"
import { escapeXml } from "./xml"

export const PREVIEW_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'"

export interface SheetPreview { name: string; html: string; rows: number; cols: number; truncated: boolean }
export interface OfficePreview {
  kind: "html" | "sheets" | "slides" | "pdf"
  officeKind: OfficeKind
  html?: string
  sheets?: SheetPreview[]
  pdfBase64?: string
  warnings: string[]
  truncated: boolean
  /** The JS renderer approximates the file (always true for slides). */
  simplified: boolean
}

const BASE_CSS = `*{box-sizing:border-box}body{margin:0;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;color:#1c1c1e;background:#fff}`
export function pageHtml(body: string, css = ""): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${BASE_CSS}${css}</style></head><body>${body}</body></html>`
}

// ---------- soffice (optional) ----------
let sofficeCache: string | null | undefined
export function detectSoffice(): string | null {
  if (sofficeCache !== undefined) return sofficeCache
  const candidates = [process.env.GORA_SOFFICE, "/usr/bin/soffice", "/usr/local/bin/soffice", "/usr/bin/libreoffice", "/opt/libreoffice/program/soffice", "/Applications/LibreOffice.app/Contents/MacOS/soffice"]
  sofficeCache = candidates.find((c): c is string => Boolean(c) && existsSync(c!)) ?? null
  return sofficeCache
}
export function resetSofficeCache(): void { sofficeCache = undefined }

async function viaSoffice(buffer: Uint8Array, kind: OfficeKind, soffice: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "gora-office-"))
  try {
    const input = join(dir, `in.${kind}`)
    writeFileSync(input, buffer)
    await promisify(execFile)(soffice, ["--headless", "--norestore", `-env:UserInstallationDir=file://${join(dir, "profile")}`, "--convert-to", "pdf", "--outdir", dir, input], { timeout: 60_000, env: { PATH: process.env.PATH ?? "", HOME: dir } })
    const pdf = readFileSync(join(dir, "in.pdf"))
    if (pdf.length > 40 * 1024 * 1024) throw new Error("PDF too large")
    return pdf.toString("base64")
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

// ---------- docx ----------
const SAFE_HREF = /^(https?:|mailto:|#)/i
async function previewDocx(buffer: Uint8Array): Promise<OfficePreview> {
  const warnings: string[] = []
  let dropped = 0
  const result = await mammoth.convertToHtml({ buffer: Buffer.from(buffer) }, {
    convertImage: mammoth.images.imgElement(async (image) => {
      const type = image.contentType.toLowerCase()
      if (!/^image\/(png|jpeg|gif|webp)$/.test(type)) { dropped++; return { src: "" } }
      const data = await image.read("base64")
      if (data.length > OFFICE_LIMITS.imageBytes * 1.4) { dropped++; return { src: "" } }
      return { src: `data:${type};base64,${data}` }
    }),
  })
  if (dropped) warnings.push(`${dropped} image${dropped === 1 ? "" : "s"} not shown (unsupported type or too large)`)
  for (const m of result.messages) if (m.type === "warning" && warnings.length < 5) warnings.push(m.message.slice(0, 160))
  const body = result.value.replace(/\shref="([^"]*)"/g, (_m, href: string) => (SAFE_HREF.test(href.replace(/&amp;/g, "&")) ? ` href="${href}"` : "")).replace(/<img src="">/g, "")
  const css = `.doc{max-width:820px;margin:0 auto;padding:28px 32px}.doc h1,.doc h2,.doc h3{line-height:1.25;margin:1.2em 0 .4em}.doc p{margin:0 0 .7em}.doc table{border-collapse:collapse;margin:.6em 0}.doc td,.doc th{border:1px solid #c9ccd6;padding:4px 8px;vertical-align:top}.doc img{max-width:100%;height:auto}@media(prefers-color-scheme:dark){body{background:#fff}}`
  return { kind: "html", officeKind: "docx", html: pageHtml(`<main class="doc">${body}</main>`, css), warnings, truncated: false, simplified: false }
}

// ---------- xlsx ----------
function fmtNumber(value: number, fmt: string | undefined): string {
  if (!fmt || fmt === "General") return String(value)
  const decimals = (/\.(0+)/.exec(fmt)?.[1] ?? "").length
  if (fmt.includes("%")) return `${(value * 100).toFixed(decimals)}%`
  if (/^[#,0.\-\s$€£₽"A-Za-z\\]*$/.test(fmt) && /[0#]/.test(fmt)) {
    const grouped = fmt.includes(",")
    const text = value.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: grouped })
    const symbol = /[$€£₽]/.exec(fmt)?.[0]
    return symbol ? `${symbol}${text}` : text
  }
  return String(value)
}

function previewSheet(ws: ExcelJS.Worksheet): SheetPreview {
  const totalRows = ws.rowCount, totalCols = ws.columnCount
  const rows = Math.min(totalRows, OFFICE_LIMITS.previewRows), cols = Math.min(totalCols, OFFICE_LIMITS.previewCols)
  const truncated = rows < totalRows || cols < totalCols
  const merged = new Map<string, { rs: number; cs: number } | "skip">()
  for (const key of Object.keys((ws as unknown as { _merges?: Record<string, { model: { top: number; left: number; bottom: number; right: number } }> })._merges ?? {})) {
    const m = ((ws as unknown as { _merges: Record<string, { model: { top: number; left: number; bottom: number; right: number } }> })._merges)[key]!.model
    for (let r = m.top; r <= m.bottom; r++) for (let c = m.left; c <= m.right; c++) merged.set(`${r}:${c}`, "skip")
    merged.set(`${m.top}:${m.left}`, { rs: m.bottom - m.top + 1, cs: m.right - m.left + 1 })
  }
  let html = `<table><thead><tr><th class="corner"></th>${Array.from({ length: cols }, (_, i) => `<th style="min-width:${Math.round((ws.getColumn(i + 1).width ?? 9) * 7.5)}px">${numberToCol(i + 1)}</th>`).join("")}</tr></thead><tbody>`
  for (let r = 1; r <= rows; r++) {
    html += `<tr><th class="rn">${r}</th>`
    for (let c = 1; c <= cols; c++) {
      const span = merged.get(`${r}:${c}`)
      if (span === "skip") continue
      const cell = ws.getCell(r, c)
      const value = plainValue(cell.value)
      const raw = cell.value as unknown as Record<string, unknown> | null
      const formula = raw && typeof raw === "object" && !(raw instanceof Date) ? (raw.formula as string | undefined) : undefined
      let text = value === null ? "" : typeof value === "number" ? fmtNumber(value, cell.numFmt) : String(value)
      if (formula && value === null) text = `=${formula}`
      const style: string[] = []
      if (cell.font?.bold) style.push("font-weight:600")
      if (cell.font?.italic) style.push("font-style:italic")
      const fg = (cell.font?.color as { argb?: string } | undefined)?.argb
      if (fg && /^[0-9A-Fa-f]{8}$/.test(fg) && fg.slice(2).toUpperCase() !== "000000") style.push(`color:#${fg.slice(2)}`)
      const fill = cell.fill && cell.fill.type === "pattern" ? (cell.fill.fgColor as { argb?: string } | undefined)?.argb : undefined
      if (fill && /^[0-9A-Fa-f]{8}$/.test(fill)) style.push(`background:#${fill.slice(2)}`)
      const align = cell.alignment?.horizontal
      if (align === "center" || align === "right" || align === "left") style.push(`text-align:${align}`)
      else if (typeof value === "number") style.push("text-align:right")
      const attrs = `${span ? ` rowspan="${span.rs}" colspan="${span.cs}"` : ""}${formula ? ` title="${escapeXml(`=${formula}`)}"` : ""}${style.length ? ` style="${style.join(";")}"` : ""}`
      html += `<td${attrs}>${escapeXml(text)}</td>`
    }
    html += "</tr>"
  }
  html += "</tbody></table>"
  const note = truncated ? `<p class="note">Showing ${rows} of ${totalRows} rows and ${cols} of ${totalCols} columns.</p>` : ""
  const css = `body{font-size:13px}table{border-collapse:collapse;margin:0}th,td{border:1px solid #d7dae3;padding:2px 6px;white-space:pre;max-width:420px;overflow:hidden;text-overflow:ellipsis;height:22px}th{background:#f2f3f7;color:#6b7080;font-weight:500;text-align:center;position:sticky;top:0}th.rn{left:0;min-width:34px;position:sticky}th.corner{left:0;z-index:2}.note{margin:8px;color:#6b7080;font-size:12px}`
  return { name: ws.name, html: pageHtml(html + note, css), rows: totalRows, cols: totalCols, truncated }
}

async function previewXlsx(buffer: Uint8Array): Promise<OfficePreview> {
  const wb = await loadWorkbook(buffer)
  const sheets = wb.worksheets.filter((ws) => ws.state === "visible").map(previewSheet)
  const warnings = wb.worksheets.some((ws) => ws.state !== "visible") ? ["Hidden sheets are not shown"] : []
  return { kind: "sheets", officeKind: "xlsx", sheets, warnings, truncated: sheets.some((s) => s.truncated), simplified: false }
}

// ---------- pptx ----------
function slideShapeHtml(shape: PShape, W: number, H: number, images: Map<string, { mime: string; data: Uint8Array }>): string {
  const g = shape.geom
  if (!g) return ""
  const pos = `left:${(g.x / W) * 100}%;top:${(g.y / H) * 100}%;width:${(g.w / W) * 100}%;height:${(g.h / H) * 100}%`
  if (shape.kind === "image") {
    const img = shape.embed ? images.get(shape.embed) : undefined
    return img ? `<img style="${pos}" src="data:${img.mime};base64,${Buffer.from(img.data).toString("base64")}" alt="">` : `<div class="ph" style="${pos}"></div>`
  }
  if (shape.kind === "table") {
    const rows = shape.table ?? []
    return `<table style="${pos}">${rows.map((r, i) => `<tr>${r.map((c) => (i === 0 ? `<th>${escapeXml(c)}</th>` : `<td>${escapeXml(c)}</td>`)).join("")}</tr>`).join("")}</table>`
  }
  const isTitle = shape.ph === "title" || shape.ph === "ctrTitle"
  const paras = shape.paras.map((p) => {
    const size = (r: { size?: number }) => ((r.size ?? p.runs.find((x) => x.size)?.size ?? (isTitle ? 32 : 18)) * 12700 / W) * 100
    const runs = p.runs.map((r) => `<span style="font-size:${size(r).toFixed(3)}cqw;${r.b || isTitle ? "font-weight:700;" : ""}${r.i ? "font-style:italic;" : ""}${r.color ? `color:${r.color};` : ""}">${escapeXml(r.text).replace(/\n/g, "<br>")}</span>`).join("")
    const lead = p.bullet || (p.level > 0 && !isTitle) ? "• " : ""
    const align = p.align === "ctr" ? "center" : p.align === "r" ? "right" : p.align === "just" ? "justify" : "left"
    return `<p style="text-align:${align};margin-left:${p.level * 1.5}em">${lead}${runs || "&nbsp;"}</p>`
  }).join("")
  return `<div class="tx" style="${pos}${shape.fill ? `;background:${shape.fill}` : ""}">${paras}</div>`
}

async function previewPptx(buffer: Uint8Array): Promise<OfficePreview> {
  const model = await readPptxModel(buffer, { images: true })
  const warnings = [...model.warnings, "Simplified view: fonts, effects and complex shapes are approximated"]
  const slides = model.slides.map((s) => `<section class="slide" style="aspect-ratio:${model.width}/${model.height}"><span class="n">${s.index}</span>${s.shapes.map((sh) => slideShapeHtml(sh, model.width, model.height, s.images)).join("")}</section>`).join("")
  const css = `body{background:#e9ebf1;padding:16px}.slide{position:relative;container-type:inline-size;width:100%;max-width:960px;margin:0 auto 16px;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.18);overflow:hidden}.slide .tx,.slide table,.slide img,.slide .ph{position:absolute}.slide .tx{overflow:hidden}.slide p{margin:0 0 .35em;line-height:1.2}.slide .ph{background:#eef0f5}.slide img{object-fit:contain}.slide table{border-collapse:collapse;font-size:1.6cqw}.slide td,.slide th{border:1px solid #c9ccd6;padding:.3cqw .6cqw}.slide th{background:#eef0f5}.slide .n{position:absolute;right:1.2cqw;bottom:.6cqw;font-size:1.3cqw;color:#9aa0b0}`
  return { kind: "slides", officeKind: "pptx", html: pageHtml(slides || "<p>No slides</p>", css), warnings, truncated: model.warnings.length > 0, simplified: true }
}

export async function previewOffice(buffer: Uint8Array, name: string, options: { useSoffice?: boolean } = {}): Promise<OfficePreview> {
  const kind = officeKindOf(name)
  await openSafeZip(buffer) // limits and macros before any renderer sees the bytes
  const soffice = options.useSoffice === false ? null : detectSoffice()
  if (soffice) {
    try { return { kind: "pdf", officeKind: kind, pdfBase64: await viaSoffice(buffer, kind, soffice), warnings: [], truncated: false, simplified: false } } catch { /* fall back to the JS renderer */ }
  }
  return kind === "docx" ? previewDocx(buffer) : kind === "xlsx" ? previewXlsx(buffer) : previewPptx(buffer)
}
