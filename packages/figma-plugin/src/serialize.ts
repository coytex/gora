/**
 * One node of the Figma document as the REST API's node: the same field names, units and defaults-omitted habit, so Gora has one
 * importer for the REST response and for this file. Walks iteratively in chunks and yields to Figma so a big file does not freeze it.
 */
import { LIMITS } from "./protocol"
import { clean, convertEffect, convertPaints, convertReaction, diffStyle, typeStyleOf, type Any, type Rec } from "./convert"

export interface CompInfo { id: string; key: string; name: string; description: string; remote: boolean; componentSetId?: string; setName?: string; documentationLinks: Array<{ uri: string }> }

export interface Ctx {
  mixed: unknown
  images: Set<string>
  /** Every component (local or remote) the exported tree uses or contains, by node id. */
  components: Map<string, CompInfo>
  componentSets: Map<string, { id: string; key: string; name: string; description: string; remote: boolean }>
  /** Component node ids an instance points to that are not inside what was exported: their definitions are added after. */
  externalComponents: Map<string, Any>
  exportedIds: Set<string>
  styleIds: Set<string>
  skipped: Record<string, number>
  warnings: string[]
  nodes: number
  /** How many nodes this context may still read; outside components share the export's one budget. */
  nodeLimit: number
  truncated: boolean
  isCancelled: () => boolean
  tickCount: number
  onProgress?: (nodes: number) => void
}

export function newCtx(mixed: unknown, isCancelled: () => boolean = () => false): Ctx {
  return { mixed, images: new Set(), components: new Map(), componentSets: new Map(), externalComponents: new Map(), exportedIds: new Set(), styleIds: new Set(), skipped: {}, warnings: [], nodes: 0, nodeLimit: LIMITS.maxNodes, truncated: false, isCancelled, tickCount: 0 }
}

export const skip = (ctx: Ctx, why: string) => { ctx.skipped[why] = (ctx.skipped[why] ?? 0) + 1 }
const yieldToFigma = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

async function tick(ctx: Ctx): Promise<void> {
  ctx.nodes++
  if (++ctx.tickCount >= LIMITS.yieldEvery) {
    ctx.tickCount = 0
    ctx.onProgress?.(ctx.nodes)
    await yieldToFigma()
  }
}

const CONTAINERS = new Set(["FRAME", "GROUP", "COMPONENT", "COMPONENT_SET", "INSTANCE", "BOOLEAN_OPERATION", "SECTION"])
const FRAMELIKE = new Set(["FRAME", "COMPONENT", "COMPONENT_SET", "INSTANCE"])
const HAS_GEOMETRY = new Set(["VECTOR", "STAR", "POLYGON", "LINE", "ELLIPSE", "BOOLEAN_OPERATION", "RECTANGLE"])
const FIGJAM = new Set(["STICKY", "CONNECTOR", "SHAPE_WITH_TEXT", "CODE_BLOCK", "STAMP", "WIDGET", "EMBED", "LINK_UNFURL", "MEDIA", "TABLE", "WASHI_TAPE", "HIGHLIGHT"])

const VALUE_PROPS = ["blendMode", "layoutAlign", "layoutGrow", "layoutPositioning", "layoutSizingHorizontal", "layoutSizingVertical", "minWidth", "maxWidth", "minHeight", "maxHeight"] as const
const LAYOUT_PROPS = ["layoutMode", "layoutWrap", "primaryAxisSizingMode", "counterAxisSizingMode", "primaryAxisAlignItems", "counterAxisAlignItems", "counterAxisAlignContent", "paddingLeft", "paddingRight", "paddingTop", "paddingBottom", "itemSpacing", "counterAxisSpacing", "itemReverseZIndex", "strokesIncludedInLayout", "gridRowCount", "gridColumnCount", "gridRowGap", "gridColumnGap"] as const

function put(out: Rec, key: string, v: unknown, ctx: Ctx): void {
  if (v === undefined || v === null || v === ctx.mixed) return
  out[key] = clean(v)
}

function box(b: Any): Rec | undefined {
  return b && typeof b.x === "number" ? { x: clean(b.x), y: clean(b.y), width: clean(b.width), height: clean(b.height) } : undefined
}

function safe<T>(fn: () => T): T | undefined { try { return fn() } catch { return undefined } }

/** Style references of a node, as REST's `styles: {fill, stroke, effect, text, grid}`. */
function styleRefs(n: Any, ctx: Ctx): Rec | undefined {
  const map: Array<[string, string]> = [["fill", "fillStyleId"], ["stroke", "strokeStyleId"], ["effect", "effectStyleId"], ["text", "textStyleId"], ["grid", "gridStyleId"]]
  const out: Rec = {}
  for (const [k, prop] of map) {
    const id = safe(() => n[prop])
    if (typeof id === "string" && id) { out[k] = id; ctx.styleIds.add(id) }
  }
  return Object.keys(out).length ? out : undefined
}

function strokeFields(n: Any, out: Rec, ctx: Ctx): void {
  const strokes = safe(() => n.strokes)
  if (Array.isArray(strokes) && strokes.length) {
    out.strokes = convertPaints(strokes, ctx.images)
    put(out, "strokeWeight", safe(() => n.strokeWeight), ctx)
    put(out, "strokeAlign", safe(() => n.strokeAlign), ctx)
    put(out, "strokeCap", safe(() => n.strokeCap), ctx)
    put(out, "strokeJoin", safe(() => n.strokeJoin), ctx)
    const dash = safe(() => n.dashPattern)
    if (Array.isArray(dash) && dash.length) out.strokeDashes = dash
    const miter = safe(() => n.strokeMiterLimit)
    // REST wants the miter ANGLE in degrees; the plugin API has the miter LIMIT (the default 4 is about 28.96 degrees)
    if (typeof miter === "number" && miter >= 1 && miter !== 4) out.strokeMiterAngle = Math.round(((2 * Math.asin(1 / miter) * 180) / Math.PI) * 1000) / 1000
    const t = safe(() => n.strokeTopWeight)
    if (typeof t === "number") {
      const w = { top: t, right: n.strokeRightWeight, bottom: n.strokeBottomWeight, left: n.strokeLeftWeight }
      if (new Set([w.top, w.right, w.bottom, w.left]).size > 1) out.individualStrokeWeights = w
    }
  } else if (Array.isArray(strokes)) out.strokes = []
}

async function paintFields(n: Any, out: Rec, ctx: Ctx): Promise<void> {
  const fills = safe(() => n.fills)
  if (Array.isArray(fills)) out.fills = convertPaints(fills, ctx.images)
  strokeFields(n, out, ctx)
  const radius = safe(() => n.cornerRadius)
  if (typeof radius === "number" && radius) out.cornerRadius = radius
  else if (radius === ctx.mixed) out.rectangleCornerRadii = [n.topLeftRadius, n.topRightRadius, n.bottomRightRadius, n.bottomLeftRadius]
  put(out, "cornerSmoothing", safe(() => n.cornerSmoothing) || undefined, ctx)
}

function geometryFields(n: Any, out: Rec, ctx: Ctx): void {
  if (!HAS_GEOMETRY.has(n.type)) return
  const toPaths = (list: Any): Rec[] | undefined => Array.isArray(list) ? list.map((g: Any) => ({ path: g.data, windingRule: g.windingRule })) : undefined
  const fillG = toPaths(safe(() => n.fillGeometry)) ?? []
  const strokeG = toPaths(safe(() => n.strokeGeometry)) ?? []
  const size = JSON.stringify(fillG).length + JSON.stringify(strokeG).length
  if (size > LIMITS.maxPathBytesPerNode) {
    skip(ctx, "path data over the cap")
    ctx.warnings.push(`«${n.name}»: path data is ${Math.round(size / 1024)} KB, left out (the node keeps its box and fills)`)
    return
  }
  if (fillG.length) out.fillGeometry = fillG
  if (strokeG.length) out.strokeGeometry = strokeG
}

async function textFields(n: Any, out: Rec, ctx: Ctx): Promise<void> {
  const chars: string = n.characters ?? ""
  out.characters = chars
  let segs: Any[] = []
  try {
    segs = n.getStyledTextSegments(["fontName", "fontSize", "fontWeight", "textCase", "textDecoration", "letterSpacing", "lineHeight", "fills", "hyperlink", "paragraphIndent", "paragraphSpacing", "listSpacing", "openTypeFeatures"])
  } catch (e) {
    ctx.warnings.push(`«${n.name}»: text runs unreadable (${e instanceof Error ? e.message : "error"})`)
  }
  const base = segs.length ? typeStyleOf(segs[0], ctx.images) : {}
  const style: Rec = { ...base }
  const node = (k: string) => safe(() => n[k])
  const setIf = (k: string, v: unknown) => { if (v !== undefined && v !== ctx.mixed) style[k] = v }
  setIf("textAlignHorizontal", node("textAlignHorizontal"))
  setIf("textAlignVertical", node("textAlignVertical"))
  setIf("textAutoResize", node("textAutoResize"))
  setIf("textTruncation", node("textTruncation"))
  setIf("maxLines", node("maxLines") ?? undefined)
  setIf("hangingPunctuation", node("hangingPunctuation") || undefined)
  setIf("hangingList", node("hangingList") || undefined)
  out.style = style
  if (Array.isArray(base.fills)) out.fills = base.fills
  const overrides: number[] = new Array(chars.length).fill(0)
  const table: Record<string, Rec> = {}
  const seen = new Map<string, number>()
  if (segs.length > 1) {
    for (const seg of segs.slice(1)) {
      const diff = diffStyle(base, typeStyleOf(seg, ctx.images))
      if (!Object.keys(diff).length) continue
      const key = JSON.stringify(diff)
      let id = seen.get(key)
      if (!id) { id = seen.size + 1; seen.set(key, id); table[String(id)] = diff }
      for (let i = seg.start; i < seg.end && i < overrides.length; i++) overrides[i] = id
    }
  }
  if (seen.size) {
    out.characterStyleOverrides = overrides
    out.styleOverrideTable = table
  } else out.characterStyleOverrides = []
  // lists and indentation, one entry per line
  try {
    const lineTypes: string[] = [], lineIndentations: number[] = []
    let start = 0
    let any = false
    for (const line of chars.split("\n")) {
      const end = start + line.length
      const probe = line.length ? [start, Math.min(start + 1, end)] : [Math.max(0, start - 1), start]
      const o = line.length ? n.getRangeListOptions(probe[0], probe[1]) : { type: "NONE" }
      const type = o && o !== ctx.mixed && o.type ? o.type : "NONE"
      const ind = line.length ? n.getRangeIndentation(probe[0], probe[1]) : 0
      lineTypes.push(type)
      lineIndentations.push(typeof ind === "number" ? ind : 0)
      if (type !== "NONE" || (typeof ind === "number" && ind)) any = true
      start = end + 1
    }
    if (any) { out.lineTypes = lineTypes; out.lineIndentations = lineIndentations }
  } catch { /* the lists are an extra */ }
}

function noteComponent(c: Any, ctx: Ctx): CompInfo {
  const known = ctx.components.get(c.id)
  if (known) return known
  const set = c.parent && c.parent.type === "COMPONENT_SET" ? c.parent : null
  const info: CompInfo = {
    id: c.id, key: safe(() => c.key) ?? "", name: c.name, description: safe(() => c.description) ?? "", remote: !!safe(() => c.remote),
    ...(set ? { componentSetId: set.id, setName: set.name } : {}),
    documentationLinks: (safe(() => c.documentationLinks) ?? []).map((l: Any) => ({ uri: l.uri })),
  }
  ctx.components.set(c.id, info)
  if (set && !ctx.componentSets.has(set.id)) ctx.componentSets.set(set.id, { id: set.id, key: safe(() => set.key) ?? "", name: set.name, description: safe(() => set.description) ?? "", remote: !!safe(() => set.remote) })
  return info
}

/** `node` as a REST node, children included. Returns null for what Gora does not take (FigJam objects, widgets). */
export async function serializeNode(n: Any, ctx: Ctx, depth = 0): Promise<Rec | null> {
  if (ctx.isCancelled()) return null
  if (FIGJAM.has(n.type)) { skip(ctx, `FigJam object ${n.type}`); return null }
  if (ctx.nodes >= ctx.nodeLimit) {
    if (!ctx.truncated) { ctx.truncated = true; ctx.warnings.push(`More than ${LIMITS.maxNodes} nodes: the export stops there. Export part of the file (a selection or one page).`) }
    return null
  }
  await tick(ctx)
  ctx.exportedIds.add(n.id)
  const out: Rec = { id: n.id, name: n.name, type: n.type }
  if (n.visible === false) out.visible = false
  if (n.locked === true) out.locked = true

  if (n.type === "COMPONENT") noteComponent(n, ctx)
  if (n.type === "COMPONENT_SET") {
    if (!ctx.componentSets.has(n.id)) ctx.componentSets.set(n.id, { id: n.id, key: safe(() => n.key) ?? "", name: n.name, description: safe(() => n.description) ?? "", remote: !!safe(() => n.remote) })
  }

  for (const k of VALUE_PROPS) {
    const v = safe(() => n[k])
    if (v === undefined || v === null || v === ctx.mixed) continue
    if (k === "blendMode" && v === "PASS_THROUGH" && n.type !== "GROUP" && !CONTAINERS.has(n.type)) { out.blendMode = v; continue }
    if (k === "layoutAlign" && v === "INHERIT") continue
    if (k === "layoutGrow" && v === 0) continue
    if (k === "layoutPositioning" && v === "AUTO") continue
    out[k] = clean(v)
  }
  if (typeof n.opacity === "number" && n.opacity !== 1) out.opacity = clean(n.opacity)
  if (n.isMask === true) { out.isMask = true; put(out, "maskType", safe(() => n.maskType), ctx) }
  const bb = box(safe(() => n.absoluteBoundingBox)); if (bb) out.absoluteBoundingBox = bb
  const rb = box(safe(() => n.absoluteRenderBounds)); if (rb) out.absoluteRenderBounds = rb
  const rt = safe(() => n.relativeTransform); if (rt) out.relativeTransform = rt.map((r: number[]) => r.map((v) => clean(v)))
  if (typeof n.width === "number") out.size = { x: clean(n.width), y: clean(n.height) }
  const constraints = safe(() => n.constraints); if (constraints && constraints !== ctx.mixed) out.constraints = { horizontal: constraints.horizontal, vertical: constraints.vertical }
  const effects = safe(() => n.effects); if (Array.isArray(effects) && effects.length) out.effects = effects.map(convertEffect)
  const exp = safe(() => n.exportSettings); if (Array.isArray(exp) && exp.length) out.exportSettings = exp.map((e: Any) => ({ suffix: e.suffix, format: e.format, constraint: e.constraint }))
  const dev = safe(() => n.devStatus); if (dev) out.devStatus = { type: dev.type, ...(dev.description ? { description: dev.description } : {}) }
  const bv = safe(() => n.boundVariables); if (bv && Object.keys(bv).length) out.boundVariables = bv
  const ev = safe(() => n.explicitVariableModes); if (ev && Object.keys(ev).length) out.explicitVariableModes = ev
  const refs = safe(() => n.componentPropertyReferences); if (refs && Object.keys(refs).length) out.componentPropertyReferences = refs
  const st = styleRefs(n, ctx); if (st) out.styles = st
  const reactions = safe(() => n.reactions)
  if (Array.isArray(reactions) && reactions.length) out.interactions = reactions.map(convertReaction).filter(Boolean)

  if (n.type !== "TEXT" && n.type !== "SLICE" && n.type !== "GROUP") await paintFields(n, out, ctx)
  else if (n.type === "TEXT") { await textFields(n, out, ctx); strokeFields(n, out, ctx) }
  else if (n.type === "GROUP") { /* a group has no paint of its own */ }
  geometryFields(n, out, ctx)

  if (n.type === "ELLIPSE") { const a = safe(() => n.arcData); if (a && (a.startingAngle !== 0 || a.endingAngle !== Math.PI * 2 || a.innerRadius)) out.arcData = { startingAngle: a.startingAngle, endingAngle: a.endingAngle, innerRadius: a.innerRadius } }
  if (n.type === "BOOLEAN_OPERATION") out.booleanOperation = n.booleanOperation
  if (n.type === "STAR") { put(out, "pointCount", n.pointCount, ctx); put(out, "innerRadius", n.innerRadius, ctx) }
  if (n.type === "POLYGON") put(out, "pointCount", n.pointCount, ctx)

  if (FRAMELIKE.has(n.type) || n.type === "SECTION") {
    if (n.type !== "SECTION") out.clipsContent = n.clipsContent !== false
    if (n.type === "SECTION" && n.sectionContentsHidden) out.sectionContentsHidden = true
    if (FRAMELIKE.has(n.type)) {
      const mode = safe(() => n.layoutMode)
      if (mode && mode !== "NONE") for (const k of LAYOUT_PROPS) { const v = safe(() => n[k]); if (v !== undefined && v !== null && v !== ctx.mixed && v !== false) out[k] = clean(v) }
      const grids = safe(() => n.layoutGrids); if (Array.isArray(grids) && grids.length) out.layoutGrids = grids.map((g: Any) => ({ ...g, ...(g.color ? { color: { r: g.color.r, g: g.color.g, b: g.color.b, a: g.color.a ?? 1 } } : {}) }))
      const ov = safe(() => n.overflowDirection); if (ov && ov !== "NONE") out.overflowDirection = ov
      const fixed = safe(() => n.numberOfFixedChildren); if (fixed) out.numberOfFixedChildren = fixed
    }
  }

  if (n.type === "COMPONENT_SET" || (n.type === "COMPONENT" && !(n.parent && n.parent.type === "COMPONENT_SET"))) {
    const defs = safe(() => n.componentPropertyDefinitions); if (defs && Object.keys(defs).length) out.componentPropertyDefinitions = defs
  }
  if (n.type === "INSTANCE") {
    const main = await (async () => { try { return await n.getMainComponentAsync() } catch { return null } })()
    if (main) {
      out.componentId = main.id
      noteComponent(main, ctx)
      ctx.externalComponents.set(main.id, main)
    } else { skip(ctx, "instance without a main component"); }
    const props = safe(() => n.componentProperties); if (props && Object.keys(props).length) out.componentProperties = props
    if (n.isExposedInstance) out.isExposedInstance = true
    const exposed = safe(() => n.exposedInstances); if (Array.isArray(exposed) && exposed.length) out.exposedInstances = exposed.map((e: Any) => e.id)
    const overrides = safe(() => n.overrides); if (Array.isArray(overrides) && overrides.length) out.overrides = overrides.map((o: Any) => ({ id: o.id, overriddenFields: o.overriddenFields }))
  }

  if (CONTAINERS.has(n.type) && Array.isArray(n.children)) {
    const kids: Rec[] = []
    for (const child of n.children) {
      const k = await serializeNode(child, ctx, depth + 1)
      if (k) kids.push(k)
    }
    out.children = kids
  }
  return out
}
