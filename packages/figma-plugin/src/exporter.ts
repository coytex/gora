/**
 * The whole export: pages (or a selection) as a REST `GET /v1/files/:key` body, plus what REST cannot give on a plan below
 * Enterprise under `gora`: local variables with their modes, style definitions, the definitions of components the tree uses
 * but does not contain, every image fill as bytes, and (optionally) a PNG of each top-level frame.
 */
import { B64_MARK, FORMAT, FORMAT_VERSION, LIMITS, type Counts, type ExportOptions, type ExportSummary, type Phase } from "./protocol"
import { convertEffect, convertPaints, rgba, sniffMime, typeStyleOf, type Any, type Rec } from "./convert"
import { newCtx, serializeNode, skip, type Ctx } from "./serialize"

export interface ExportedImage { hash: string; mime: string; ext: string; bytes: Uint8Array; width?: number; height?: number }
export interface ExportedRender { id: string; name: string; bytes: Uint8Array; width: number; height: number }
export interface ExportResult { doc: Rec; images: ExportedImage[]; renders: ExportedRender[]; summary: ExportSummary }
export interface Progress { (phase: Phase, done: number, total: number): void }

const yieldToFigma = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
const FRAME_TYPES = new Set(["FRAME", "COMPONENT", "COMPONENT_SET"])

/** The nodes an export of `scope` starts from, grouped by page. */
export async function scopePages(figma: PluginAPI, scope: ExportOptions["scope"]): Promise<Array<{ page: PageNode; nodes: readonly SceneNode[] }>> {
  if (scope === "selection") {
    const page = figma.currentPage
    return [{ page, nodes: page.selection }]
  }
  if (scope === "page") return [{ page: figma.currentPage, nodes: figma.currentPage.children }]
  await figma.loadAllPagesAsync()
  return figma.root.children.map((page) => ({ page, nodes: page.children }))
}

function variableToRest(v: Any): Rec {
  const values: Rec = {}
  for (const [mode, val] of Object.entries(v.valuesByMode ?? {})) {
    const x = val as Any
    values[mode] = x && typeof x === "object" && "r" in x && "g" in x ? rgba(x) : x
  }
  return {
    id: v.id, name: v.name, key: v.key, variableCollectionId: v.variableCollectionId, resolvedType: v.resolvedType, valuesByMode: values,
    remote: !!v.remote, description: v.description ?? "", hiddenFromPublishing: !!v.hiddenFromPublishing, scopes: v.scopes ?? ["ALL_SCOPES"], codeSyntax: v.codeSyntax ?? {},
  }
}

export async function readVariables(figma: PluginAPI): Promise<{ variableCollections: Rec; variables: Rec; count: number }> {
  const variableCollections: Rec = {}, variables: Rec = {}
  try {
    const cols = await figma.variables.getLocalVariableCollectionsAsync()
    const vars = await figma.variables.getLocalVariablesAsync()
    for (const c of cols as Any[]) variableCollections[c.id] = { id: c.id, name: c.name, key: c.key, modes: c.modes.map((m: Any) => ({ modeId: m.modeId, name: m.name })), defaultModeId: c.defaultModeId, remote: !!c.remote, hiddenFromPublishing: !!c.hiddenFromPublishing, variableIds: [...c.variableIds] }
    for (const v of vars as Any[]) variables[v.id] = variableToRest(v)
  } catch { /* a file without variables, or an API that refuses */ }
  return { variableCollections, variables, count: Object.keys(variables).length }
}

async function styleDefinition(figma: PluginAPI, id: string, images: Set<string>): Promise<{ ref: Rec; def: Rec } | null> {
  const s = (await figma.getStyleByIdAsync(id)) as Any
  if (!s) return null
  const base = { key: s.key, name: s.name, styleType: s.type, description: s.description ?? "", remote: !!s.remote }
  const def: Rec = { ...base }
  if (s.type === "PAINT") { def.styleType = "FILL"; def.fills = convertPaints(s.paints, images) }
  else if (s.type === "TEXT") def.style = typeStyleOf({ fontName: s.fontName, fontSize: s.fontSize, textCase: s.textCase, textDecoration: s.textDecoration, letterSpacing: s.letterSpacing, lineHeight: s.lineHeight, paragraphIndent: s.paragraphIndent, paragraphSpacing: s.paragraphSpacing, listSpacing: s.listSpacing })
  else if (s.type === "EFFECT") def.effects = (s.effects ?? []).map(convertEffect)
  else if (s.type === "GRID") def.layoutGrids = s.layoutGrids
  return { ref: { key: s.key, name: s.name, styleType: def.styleType, description: base.description, remote: base.remote }, def }
}

/** Counts for the UI (and the cap check): one pass over the scope, yielding to Figma. */
export async function countScope(figma: PluginAPI, scope: ExportOptions["scope"], cancelled: () => boolean = () => false): Promise<Counts> {
  const pages = await scopePages(figma, scope)
  const hashes = new Set<string>()
  const counts: Counts = { nodes: 0, frames: 0, components: 0, images: 0, variables: 0, truncated: false }
  let step = 0
  const stack: Array<{ n: Any; top: boolean }> = []
  for (const p of pages) for (const n of p.nodes) stack.push({ n, top: true })
  while (stack.length) {
    if (cancelled()) break
    const { n, top } = stack.pop() as { n: Any; top: boolean }
    counts.nodes++
    if (counts.nodes > LIMITS.maxNodes) { counts.truncated = true; break }
    if (top && (n.type === "FRAME" || n.type === "COMPONENT" || n.type === "COMPONENT_SET")) counts.frames++
    if (n.type === "COMPONENT" || n.type === "COMPONENT_SET") counts.components++
    try { const f = n.fills; if (Array.isArray(f)) for (const p of f) if (p.type === "IMAGE" && p.imageHash) hashes.add(p.imageHash) } catch { /* no fills */ }
    if (Array.isArray(n.children)) for (const c of n.children) stack.push({ n: c, top: top && n.type === "SECTION" })
    if (++step % LIMITS.yieldEvery === 0) await yieldToFigma()
  }
  counts.images = hashes.size
  try { counts.variables = (await figma.variables.getLocalVariablesAsync()).length } catch { counts.variables = 0 }
  return counts
}

export async function runExport(figma: PluginAPI, options: ExportOptions, progress: Progress, runner: { cancelled: boolean } = { cancelled: false }): Promise<ExportResult> {
  const stopped = () => runner.cancelled
  const ctx = newCtx(figma.mixed, stopped)

  progress("variables", 0, 1)
  const vars = await readVariables(figma)
  progress("variables", 1, 1)

  const pages = await scopePages(figma, options.scope)
  ctx.onProgress = (n) => progress("nodes", n, 0)
  const canvases: Rec[] = []
  const topFrames: Any[] = []
  for (const { page, nodes } of pages) {
    const children: Rec[] = []
    for (const n of nodes) {
      const r = await serializeNode(n, ctx)
      if (r) children.push(r)
      if (FRAME_TYPES.has(n.type)) topFrames.push(n)
      if (n.type === "SECTION") for (const c of (n as SectionNode).children) if (FRAME_TYPES.has(c.type)) topFrames.push(c)
    }
    const bg = (page.backgrounds as readonly Any[] | undefined)?.find((b) => b.type === "SOLID")
    const canvas: Rec = { id: page.id, name: page.name, type: "CANVAS", children, backgroundColor: bg ? rgba(bg.color, bg.opacity ?? 1) : { r: 0.96, g: 0.96, b: 0.96, a: 1 }, flowStartingPoints: page.flowStartingPoints.map((f) => ({ nodeId: f.nodeId, name: f.name })) }
    const dev = (page as Any).prototypeDevice; if (dev) canvas.prototypeDevice = dev
    canvases.push(canvas)
  }
  progress("nodes", ctx.nodes, ctx.nodes)

  // Components the tree uses but does not contain. An outside component can itself use other outside components, so go until nothing new
  // turns up. One node budget is shared with the main walk.
  const usedComponents: Rec = {}
  const pending = (from: Map<string, Any>) => [...from.entries()].filter(([id]) => !ctx.exportedIds.has(id) && !(id in usedComponents))
  let queue = pending(ctx.externalComponents)
  let ci = 0
  progress("components", 0, queue.length)
  outer: while (queue.length) {
    const next = new Map<string, Any>()
    for (const [at, [id, main]] of queue.entries()) {
      if (ctx.exportedIds.has(id) || id in usedComponents) continue
      if (ci >= LIMITS.maxUsedComponents) { ctx.warnings.push(`More than ${LIMITS.maxUsedComponents} outside components: the rest keep only their instances' content`); break outer }
      if (ctx.nodes >= ctx.nodeLimit) { ctx.truncated = true; ctx.warnings.push("The node cap is reached: the rest of the outside components are left out"); break outer }
      const own = newCtx(figma.mixed, stopped); own.exportedIds = ctx.exportedIds; own.components = ctx.components; own.componentSets = ctx.componentSets
      own.nodeLimit = ctx.nodeLimit - ctx.nodes
      const node = await serializeNode(main, own)
      ctx.nodes += own.nodes
      for (const w of own.warnings) if (!ctx.warnings.includes(w)) ctx.warnings.push(w)
      for (const [why, n] of Object.entries(own.skipped)) ctx.skipped[why] = (ctx.skipped[why] ?? 0) + n
      if (own.truncated) ctx.truncated = true
      if (node) {
        usedComponents[id] = node
        for (const h of own.images) ctx.images.add(h)
        for (const sid of own.styleIds) ctx.styleIds.add(sid)
        for (const [k, v] of pending(own.externalComponents)) if (!next.has(k)) next.set(k, v)
      }
      progress("components", ++ci, ci + next.size + (queue.length - at - 1))
      if (stopped()) break outer
    }
    queue = pending(next)
  }

  // styles
  const styles: Rec = {}, styleDefinitions: Rec = {}
  progress("styles", 0, ctx.styleIds.size)
  let si = 0
  for (const id of ctx.styleIds) {
    try { const s = await styleDefinition(figma, id, ctx.images); if (s) { styles[id] = s.ref; styleDefinitions[id] = s.def } } catch { skip(ctx, "style unreadable") }
    progress("styles", ++si, ctx.styleIds.size)
  }

  // images
  const images: ExportedImage[] = []
  const imageMeta: Rec = {}
  let imageBytes = 0
  const hashes = [...ctx.images]
  progress("images", 0, hashes.length)
  for (const [i, hash] of hashes.entries()) {
    if (stopped()) break
    try {
      const img = figma.getImageByHash(hash)
      if (!img) { skip(ctx, "image missing"); continue }
      const bytes = await img.getBytesAsync()
      if (bytes.length > LIMITS.maxImageBytes || imageBytes + bytes.length > LIMITS.maxImagesTotalBytes) {
        skip(ctx, "image over the size cap")
        ctx.warnings.push(`Image ${hash.slice(0, 8)} (${Math.round(bytes.length / 1048576)} MB) was not included: over the size cap`)
        continue
      }
      let size: { width: number; height: number } | undefined
      try { size = await img.getSizeAsync() } catch { /* the size is an extra */ }
      const { mime, ext } = sniffMime(bytes)
      imageBytes += bytes.length
      images.push({ hash, mime, ext, bytes, ...(size ?? {}) })
      imageMeta[hash] = { mimeType: mime, size: bytes.length, ...(size ?? {}), base64: `${B64_MARK}img:${hash}` }
    } catch (e) { skip(ctx, "image unreadable"); ctx.warnings.push(`Image ${hash.slice(0, 8)}: ${e instanceof Error ? e.message : "unreadable"}`) }
    progress("images", i + 1, hashes.length)
    await yieldToFigma()
  }

  // renders of top-level frames, the reference for the fidelity check
  const renders: ExportedRender[] = []
  const renderMeta: Rec = {}
  if (options.renders) {
    const list = topFrames.slice(0, LIMITS.maxRenders)
    if (topFrames.length > list.length) ctx.warnings.push(`PNG renders for the first ${LIMITS.maxRenders} of ${topFrames.length} frames`)
    let total = 0
    progress("renders", 0, list.length)
    for (const [i, f] of list.entries()) {
      if (stopped()) break
      try {
        if (f.width > LIMITS.maxRenderSide || f.height > LIMITS.maxRenderSide) { skip(ctx, "render over the side cap"); continue }
        const bytes: Uint8Array = await f.exportAsync({ format: "PNG", constraint: { type: "SCALE", value: 1 } })
        if (total + bytes.length > LIMITS.maxRendersTotalBytes) { skip(ctx, "render over the size cap"); break }
        total += bytes.length
        renders.push({ id: f.id, name: f.name, bytes, width: f.width, height: f.height })
        renderMeta[f.id] = { name: f.name, scale: 1, width: f.width, height: f.height, mimeType: "image/png", size: bytes.length, base64: `${B64_MARK}render:${f.id}` }
      } catch (e) { skip(ctx, "render failed"); ctx.warnings.push(`Render «${f.name}»: ${e instanceof Error ? e.message : "failed"}`) }
      progress("renders", i + 1, list.length)
      await yieldToFigma()
    }
  }

  // the REST maps of components and component sets
  const components: Rec = {}, componentSets: Rec = {}
  for (const c of ctx.components.values()) components[c.id] = { key: c.key, name: c.name, description: c.description, remote: c.remote, ...(c.componentSetId ? { componentSetId: c.componentSetId } : {}), documentationLinks: c.documentationLinks }
  for (const s of ctx.componentSets.values()) componentSets[s.id] = { key: s.key, name: s.name, description: s.description, remote: s.remote }

  const counts = await countFromCtx(ctx, vars.count, images.length, canvases)
  const summary: ExportSummary = { counts, images: images.length, imageBytes, renders: renders.length, skipped: ctx.skipped, warnings: ctx.warnings, truncated: ctx.truncated }
  progress("pack", 1, 1)
  const doc: Rec = {
    name: figma.root.name,
    role: "owner",
    lastModified: new Date().toISOString(),
    editorType: "figma",
    version: "plugin",
    schemaVersion: 0,
    document: { id: figma.root.id, name: figma.root.name, type: "DOCUMENT", children: canvases },
    components,
    componentSets,
    styles,
    gora: {
      format: FORMAT,
      formatVersion: FORMAT_VERSION,
      plugin: { name: "Gora Export", version: "0.1.0" },
      exportedAt: new Date().toISOString(),
      scope: options.scope,
      fileKey: (figma as Any).fileKey ?? null,
      variables: { variableCollections: vars.variableCollections, variables: vars.variables },
      styleDefinitions,
      usedComponents,
      images: imageMeta,
      renders: renderMeta,
      report: summary,
    },
  }
  return { doc, images, renders, summary }
}

function countFromCtx(ctx: Ctx, variables: number, images: number, canvases: Rec[]): Counts {
  let frames = 0
  for (const c of canvases) for (const k of (c.children as Rec[])) {
    if (FRAME_TYPES.has(k.type as string)) frames++
    else if (k.type === "SECTION") for (const kk of (k.children as Rec[] | undefined) ?? []) if (FRAME_TYPES.has(kk.type as string)) frames++
  }
  const components = [...ctx.components.values()].length
  return { nodes: ctx.nodes, frames, components, images: Math.max(images, ctx.images.size), variables, truncated: ctx.truncated }
}
