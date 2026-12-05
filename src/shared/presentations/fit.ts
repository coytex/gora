/**
 * Text capacity estimates. Text width is the average width of Arial (0.55 em, bold 5% wider): conservative for PT Sans
 * (the preview font) and exact enough for the Arial the PPTX asks for, so what fits here fits in PowerPoint too.
 */
import { stripMarks } from "./schema"

export const CHAR_EM = 0.55
export const BOLD_FACTOR = 1.05

/** Lines `text` takes in a box `width` px wide at `size` px (greedy word wrap; a word longer than a line is split). */
export function lineCount(text: string, width: number, size: number, bold = false): number {
  const perLine = Math.max(1, Math.floor(width / (size * CHAR_EM * (bold ? BOLD_FACTOR : 1))))
  let total = 0
  for (const paragraph of stripMarks(text).split("\n")) {
    let lines = 1
    let used = 0
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      let len = word.length
      while (len > perLine) { // a long word: fill the line, continue on the next
        if (used > 0) { lines++; used = 0 }
        len -= perLine
        lines++
      }
      if (used === 0) used = len
      else if (used + 1 + len <= perLine) used += 1 + len
      else { lines++; used = len }
    }
    total += lines
  }
  return total
}

export interface FitOptions {
  max: number
  min: number
  lh?: number
  /** Space between paragraphs, in em. */
  gap?: number
  bold?: boolean
  /** Left indent of every paragraph (bullets), px at the chosen size: in em. */
  indent?: number
}

export function textHeight(paras: string[], width: number, size: number, o: Pick<FitOptions, "lh" | "gap" | "bold" | "indent">): number {
  const lh = o.lh ?? 1.25
  const lines = paras.reduce((sum, p) => sum + lineCount(p, width - (o.indent ?? 0) * size, size, o.bold), 0)
  return lines * size * lh + Math.max(0, paras.length - 1) * (o.gap ?? 0) * size
}

/** The biggest size in [min, max] at which the paragraphs fit the box; `fits:false` (at min) when none does. */
export function fitText(paras: string[], box: { w: number; h: number }, o: FitOptions): { size: number; fits: boolean; need: number } {
  for (let size = o.max; size >= o.min; size--) {
    const need = textHeight(paras, box.w, size, o)
    if (need <= box.h) return { size, fits: true, need }
  }
  return { size: o.min, fits: false, need: textHeight(paras, box.w, o.min, o) }
}
