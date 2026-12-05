/** A small, read-only model of a pptx: slide size, slides with shapes (geometry, paragraphs, tables, pictures), notes. */
import { OFFICE_LIMITS, OfficeError } from "./limits"
import { openSafeZip, type SafeZip } from "./safe-zip"
import { attr, child, findAll, kids, parseOrdered, tagOf, textValue, type XNode } from "./xml"

export interface PRun { text: string; b: boolean; i: boolean; size?: number; color?: string }
export interface PPara { runs: PRun[]; bullet: boolean; level: number; align?: string; text: string }
export interface PGeom { x: number; y: number; w: number; h: number }
export interface PShape {
  kind: "text" | "table" | "image"
  ph?: string
  geom?: PGeom
  paras: PPara[]
  table?: string[][]
  fill?: string
  embed?: string
  name: string
}
export interface PSlide { index: number; path: string; shapes: PShape[]; notes: string; images: Map<string, { mime: string; data: Uint8Array }> }
export interface PptxModel { width: number; height: number; slides: PSlide[]; warnings: string[] }

const SKIP_PH = new Set(["sldNum", "ftr", "dt", "hdr", "sldImg"])
const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" }

function relsOf(xml: string | null): Map<string, { target: string; type: string; external: boolean }> {
  const map = new Map<string, { target: string; type: string; external: boolean }>()
  if (!xml) return map
  for (const rel of findAll(parseOrdered(xml, "rels"), "Relationship")) {
    map.set(attr(rel, "Id") ?? "", { target: attr(rel, "Target") ?? "", type: attr(rel, "Type") ?? "", external: attr(rel, "TargetMode") === "External" })
  }
  return map
}
function resolvePath(base: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1)
  const parts = base.split("/").slice(0, -1)
  for (const seg of target.split("/")) { if (seg === "..") parts.pop(); else if (seg !== ".") parts.push(seg) }
  return parts.join("/")
}

function color(node: XNode | undefined): string | undefined {
  if (!node) return undefined
  const solid = child(node, "a:solidFill")
  const srgb = solid && child(solid, "a:srgbClr")
  const v = srgb && attr(srgb, "val")
  return v && /^[0-9a-fA-F]{6}$/.test(v) ? `#${v}` : undefined
}

function paragraph(p: XNode): PPara {
  const props = child(p, "a:pPr")
  const runs: PRun[] = []
  for (const node of kids(p)) {
    const tag = tagOf(node)
    if (tag === "a:r") {
      const rPr = child(node, "a:rPr")
      const t = child(node, "a:t")
      const text = t ? kids(t).map(textValue).join("") : ""
      const sz = rPr && attr(rPr, "sz")
      runs.push({ text, b: attr(rPr ?? {}, "b") === "1", i: attr(rPr ?? {}, "i") === "1", size: sz ? Number(sz) / 100 : undefined, color: color(rPr) })
    } else if (tag === "a:br") runs.push({ text: "\n", b: false, i: false })
    else if (tag === "a:fld") { const t = child(node, "a:t"); runs.push({ text: t ? kids(t).map(textValue).join("") : "", b: false, i: false }) }
  }
  const lvl = Number((props && attr(props, "lvl")) ?? 0) || 0
  const bullet = Boolean(props && (child(props, "a:buChar") || child(props, "a:buAutoNum"))) && !(props && child(props, "a:buNone"))
  return { runs, bullet, level: lvl, align: props && attr(props, "algn"), text: runs.map((r) => r.text).join("") }
}

function geomOf(spPr: XNode | undefined): PGeom | undefined {
  const xfrm = spPr && child(spPr, "a:xfrm")
  const off = xfrm && child(xfrm, "a:off"), ext = xfrm && child(xfrm, "a:ext")
  if (!off || !ext) return undefined
  const g = { x: Number(attr(off, "x")), y: Number(attr(off, "y")), w: Number(attr(ext, "cx")), h: Number(attr(ext, "cy")) }
  return Object.values(g).every(Number.isFinite) ? g : undefined
}

function phOf(nv: XNode | undefined): { type?: string; idx?: string } | undefined {
  const ph = nv && child(nv, "p:nvPr") && child(child(nv, "p:nvPr")!, "p:ph")
  return ph ? { type: attr(ph, "type") ?? "body", idx: attr(ph, "idx") } : undefined
}

function walkShapes(nodes: XNode[], out: PShape[], inherit: (ph: { type?: string; idx?: string }) => PGeom | undefined): void {
  for (const node of nodes) {
    const tag = tagOf(node)
    if (tag === "p:sp") {
      const nv = child(node, "p:nvSpPr"), spPr = child(node, "p:spPr"), body = child(node, "p:txBody")
      const ph = phOf(nv)
      if (ph?.type && SKIP_PH.has(ph.type)) continue
      const paras = body ? kids(body).filter((k) => tagOf(k) === "a:p").map(paragraph) : []
      const geom = geomOf(spPr) ?? (ph ? inherit(ph) : undefined)
      const fill = color(spPr)
      if (paras.some((p) => p.text.trim()) || fill) out.push({ kind: "text", ph: ph?.type, geom, paras, fill, name: (nv && attr(child(nv, "p:cNvPr") ?? {}, "name")) || "" })
    } else if (tag === "p:graphicFrame") {
      const tbl = findAll(kids(node), "a:tbl")[0]
      if (!tbl) continue
      const rows = kids(tbl).filter((k) => tagOf(k) === "a:tr").map((tr) => kids(tr).filter((k) => tagOf(k) === "a:tc").map((tc) => {
        const body = child(tc, "a:txBody")
        return (body ? kids(body).filter((k) => tagOf(k) === "a:p").map((p) => paragraph(p).text) : []).join(" ").trim()
      }))
      const xfrm = child(node, "p:xfrm")
      const off = xfrm && child(xfrm, "a:off"), ext = xfrm && child(xfrm, "a:ext")
      out.push({ kind: "table", table: rows, paras: [], name: "table", geom: off && ext ? { x: Number(attr(off, "x")), y: Number(attr(off, "y")), w: Number(attr(ext, "cx")), h: Number(attr(ext, "cy")) } : undefined })
    } else if (tag === "p:pic") {
      const blip = findAll(kids(node), "a:blip")[0]
      out.push({ kind: "image", embed: blip && attr(blip, "r:embed"), geom: geomOf(child(node, "p:spPr")), paras: [], name: "picture" })
    } else if (tag === "p:grpSp") walkShapes(kids(node), out, inherit)
  }
}

function placeholderLookup(layoutXml: string | null): (ph: { type?: string; idx?: string }) => PGeom | undefined {
  if (!layoutXml) return () => undefined
  const shapes = findAll(parseOrdered(layoutXml, "layout"), "p:sp")
  return (ph) => {
    for (const sp of shapes) {
      const got = phOf(child(sp, "p:nvSpPr"))
      if (got && ((ph.idx && got.idx === ph.idx) || (!ph.idx && got.type === ph.type) || (ph.type === "ctrTitle" && got.type === "title"))) {
        const g = geomOf(child(sp, "p:spPr"))
        if (g) return g
      }
    }
    return undefined
  }
}

export async function readPptxModel(buffer: Uint8Array, options: { maxSlides?: number; images?: boolean } = {}): Promise<PptxModel> {
  const pkg = await openSafeZip(buffer)
  if (!pkg.names.includes("ppt/presentation.xml")) throw new OfficeError("Not a PowerPoint file (ppt/presentation.xml is missing)", "corrupt")
  const warnings: string[] = []
  const pres = parseOrdered(await pkg.readText("ppt/presentation.xml"), "presentation.xml")
  const sz = findAll(pres, "p:sldSz")[0]
  const width = Number(sz && attr(sz, "cx")) || 9144000, height = Number(sz && attr(sz, "cy")) || 5143500
  const rels = relsOf(await optional(pkg, "ppt/_rels/presentation.xml.rels"))
  const ids = findAll(pres, "p:sldId").map((n) => attr(n, "r:id") ?? "")
  const limit = options.maxSlides ?? OFFICE_LIMITS.previewSlides
  if (ids.length > limit) warnings.push(`Showing the first ${limit} of ${ids.length} slides`)
  const slides: PSlide[] = []
  for (const [i, rid] of ids.slice(0, limit).entries()) {
    const rel = rels.get(rid)
    if (!rel) continue
    const path = resolvePath("ppt/presentation.xml", rel.target)
    if (!pkg.names.includes(path)) continue
    const slideRels = relsOf(await optional(pkg, path.replace(/([^/]+)$/, "_rels/$1.rels")))
    let layoutXml: string | null = null, notes = ""
    for (const r of slideRels.values()) {
      const target = resolvePath(path, r.target)
      if (r.type.endsWith("/slideLayout") && pkg.names.includes(target)) layoutXml = await pkg.readText(target)
      if (r.type.endsWith("/notesSlide") && pkg.names.includes(target)) {
        const sps = findAll(parseOrdered(await pkg.readText(target), "notes"), "p:sp")
        notes = sps.filter((sp) => { const ph = phOf(child(sp, "p:nvSpPr")); return ph?.type === "body" }).flatMap((sp) => { const b = child(sp, "p:txBody"); return b ? kids(b).filter((k) => tagOf(k) === "a:p").map((p) => paragraph(p).text) : [] }).join("\n").trim()
      }
    }
    const tree = findAll(parseOrdered(await pkg.readText(path), path), "p:spTree")[0]
    const shapes: PShape[] = []
    if (tree) walkShapes(kids(tree), shapes, placeholderLookup(layoutXml))
    const images = new Map<string, { mime: string; data: Uint8Array }>()
    if (options.images) {
      for (const shape of shapes.filter((s) => s.kind === "image" && s.embed)) {
        const r = slideRels.get(shape.embed!)
        if (!r || r.external) continue
        const target = resolvePath(path, r.target)
        const mime = MIME[(target.split(".").pop() ?? "").toLowerCase()]
        if (!mime || !pkg.names.includes(target)) continue
        const data = await pkg.readBytes(target)
        if (data.length <= OFFICE_LIMITS.imageBytes) images.set(shape.embed!, { mime, data })
      }
    }
    slides.push({ index: i + 1, path, shapes, notes, images })
  }
  return { width, height, slides, warnings }
}

async function optional(pkg: SafeZip, name: string): Promise<string | null> {
  return pkg.names.includes(name) ? pkg.readText(name) : null
}
