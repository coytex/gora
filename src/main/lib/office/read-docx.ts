/** docx -> blocks -> Markdown (headings, lists, tables, bold/italic, links, header/footer text). */
import { OfficeError } from "./limits"
import { openSafeZip, type SafeZip } from "./safe-zip"
import { attr, child, findAll, kids, parseOrdered, tagOf, textValue, type XNode } from "./xml"

export type DocxBlock =
  | { type: "heading"; level: number; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; ordered: boolean; level: number; marker: string; text: string }
  | { type: "table"; rows: string[][] }

export interface DocxContent { blocks: DocxBlock[]; header: string; footer: string; images: number; markdown: string }

interface Seg { text: string; b: boolean; i: boolean }

function safeHref(url: string | undefined): string | null {
  return url && /^(https?:|mailto:)/i.test(url) ? url : null
}

function runSegments(nodes: XNode[], links: Map<string, string>, out: Seg[], state: { images: number }): void {
  for (const node of nodes) {
    const tag = tagOf(node)
    if (tag === "w:r") {
      const props = child(node, "w:rPr")
      const flag = (name: string) => { const el = props && child(props, name); if (!el) return false; const v = attr(el, "w:val"); return v !== "0" && v !== "false" }
      let text = ""
      for (const part of kids(node)) {
        const t = tagOf(part)
        if (t === "w:t") text += kids(part).map(textValue).join("")
        else if (t === "w:tab") text += "\t"
        else if (t === "w:br" || t === "w:cr") text += attr(part, "w:type") === "page" ? "" : "\n"
        else if (t === "w:drawing" || t === "w:pict") state.images++
      }
      if (text) out.push({ text, b: flag("w:b"), i: flag("w:i") })
    } else if (tag === "w:hyperlink") {
      const rid = attr(node, "r:id")
      const url = safeHref(rid ? links.get(rid) : undefined)
      const inner: Seg[] = []
      runSegments(kids(node), links, inner, state)
      const label = inner.map((s) => s.text).join("")
      if (label) out.push({ text: url ? `[${label}](${url})` : label, b: false, i: false })
    } else if (tag === "w:ins" || tag === "w:smartTag" || tag === "w:fldSimple") runSegments(kids(node), links, out, state)
    else if (tag === "w:sdt") { const content = child(node, "w:sdtContent"); if (content) runSegments(kids(content), links, out, state) }
  }
}

function segsToMarkdown(segs: Seg[]): string {
  const merged: Seg[] = []
  for (const seg of segs) {
    const last = merged[merged.length - 1]
    if (last && last.b === seg.b && last.i === seg.i) last.text += seg.text
    else merged.push({ ...seg })
  }
  return merged.map((seg) => {
    if (!seg.b && !seg.i) return seg.text
    const lead = /^\s*/.exec(seg.text)![0], trail = /\s*$/.exec(seg.text)![0]
    const core = seg.text.trim()
    if (!core) return seg.text
    const mark = seg.b && seg.i ? "***" : seg.b ? "**" : "*"
    return `${lead}${mark}${core}${mark}${trail}`
  }).join("")
}

interface Numbering { fmt: (numId: string, level: number) => string }

function parseNumbering(xml: string | null): Numbering {
  const abstract = new Map<string, Map<number, string>>()
  const nums = new Map<string, string>()
  if (xml) {
    const root = findAll(parseOrdered(xml, "numbering.xml"), "w:numbering")[0]
    for (const node of root ? kids(root) : []) {
      if (tagOf(node) === "w:abstractNum") {
        const levels = new Map<number, string>()
        for (const lvl of kids(node).filter((k) => tagOf(k) === "w:lvl")) {
          const fmt = child(lvl, "w:numFmt")
          levels.set(Number(attr(lvl, "w:ilvl") ?? 0), (fmt && attr(fmt, "w:val")) || "decimal")
        }
        abstract.set(attr(node, "w:abstractNumId") ?? "", levels)
      } else if (tagOf(node) === "w:num") {
        const ref = child(node, "w:abstractNumId")
        if (ref) nums.set(attr(node, "w:numId") ?? "", attr(ref, "w:val") ?? "")
      }
    }
  }
  return { fmt: (numId, level) => abstract.get(nums.get(numId) ?? "")?.get(level) ?? "bullet" }
}

async function readOptional(pkg: SafeZip, name: string): Promise<string | null> {
  return pkg.names.includes(name) ? pkg.readText(name) : null
}

function parseLinks(xml: string | null): Map<string, string> {
  const map = new Map<string, string>()
  if (!xml) return map
  for (const rel of findAll(parseOrdered(xml, "rels"), "Relationship")) {
    const id = attr(rel, "Id"), target = attr(rel, "Target")
    if (id && target && attr(rel, "TargetMode") === "External") map.set(id, target)
  }
  return map
}

const cellText = (cell: XNode, links: Map<string, string>, state: { images: number }): string =>
  kids(cell).filter((k) => tagOf(k) === "w:p").map((p) => { const segs: Seg[] = []; runSegments(kids(p), links, segs, state); return segsToMarkdown(segs).replace(/\n/g, " ").trim() }).filter(Boolean).join(" ").replace(/\|/g, "\\|")

export async function readDocx(buffer: Uint8Array): Promise<DocxContent> {
  const pkg = await openSafeZip(buffer)
  if (!pkg.names.includes("word/document.xml")) throw new OfficeError("Not a Word document (word/document.xml is missing)", "corrupt")
  const links = parseLinks(await readOptional(pkg, "word/_rels/document.xml.rels"))
  const numbering = parseNumbering(await readOptional(pkg, "word/numbering.xml"))
  const root = findAll(parseOrdered(await pkg.readText("word/document.xml"), "document.xml"), "w:body")[0]
  if (!root) throw new OfficeError("The document has no body", "corrupt")
  const state = { images: 0 }
  const blocks: DocxBlock[] = []
  const counters = new Map<string, number>()

  const paragraph = (p: XNode) => {
    const props = child(p, "w:pPr")
    const style = (props && child(props, "w:pStyle") && attr(child(props, "w:pStyle")!, "w:val")) || ""
    const segs: Seg[] = []
    runSegments(kids(p), links, segs, state)
    const num = props && child(props, "w:numPr")
    let text = segsToMarkdown(segs)
    const heading = /^heading\s*(\d)$/i.exec(style)
    if (heading || style === "Title") {
      counters.clear()
      text = text.replace(/\*\*/g, "").trim()
      if (text) blocks.push({ type: "heading", level: heading ? Math.min(6, Number(heading[1])) : 1, text })
      return
    }
    const numId = num && child(num, "w:numId") && attr(child(num, "w:numId")!, "w:val")
    if (num && numId && numId !== "0" && text.trim()) {
      const level = Number((child(num, "w:ilvl") && attr(child(num, "w:ilvl")!, "w:val")) ?? 0)
      const fmt = numbering.fmt(numId, level)
      const ordered = fmt !== "bullet" && fmt !== "none"
      const key = `${numId}:${level}`
      const count = (counters.get(key) ?? 0) + 1
      counters.set(key, count)
      for (const k of [...counters.keys()]) if (k.startsWith(`${numId}:`) && Number(k.split(":")[1]) > level) counters.delete(k)
      blocks.push({ type: "list", ordered, level, marker: ordered ? `${count}.` : "-", text: text.trim() })
      return
    }
    counters.clear()
    if (text.trim()) blocks.push({ type: "paragraph", text: text.trim() })
  }

  const walk = (nodes: XNode[]) => {
    for (const node of nodes) {
      const tag = tagOf(node)
      if (tag === "w:p") paragraph(node)
      else if (tag === "w:tbl") {
        counters.clear()
        const rows: string[][] = []
        for (const tr of kids(node).filter((k) => tagOf(k) === "w:tr")) {
          const row: string[] = []
          for (const tc of kids(tr).filter((k) => tagOf(k) === "w:tc")) {
            const span = Number((() => { const pr = child(tc, "w:tcPr"); const g = pr && child(pr, "w:gridSpan"); return g ? attr(g, "w:val") : "1" })() ?? 1) || 1
            row.push(cellText(tc, links, state))
            for (let i = 1; i < Math.min(span, 50); i++) row.push("")
          }
          rows.push(rows.length === 0 ? row.map((c) => c.replace(/^\*\*(.+)\*\*$/, "$1")) : row)
        }
        if (rows.length) blocks.push({ type: "table", rows })
      } else if (tag === "w:sdt") { const content = child(node, "w:sdtContent"); if (content) walk(kids(content)) }
    }
  }
  walk(kids(root))

  const partText = async (re: RegExp) => {
    const parts: string[] = []
    for (const name of pkg.names.filter((n) => re.test(n)).sort()) {
      const body = findAll(parseOrdered(await pkg.readText(name), name), re.source.includes("header") ? "w:hdr" : "w:ftr")[0]
      const text = (body ? kids(body).filter((k) => tagOf(k) === "w:p") : []).map((p) => { const segs: Seg[] = []; runSegments(kids(p), links, segs, state); return segs.map((s) => s.text).join("").trim() }).filter(Boolean).join(" ")
      if (text) parts.push(text)
    }
    return [...new Set(parts)].join(" | ")
  }
  const header = await partText(/^word\/header\d*\.xml$/)
  const footer = await partText(/^word\/footer\d*\.xml$/)
  return { blocks, header, footer, images: state.images, markdown: blocksToMarkdown(blocks, header, footer, state.images) }
}

export function blocksToMarkdown(blocks: DocxBlock[], header = "", footer = "", images = 0): string {
  const out: string[] = []
  let prevList = false
  let prevOrdered = false
  for (const block of blocks) {
    const isList = block.type === "list"
    if (block.type === "heading") out.push(`${"#".repeat(block.level)} ${block.text}`)
    else if (block.type === "paragraph") out.push(block.text)
    else if (block.type === "list") out.push(`${prevList && prevOrdered === block.ordered ? "\u0000" : ""}${"  ".repeat(block.level)}${block.marker} ${block.text}`)
    else {
      const width = Math.max(...block.rows.map((r) => r.length))
      const pad = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => r[i] ?? "").join(" | ")} |`
      const [head, ...rest] = block.rows
      out.push([pad(head!), `| ${Array.from({ length: width }, () => "---").join(" | ")} |`, ...rest.map(pad)].join("\n"))
    }
    prevList = isList
    prevOrdered = block.type === "list" ? block.ordered : false
  }
  // consecutive list items stay in one block (single newline)
  let md = out.join("\n\n").replace(/\n\n\u0000/g, "\n").replace(/\u0000/g, "")
  if (images) md += `\n\n[${images} image${images === 1 ? "" : "s"} in the document]`
  if (header) md += `\n\n---\nHeader: ${header}`
  if (footer) md += `${header ? "\n" : "\n\n---\n"}Footer: ${footer}`
  return md.trim()
}
