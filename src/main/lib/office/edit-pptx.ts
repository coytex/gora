/** pptx edits (v1): replace text on slides and in notes. Deleting and reordering slides comes later. */
import { z } from "zod"
import { OFFICE_LIMITS, OfficeError } from "./limits"
import { replaceInParagraphs } from "./ooxml-text"
import { openSafeZip } from "./safe-zip"
import type { EditSummary } from "./edit-docx"

export const pptxOpShape = z.discriminatedUnion("op", [
  z.object({ op: z.literal("replace_text"), find: z.string().min(1).max(5000), replace: z.string().max(20000), all: z.boolean().optional(), matchCase: z.boolean().optional(), slide: z.number().int().min(1).optional().describe("Only the body of this slide (1-based); without it slides and notes are searched") }),
])
export type PptxOp = z.infer<typeof pptxOpShape>

export async function editPptx(buffer: Uint8Array, ops: PptxOp[]): Promise<{ buffer: Buffer; summary: EditSummary }> {
  const pkg = await openSafeZip(buffer)
  if (!pkg.names.includes("ppt/presentation.xml")) throw new OfficeError("Not a PowerPoint file", "corrupt")
  const summary: EditSummary = { applied: [] }
  const slides = pkg.names.filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]))
  const notes = pkg.names.filter((n) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(n))
  for (const op of ops) {
    let total = 0
    const targets = op.slide ? [slides[op.slide - 1]].filter((x): x is string => Boolean(x)) : [...slides, ...notes]
    if (op.slide && !targets.length) throw new OfficeError(`Slide ${op.slide} does not exist (${slides.length} slides)`, "not_found")
    for (const name of targets) {
      if (op.all === false && total > 0) break
      const r = replaceInParagraphs(await pkg.readText(name), "a", op.find, op.replace, { all: op.all, matchCase: op.matchCase })
      if (r.count) { pkg.zip.file(name, r.xml); total += r.count }
    }
    if (!total) throw new OfficeError(`replace_text: "${op.find.slice(0, 60)}" not found on the slides (matching is per paragraph)`, "not_found")
    summary.applied.push({ op: op.op, detail: `${total} replacement${total === 1 ? "" : "s"}` })
  }
  const out = await pkg.zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" })
  if (out.length > OFFICE_LIMITS.writeBytes) throw new OfficeError(`Result is over ${OFFICE_LIMITS.writeBytes / 1048576} MB`, "too_large")
  return { buffer: out, summary }
}
