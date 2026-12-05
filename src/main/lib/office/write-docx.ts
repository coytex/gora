/** docx writer: Markdown or typed blocks -> a Word document (headings, lists, tables, images, header/footer, A4/Letter). */
import { AlignmentType, Document, ExternalHyperlink, Footer, Header, HeadingLevel, ImageRun, LevelFormat, Packer, PageNumber, Paragraph, ShadingType, Table, TableCell, TableRow, TextRun, WidthType, PageBreak, type ParagraphChild } from "docx"
import { marked, type Token, type Tokens } from "marked"
import { imageInfo } from "./image-size"
import { OFFICE_LIMITS, OfficeError } from "./limits"
import { z } from "zod"

export const runShape = z.object({
  text: z.string().max(100_000), bold: z.boolean().optional(), italic: z.boolean().optional(), underline: z.boolean().optional(),
  code: z.boolean().optional(), color: z.string().regex(/^#?[0-9a-fA-F]{6}$/).optional(), size: z.number().min(6).max(72).optional(),
  href: z.string().max(2000).optional(),
})
const runsOrText = { text: z.string().max(100_000).optional(), runs: z.array(runShape).max(2000).optional() }
export const docxBlockShape = z.discriminatedUnion("type", [
  z.object({ type: z.literal("heading"), level: z.number().int().min(1).max(6), ...runsOrText }),
  z.object({ type: z.literal("paragraph"), align: z.enum(["left", "center", "right", "justify"]).optional(), ...runsOrText }),
  z.object({ type: z.literal("list"), ordered: z.boolean().optional(), items: z.array(z.string().max(5000)).min(1).max(1000) }),
  z.object({ type: z.literal("table"), header: z.array(z.string().max(5000)).max(50).optional(), rows: z.array(z.array(z.string().max(5000)).max(50)).max(2000), colWidths: z.array(z.number().positive()).max(50).optional() }),
  z.object({ type: z.literal("image"), path: z.string().max(4096), width: z.number().min(16).max(1200).optional(), alt: z.string().max(300).optional() }),
  z.object({ type: z.literal("pagebreak") }),
])
export type DocxBlockInput = z.infer<typeof docxBlockShape>
export type RunInput = z.infer<typeof runShape>

export interface DocxSpec {
  markdown?: string
  blocks?: DocxBlockInput[]
  page?: "A4" | "Letter"
  landscape?: boolean
  header?: string
  footer?: string
  pageNumbers?: boolean
  title?: string
  font?: string
}

export interface WriteContext { readImage: (path: string) => Uint8Array }

const safeHref = (url: string) => /^(https?:\/\/|mailto:)/i.test(url)
const hex = (c?: string) => c?.replace(/^#/, "")

function runsOf(runs: RunInput[] | undefined, text: string | undefined): ParagraphChild[] {
  const list = runs?.length ? runs : [{ text: text ?? "" }]
  return list.map((r) => {
    const run = new TextRun({
      text: r.text, bold: r.bold, italics: r.italic, underline: r.underline ? {} : undefined, color: hex(r.color),
      size: r.size ? Math.round(r.size * 2) : undefined, font: r.code ? "Consolas" : undefined,
      shading: r.code ? { type: ShadingType.CLEAR, fill: "F0F0F0", color: "auto" } : undefined,
    })
    if (r.href) {
      if (!safeHref(r.href)) throw new OfficeError(`Link "${r.href.slice(0, 60)}" is refused: only http(s) and mailto links are allowed`)
      return new ExternalHyperlink({ link: r.href, children: [new TextRun({ text: r.text, style: "Hyperlink", color: "0563C1", underline: {} })] })
    }
    return run
  })
}

function inlineRuns(tokens: Token[] | undefined, inherit: Omit<RunInput, "text"> = {}): RunInput[] {
  const out: RunInput[] = []
  for (const t of tokens ?? []) {
    if (t.type === "strong") out.push(...inlineRuns((t as Tokens.Strong).tokens, { ...inherit, bold: true }))
    else if (t.type === "em") out.push(...inlineRuns((t as Tokens.Em).tokens, { ...inherit, italic: true }))
    else if (t.type === "del") out.push(...inlineRuns((t as Tokens.Del).tokens, inherit))
    else if (t.type === "codespan") out.push({ ...inherit, text: (t as Tokens.Codespan).text, code: true })
    else if (t.type === "link") {
      const link = t as Tokens.Link
      const label = inlineRuns(link.tokens, inherit).map((r) => r.text).join("") || link.href
      out.push(safeHref(link.href) ? { ...inherit, text: label, href: link.href } : { ...inherit, text: `${label} (${link.href})` })
    } else if (t.type === "br") out.push({ ...inherit, text: "\n" })
    else if (t.type === "image") out.push({ ...inherit, text: (t as Tokens.Image).text || "" })
    else if (t.type === "text" && (t as Tokens.Text).tokens) out.push(...inlineRuns((t as Tokens.Text).tokens, inherit))
    else if ("text" in t && typeof (t as { text: unknown }).text === "string") out.push({ ...inherit, text: unescapeEntities((t as { text: string }).text) })
  }
  return out
}
const unescapeEntities = (s: string) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")

/** Markdown -> typed blocks (also what `read` can be compared against). */
export function markdownToBlocks(markdown: string): DocxBlockInput[] {
  const blocks: DocxBlockInput[] = []
  const walk = (tokens: Token[], quote = false) => {
    for (const t of tokens) {
      if (t.type === "heading") blocks.push({ type: "heading", level: Math.min(6, (t as Tokens.Heading).depth), runs: inlineRuns((t as Tokens.Heading).tokens) })
      else if (t.type === "paragraph") blocks.push({ type: "paragraph", runs: inlineRuns((t as Tokens.Paragraph).tokens).map((r) => (quote ? { ...r, italic: true } : r)) })
      else if (t.type === "list") {
        const list = t as Tokens.List
        blocks.push({ type: "list", ordered: list.ordered, items: list.items.map((item) => inlineRuns(item.tokens.flatMap((x) => (x.type === "text" || x.type === "paragraph" ? ((x as Tokens.Text).tokens ?? []) : [])) ).map((r) => r.text).join("") || item.text) })
      } else if (t.type === "table") {
        const table = t as Tokens.Table
        blocks.push({ type: "table", header: table.header.map((c) => c.text), rows: table.rows.map((r) => r.map((c) => c.text)) })
      } else if (t.type === "code") blocks.push({ type: "paragraph", runs: [{ text: (t as Tokens.Code).text, code: true }] })
      else if (t.type === "blockquote") walk((t as Tokens.Blockquote).tokens, true)
      else if (t.type === "hr") blocks.push({ type: "paragraph", text: "" })
    }
  }
  walk(marked.lexer(markdown))
  return blocks
}

export async function writeDocx(spec: DocxSpec, ctx: WriteContext): Promise<Buffer> {
  if (!spec.markdown && !spec.blocks?.length) throw new OfficeError("Provide markdown or blocks")
  const blocks = spec.blocks?.length ? spec.blocks : markdownToBlocks(spec.markdown!)
  if (blocks.length > 5000) throw new OfficeError("Too many blocks (limit 5000)")
  const font = spec.font ?? "Calibri"
  let instance = 0
  const children: Array<Paragraph | Table> = []
  const heading = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6]
  for (const block of blocks) {
    if (block.type === "heading") children.push(new Paragraph({ heading: heading[block.level - 1], children: runsOf(block.runs, block.text) }))
    else if (block.type === "paragraph") {
      const align = { left: AlignmentType.LEFT, center: AlignmentType.CENTER, right: AlignmentType.RIGHT, justify: AlignmentType.JUSTIFIED }[block.align ?? "left"]
      children.push(new Paragraph({ alignment: align, spacing: { after: 120 }, children: runsOf(block.runs, block.text) }))
    } else if (block.type === "list") {
      const id = ++instance
      for (const item of block.items) {
        children.push(new Paragraph(block.ordered
          ? { numbering: { reference: "gora-ol", level: 0, instance: id }, children: runsOf(undefined, item) }
          : { bullet: { level: 0 }, children: runsOf(undefined, item) }))
      }
    } else if (block.type === "table") {
      const width = Math.max(block.header?.length ?? 0, ...block.rows.map((r) => r.length), 1)
      const total = Math.max(1, width)
      const widths = block.colWidths && block.colWidths.length === total ? block.colWidths : Array.from({ length: total }, () => 1)
      const sum = widths.reduce((a, b) => a + b, 0)
      const cell = (text: string, i: number, head: boolean) => new TableCell({
        width: { size: Math.round((widths[i]! / sum) * 100), type: WidthType.PERCENTAGE },
        shading: head ? { type: ShadingType.CLEAR, fill: "E8EBF5", color: "auto" } : undefined,
        children: [new Paragraph({ children: [new TextRun({ text, bold: head })] })],
      })
      const rows = [
        ...(block.header ? [new TableRow({ tableHeader: true, children: Array.from({ length: total }, (_, i) => cell(block.header![i] ?? "", i, true)) })] : []),
        ...block.rows.map((r) => new TableRow({ children: Array.from({ length: total }, (_, i) => cell(r[i] ?? "", i, false)) })),
      ]
      if (rows.length === 0) throw new OfficeError("A table needs a header or rows")
      children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows }), new Paragraph({ children: [] }))
    } else if (block.type === "image") {
      const data = ctx.readImage(block.path)
      if (data.length > OFFICE_LIMITS.imageBytes) throw new OfficeError(`Image ${block.path} is over ${OFFICE_LIMITS.imageBytes / 1048576} MB`)
      const info = imageInfo(data)
      if (!info) throw new OfficeError(`Image ${block.path} must be PNG or JPEG`)
      const width = Math.min(block.width ?? Math.min(info.width, 600), 624)
      children.push(new Paragraph({ children: [new ImageRun({ type: info.type, data: Buffer.from(data), transformation: { width, height: Math.max(1, Math.round((width * info.height) / info.width)) }, altText: { name: block.alt ?? "image", description: block.alt ?? "image", title: block.alt ?? "image" } })] }))
    } else children.push(new Paragraph({ children: [new PageBreak()] }))
  }
  const size = spec.page === "Letter" ? { width: 12240, height: 15840 } : { width: 11906, height: 16838 }
  const footerChildren: ParagraphChild[] = []
  if (spec.footer) footerChildren.push(new TextRun({ text: spec.footer }))
  if (spec.pageNumbers) footerChildren.push(new TextRun({ text: spec.footer ? "   " : "" }), new TextRun({ children: [PageNumber.CURRENT] }))
  const doc = new Document({
    creator: "Gora", title: spec.title,
    styles: { default: { document: { run: { font, size: 22 } } } },
    numbering: { config: [{ reference: "gora-ol", levels: [{ level: 0, format: LevelFormat.DECIMAL, text: "%1.", alignment: AlignmentType.START, style: { paragraph: { indent: { left: 720, hanging: 360 } } } }] }] },
    sections: [{
      properties: { page: { size: { ...size, orientation: spec.landscape ? "landscape" : "portrait" } as never, margin: { top: 1134, bottom: 1134, left: 1134, right: 1134 } } },
      headers: spec.header ? { default: new Header({ children: [new Paragraph({ children: [new TextRun({ text: spec.header, color: "666666", size: 18 })] })] }) } : undefined,
      footers: footerChildren.length ? { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: footerChildren })] }) } : undefined,
      children,
    }],
  })
  const buffer = await Packer.toBuffer(doc)
  if (buffer.length > OFFICE_LIMITS.writeBytes) throw new OfficeError(`Result is over ${OFFICE_LIMITS.writeBytes / 1048576} MB`, "too_large")
  return buffer
}
