/** pptx -> text per slide: title, body, tables, speaker notes. */
import { readPptxModel, type PSlide } from "./pptx-model"

export interface PptxRead {
  slides: Array<{ index: number; title: string; text: string[]; tables: string[][][]; notes: string }>
  warnings: string[]
}

export async function readPptx(buffer: Uint8Array, options: { maxSlides?: number } = {}): Promise<PptxRead> {
  const model = await readPptxModel(buffer, { maxSlides: options.maxSlides ?? 500 })
  const slides = model.slides.map((s: PSlide) => {
    const titleShape = s.shapes.find((x) => x.ph === "title" || x.ph === "ctrTitle")
    const title = titleShape ? titleShape.paras.map((p) => p.text).join(" ").trim() : ""
    const text: string[] = []
    for (const shape of s.shapes) {
      if (shape === titleShape || shape.kind !== "text") continue
      for (const p of shape.paras) if (p.text.trim()) text.push(`${"  ".repeat(p.level)}${p.bullet || p.level > 0 ? "- " : ""}${p.text.trim()}`)
    }
    return { index: s.index, title, text, tables: s.shapes.filter((x) => x.kind === "table").map((x) => x.table ?? []), notes: s.notes }
  })
  return { slides, warnings: model.warnings }
}

export function pptxToMarkdown(read: PptxRead): string {
  const out = read.slides.map((s) => {
    const parts = [`## Slide ${s.index}${s.title ? `: ${s.title}` : ""}`]
    if (s.text.length) parts.push(s.text.join("\n"))
    for (const t of s.tables) {
      if (!t.length) continue
      const w = Math.max(...t.map((r) => r.length))
      const line = (r: string[]) => `| ${Array.from({ length: w }, (_, i) => (r[i] ?? "").replace(/\|/g, "\\|")).join(" | ")} |`
      parts.push([line(t[0]!), `| ${Array.from({ length: w }, () => "---").join(" | ")} |`, ...t.slice(1).map(line)].join("\n"))
    }
    if (s.notes) parts.push(`Notes: ${s.notes.replace(/\n/g, " ")}`)
    return parts.join("\n\n")
  })
  if (read.warnings.length) out.push(`(${read.warnings.join("; ")})`)
  return out.join("\n\n")
}
