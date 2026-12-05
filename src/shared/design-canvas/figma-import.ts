/**
 * Figma file JSON (the REST shape of `@figma/rest-api-spec`) to a Gora document. A pure function: no network, no disk, no token.
 *
 * pages become pages, top-level frames (also those inside sections) become boards, components stay components, an instance keeps its
 * `componentId` and a map of `overrides` (the expanded children Figma returns are diffed against the component), variables and fill
 * styles become the variable collections, prototype interactions are kept verbatim (see `projectInteractions`), images become
 * placeholders `fig:<hash>` until they are downloaded, fonts are listed. Every field Gora does not know is kept in `ext`; a field
 * with a value that does not fit goes to `ext` too, with a line in the report: nothing is lost silently.
 */
import type { FigmaNodesAsFile, FigmaVariablesMeta } from "./figma-source"
import { CANVAS_LIMITS, parseField, slugOf } from "./format"
import { translit } from "./translit"
import { affineInv, affineMul, decomposeTransform, parseTransform, type Flip } from "./transform"
import { FIELD_ORDER, FIELD_SCHEMAS, NODE_TYPES, type Board, type CanvasDocument, type CanvasNode, type FieldName, type Interaction, type NodeType, type PageInfo, type VariableCollection, type VariablesFile, emptyDocument, normalizeColor } from "./model"

// The REST nodes are read loosely: the file may carry fields newer than the types.
type FNode = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
export interface FigmaFileLike { name?: string; version?: string; document: FNode; components?: Record<string, FNode>; componentSets?: Record<string, FNode>; styles?: Record<string, FNode> }

export interface ImportOptions {
  /** Local variables of the file (Enterprise only), from `getVariables`. */
  variables?: FigmaVariablesMeta | null
  fileKey?: string
  importedAt?: string
  /** Limit the import to these top-level node ids (a link with `node-id`, or a chosen set). */
  only?: string[]
}
export interface ImportReport {
  boards: number
  nodes: number
  /** Fields kept in `ext` because Gora does not model them (a count per field name). */
  extFields: Record<string, number>
  /** Known fields whose value did not fit the model: moved to `ext`. */
  issues: Array<{ node: string; field: string; message: string }>
  /** `fig:<hash>` image refs the document uses: download them (phase 3) and call `rewriteImageRefs`. */
  imageRefs: string[]
  /** Font families used, with what the embedded set can draw. */
  fonts: { used: string[]; embedded: string[]; substituted: string[] }
  unsupported: Array<{ node: string; type: string }>
  instances: { total: number; resolved: number; external: number }
  truncated: string[]
}
export interface ImportResult { doc: CanvasDocument; report: ImportReport }

const EMBEDDED_FONTS = ["PT Sans"]
/** Frames nested deeper than this are not read (the stack of the importer, and of every drawing of the board, is finite). */
const MAX_IMPORT_DEPTH = 200
const TYPE_SET = new Set<string>(NODE_TYPES)
/** Figma fields that are derived or handled by name below: never copied as they are. */
const HANDLED = new Set(["id", "name", "type", "children", "relativeTransform", "size", "absoluteBoundingBox", "absoluteRenderBounds", "rotation", "blendMode", "interactions", "reactions", "transitionNodeID", "transitionDuration", "transitionEasing", "overrides", "boundVariables", "styles", "componentId", "componentProperties", "visible", "locked", "opacity"])
const STRIP_PAINT = (p: Record<string, any>): Record<string, any> => { // eslint-disable-line @typescript-eslint/no-explicit-any
  const out: Record<string, any> = { ...p } // eslint-disable-line @typescript-eslint/no-explicit-any
  if (out.visible === true) delete out.visible
  if (out.opacity === 1) delete out.opacity
  if (out.blendMode === "NORMAL") delete out.blendMode
  return out
}

/** A variable name Gora can write as `$name`: ASCII only (Cyrillic is transliterated, so «Фон/Основной» stays distinct from «Текст/Основной»). */
const sanitizeName = (s: string): string => translit(s.trim()).replace(/[^A-Za-z0-9_./-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 78) || "var"
/** A unique name among `used` (the first match wins when a name is looked up, so two variables must never share one). */
function uniqueName(base: string, used: Set<string>): string {
  let name = base
  for (let k = 2; used.has(name); k++) name = `${base.slice(0, 74)}-${k}`
  used.add(name)
  return name
}
const rad2deg = (r: number): number => (r * 180) / Math.PI
const hexOf = (c: unknown): string | null => { const v = normalizeColor(c); return typeof v === "string" && v.startsWith("#") ? v : null }

interface Ctx {
  report: ImportReport
  varNameById: Map<string, string>
  styleVars: Map<string, string>
  stylesCollection: VariableCollection
  components: Map<string, FNode>
  fileComponents: Record<string, FNode>
  fonts: Set<string>
  seenIds: Set<string>
  boardNodes: number
}

export function importFigmaFile(file: FigmaFileLike | FigmaNodesAsFile, options: ImportOptions = {}): ImportResult {
  const f = file as FigmaFileLike
  const doc = emptyDocument()
  const report: ImportReport = { boards: 0, nodes: 0, extFields: {}, issues: [], imageRefs: [], fonts: { used: [], embedded: [], substituted: [] }, unsupported: [], instances: { total: 0, resolved: 0, external: 0 }, truncated: [] }
  const vars = convertVariables(options.variables ?? null)
  doc.variables = vars.file
  const stylesCollection: VariableCollection = { id: "figma:styles", name: "Styles", defaultModeId: "default", modes: [{ modeId: "default", name: "Default" }], variables: [] }
  const ctx: Ctx = { report, varNameById: vars.nameById, styleVars: new Map(), stylesCollection, components: new Map(), fileComponents: f.components ?? {}, fonts: new Set(), seenIds: new Set(), boardNodes: 0 }
  collectComponents(f.document, ctx.components)
  doc.index.source = { fileKey: options.fileKey ?? "", ...(f.name ? { name: f.name } : {}), ...(f.version ? { version: f.version } : {}), ...(options.importedAt ? { importedAt: options.importedAt } : {}) }
  for (const [id, c] of Object.entries(f.components ?? {})) doc.components[id] = { name: String(c.name ?? id), ...(c.key ? { key: String(c.key) } : {}), ...(c.description ? { description: String(c.description) } : {}), ...(c.componentSetId ? { componentSetId: String(c.componentSetId) } : {}) }
  for (const [id, c] of Object.entries(f.componentSets ?? {})) doc.components[id] = { name: String(c.name ?? id), ...(c.key ? { key: String(c.key) } : {}), ...(c.description ? { description: String(c.description) } : {}) }
  for (const [id, s] of Object.entries(f.styles ?? {})) {
    const t = s.styleType
    if (t === "FILL" || t === "TEXT" || t === "EFFECT" || t === "GRID") doc.styles[id] = { name: String(s.name ?? id), styleType: t, ...(s.key ? { key: String(s.key) } : {}), ...(s.description ? { description: String(s.description) } : {}) }
  }
  const pageDirs = new Set<string>()
  const pages = f.document.type === "CANVAS" ? [f.document] : (Array.isArray(f.document.children) ? f.document.children : []).filter((c: FNode) => c && c.type === "CANVAS")
  const only = options.only && options.only.length ? new Set(options.only) : null
  for (const page of pages) {
    let dir = slugOf(String(page.name ?? "page"))
    for (let k = 2; pageDirs.has(dir); k++) dir = `${slugOf(String(page.name ?? "page"))}-${k}`
    pageDirs.add(dir)
    const info: PageInfo = { id: String(page.id), name: String(page.name ?? "Page"), dir }
    const bg = page.backgroundColor ? hexOf(page.backgroundColor) : null
    if (bg) info.backgroundColor = bg
    if (Array.isArray(page.flowStartingPoints) && page.flowStartingPoints.length) info.flowStartingPoints = page.flowStartingPoints.map((p: FNode) => ({ nodeId: String(p.nodeId), name: String(p.name ?? "") }))
    if (page.prototypeDevice && typeof page.prototypeDevice === "object") info.prototypeDevice = page.prototypeDevice
    doc.index.pages.push(info)
    const top = (Array.isArray(page.children) ? page.children : []) as FNode[]
    const consider = (n: FNode, section?: string): void => {
      if (!n || typeof n !== "object") return
      if (n.type === "SECTION") { for (const c of Array.isArray(n.children) ? n.children : []) consider(c, String(n.name ?? "")); return }
      if (only && !only.has(String(n.id))) return
      if (doc.boards.length >= CANVAS_LIMITS.boards) { if (!report.truncated.includes("boards")) report.truncated.push("boards"); return }
      const board = convertBoard(n, info, ctx, section)
      if (board) doc.boards.push(board)
    }
    for (const n of top) consider(n)
  }
  if (stylesCollection.variables.length) doc.variables.collections.push(stylesCollection)
  report.boards = doc.boards.length
  report.nodes = doc.boards.reduce((a, b) => a + b.nodes.length, 0)
  const used = [...ctx.fonts].sort()
  report.fonts = { used, embedded: used.filter((u) => EMBEDDED_FONTS.includes(u)), substituted: used.filter((u) => !EMBEDDED_FONTS.includes(u)) }
  report.imageRefs = [...new Set(report.imageRefs)].sort()
  return { doc, report }
}

function collectComponents(n: FNode, out: Map<string, FNode>, depth = 0): void {
  if (typeof n !== "object" || n === null || depth > MAX_IMPORT_DEPTH) return
  if (n.type === "COMPONENT") out.set(String(n.id), n)
  if (Array.isArray(n.children)) for (const c of n.children) collectComponents(c, out, depth + 1)
}

// ---- variables ----
function convertVariables(meta: FigmaVariablesMeta | null): { file: VariablesFile; nameById: Map<string, string> } {
  const nameById = new Map<string, string>()
  const file: VariablesFile = { collections: [] }
  if (!meta) return { file, nameById }
  const used = new Set<string>()
  for (const v of Object.values(meta.variables)) nameById.set(v.id, uniqueName(sanitizeName(v.name), used))
  for (const c of Object.values(meta.variableCollections)) {
    const defs: VariableCollection["variables"] = []
    for (const v of Object.values(meta.variables)) {
      if (v.variableCollectionId !== c.id) continue
      const values: Record<string, string | number | boolean> = {}
      for (const [mode, raw] of Object.entries(v.valuesByMode)) {
        if (typeof raw === "object" && raw !== null && (raw as FNode).type === "VARIABLE_ALIAS") { const nm = nameById.get(String((raw as FNode).id)); if (nm) values[mode] = `$${nm}`; continue }
        if (v.resolvedType === "COLOR") { const h = hexOf(raw); if (h) values[mode] = h } else if (typeof raw === "number" || typeof raw === "string" || typeof raw === "boolean") values[mode] = raw
      }
      defs.push({ id: v.id, name: nameById.get(v.id)!, type: v.resolvedType, values })
    }
    file.collections.push({ id: c.id, name: c.name, modes: c.modes.map((m) => ({ modeId: m.modeId, name: m.name })), defaultModeId: c.defaultModeId, variables: defs })
  }
  return { file, nameById }
}

// ---- boards ----
export const deviceOf = (w: number): string => (w <= 600 ? `m${Math.round(w)}` : w <= 1024 ? `t${Math.round(w)}` : `web${Math.round(w)}`)

function convertBoard(top: FNode, page: PageInfo, ctx: Ctx, section?: string): Board | null {
  const abs = top.absoluteBoundingBox as { x: number; y: number; width: number; height: number } | undefined
  const origin = { x: abs?.x ?? 0, y: abs?.y ?? 0 }
  const isBoardType = top.type === "FRAME" || top.type === "COMPONENT" || top.type === "COMPONENT_SET" || top.type === "INSTANCE"
  const nodes: CanvasNode[] = []
  ctx.boardNodes = 0
  if (isBoardType) {
    convertNode(top, undefined, null, origin, ctx, nodes, true)
  } else {
    // a loose node on the page: its own board, so every node lives in one
    const w = abs?.width ?? top.size?.x ?? 100, h = abs?.height ?? top.size?.y ?? 100
    const rootId = `${top.id}~board`
    nodes.push({ id: rootId, type: "FRAME", name: String(top.name ?? "Loose"), w, h, clipsContent: false, ext: { syntheticBoard: true } })
    convertNode(top, rootId, { abs: { x: origin.x, y: origin.y }, type: "FRAME" }, origin, ctx, nodes, false)
  }
  if (nodes.length === 0) return null
  const root = nodes[0]!
  const header = { id: root.id, name: root.name, page: page.id, x: Math.round((abs?.x ?? 0) * 100) / 100, y: Math.round((abs?.y ?? 0) * 100) / 100, dev: deviceOf(root.w ?? 0), ...(section ? { section } : {}) }
  return { header, nodes }
}

interface ParentInfo { abs: { x: number; y: number }; type: string; /** The node's own transform as the file gives it (a group's children are given in the group's parent space). */ tf?: number[][]; rotated?: boolean }

function convertNode(f: FNode, parentId: string | undefined, parent: ParentInfo | null, origin: { x: number; y: number }, ctx: Ctx, out: CanvasNode[], isRoot: boolean, depth = 0): void {
  if (typeof f !== "object" || f === null) return
  if (depth > MAX_IMPORT_DEPTH) { if (!ctx.report.truncated.includes("depth")) ctx.report.truncated.push("depth"); return }
  if (out.length >= CANVAS_LIMITS.nodes) { if (!ctx.report.truncated.includes("nodes")) ctx.report.truncated.push("nodes"); return }
  const id = String(f.id)
  const type: NodeType = TYPE_SET.has(String(f.type)) && f.type !== "UNSUPPORTED" ? (f.type as NodeType) : "UNSUPPORTED"
  const node: Record<string, unknown> = { id: ctx.seenIds.has(id) ? `${id}~${ctx.seenIds.size}` : id, type, name: String(f.name ?? id).slice(0, 400) }
  ctx.seenIds.add(id)
  if (parentId !== undefined) node.p = parentId
  const ext: Record<string, unknown> = {}
  if (type === "UNSUPPORTED") { ext._type = String(f.type); ctx.report.unsupported.push({ node: id, type: String(f.type) }) }
  const abs = f.absoluteBoundingBox as { x: number; y: number; width: number; height: number } | undefined
  // size
  const w = f.size?.x ?? abs?.width, h = f.size?.y ?? abs?.height
  if (typeof w === "number") node.w = w
  if (typeof h === "number") node.h = h
  // position and rotation: x/y are the node's origin (top-left before rotation) in its parent's space
  const tf = parseTransform(f.relativeTransform)
  let x = 0, y = 0, rot = 0
  let flip: Flip | undefined
  if (!isRoot) {
    const groupParent = !!parent && (parent.type === "GROUP" || parent.type === "BOOLEAN_OPERATION")
    if (tf) {
      // children of a group are given in the group's parent space (a group is only a bounding box): into the group's own (turned) space
      const d = decomposeTransform(groupParent && parent!.tf ? affineMul(affineInv(parent!.tf), tf) : tf)
      x = d.x; y = d.y; rot = d.rotation; flip = d.flip
    } else if (typeof f.rotation === "number") rot = rad2deg(f.rotation)
    // an unrotated node under an unrotated parent with both boxes: the boxes are what Figma drew
    if (abs && parent && !rot && !flip && !parent.rotated) { x = abs.x - parent.abs.x; y = abs.y - parent.abs.y }
    else if (!tf && abs && parent) { x = abs.x - parent.abs.x; y = abs.y - parent.abs.y }
    node.x = Math.round(x * 1e4) / 1e4; node.y = Math.round(y * 1e4) / 1e4
    if (rot) node.rotation = Math.round(rot * 1e4) / 1e4
    if (flip) node.flip = flip
  } else { node.x = 0; node.y = 0 }
  if (f.visible === false) node.visible = false
  if (f.locked === true) node.locked = true
  if (typeof f.opacity === "number" && f.opacity !== 1) node.opacity = f.opacity
  if (typeof f.blendMode === "string" && f.blendMode !== "PASS_THROUGH" && f.blendMode !== "NORMAL") node.blendMode = f.blendMode
  if (abs) ext.figmaBox = { x: Math.round((abs.x - origin.x) * 1e3) / 1e3, y: Math.round((abs.y - origin.y) * 1e3) / 1e3, w: abs.width, h: abs.height }
  if (f.overrides !== undefined) ext._overriddenFields = f.overrides
  if (f.boundVariables !== undefined) ext.boundVariables = f.boundVariables
  const styleRefs = f.styles as Record<string, string> | undefined
  if (styleRefs) ext.styles = styleRefs
  // generic fields through the registry
  const bound = (f.boundVariables ?? {}) as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  for (const [k, v] of Object.entries(f)) {
    if (HANDLED.has(k)) continue
    if (!Object.hasOwn(FIELD_SCHEMAS, k) || k === "gora" || k === "ext" || k === "x" || k === "y" || k === "w" || k === "h") { ext[k] = v; bump(ctx, k); continue }
    let value: unknown = v
    try {
      if (k === "fills" || k === "strokes") value = (v as FNode[]).map((p, i) => preparePaint(p, ctx, k === "fills" ? bound.fills?.[i] : bound.strokes?.[i], k === "fills" ? styleRefs?.fill : styleRefs?.stroke, i))
      else if (k === "effects") value = (v as FNode[]).map(STRIP_PAINT)
      else if (k === "style" || k === "styleOverrideTable") value = prepareTextStyles(k, v, ctx)
    } catch (error) {
      // a value of the wrong shape (`fills: "x"`): kept as it is in `ext`, said in the report
      ext[k] = v; ctx.report.issues.push({ node: id, field: k, message: error instanceof Error ? error.message : "unreadable value" }); bump(ctx, k)
      continue
    }
    const r = parseField(k as FieldName, value)
    if (r.ok) node[k] = r.data
    else { ext[k] = v; ctx.report.issues.push({ node: id, field: k, message: r.message }); bump(ctx, k) }
  }
  if (type === "TEXT" && f.style?.fontFamily) ctx.fonts.add(String(f.style.fontFamily))
  if (type === "TEXT" && f.characterStyleOverrides && f.styleOverrideTable) for (const s of Object.values(f.styleOverrideTable as Record<string, FNode>)) if (s.fontFamily) ctx.fonts.add(String(s.fontFamily))
  // prototype
  const inter = prototypeOf(f)
  if (inter.length) node.interactions = inter
  // components
  if (type === "COMPONENT" && parent?.type === "COMPONENT_SET") {
    const vp = variantPropsOf(String(f.name ?? ""))
    if (Object.keys(vp).length) node.variantProperties = vp
  }
  if (type === "INSTANCE") {
    ctx.report.instances.total++
    if (typeof f.componentId === "string") node.componentId = f.componentId
    if (f.componentProperties) node.componentProperties = f.componentProperties
  }
  // register the node
  const merged = Object.keys(ext).length ? ext : undefined
  if (merged) node.ext = merged
  const cn = node as unknown as CanvasNode
  out.push(cn)
  const children = (Array.isArray(f.children) ? f.children : []) as FNode[]
  const selfInfo: ParentInfo = { abs: { x: abs?.x ?? parent?.abs.x ?? 0, y: abs?.y ?? parent?.abs.y ?? 0 }, type, ...(tf ? { tf } : {}), rotated: !!rot || !!flip || !!parent?.rotated }
  // an instance keeps no expanded children when its component is in the file: the difference is its `overrides`
  if (type === "INSTANCE" && typeof f.componentId === "string") {
    const comp = ctx.components.get(f.componentId)
    if (comp) {
      ctx.report.instances.resolved++
      const ov = diffInstance(f, comp, ctx)
      if (Object.keys(ov).length) cn.overrides = ov
      return
    }
    ctx.report.instances.external++
  }
  for (const c of children) convertNode(c, cn.id, selfInfo, origin, ctx, out, false, depth + 1)
}

function bump(ctx: Ctx, k: string): void { ctx.report.extFields[k] = (ctx.report.extFields[k] ?? 0) + 1 }

function preparePaint(p: FNode, ctx: Ctx, boundAlias: FNode | undefined, styleId: string | undefined, index: number): FNode {
  if (typeof p !== "object" || p === null) throw new Error("a paint is not an object")
  const out = STRIP_PAINT(p)
  if (out.type === "IMAGE" && typeof out.imageRef === "string") { ctx.report.imageRefs.push(out.imageRef); out.imageRef = `fig:${out.imageRef}` }
  else if (out.type === "IMAGE") delete out.imageRef
  const alias = (p.boundVariables?.color ?? boundAlias) as FNode | undefined
  const vname = alias && alias.type === "VARIABLE_ALIAS" ? ctx.varNameById.get(String(alias.id)) : undefined
  if (out.type === "SOLID" && vname) out.color = `$${vname}`
  else if (out.type === "SOLID" && styleId && index === 0) {
    // a fill style: its colour becomes a variable of the collection "Styles", named after the style
    const hex = hexOf(out.color)
    const name = ctx.styleVars.get(styleId) ?? (hex ? sanitizeName(`style/${styleId}`) : undefined)
    if (hex && name && !ctx.styleVars.has(styleId)) { ctx.styleVars.set(styleId, name); ctx.stylesCollection.variables.push({ id: `figma:style:${styleId}`, name, type: "COLOR", values: { default: hex } }) }
    if (hex && name) out.color = `$${name}`
  }
  delete out.boundVariables
  return out
}

function prepareTextStyles(k: string, v: unknown, ctx: Ctx): unknown {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return v
  const fix = (s: FNode): FNode => {
    const o = { ...s }
    if (Array.isArray(o.fills)) o.fills = o.fills.map((p: FNode, i: number) => preparePaint(p, ctx, undefined, undefined, i))
    delete o.boundVariables
    return o
  }
  if (k === "style") return fix(v as FNode)
  return Object.fromEntries(Object.entries(v as Record<string, FNode>).map(([id, s]) => [id, fix(s)]))
}

function variantPropsOf(name: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of name.split(",")) {
    const m = /^\s*([^=]+?)\s*=\s*(.+?)\s*$/.exec(part)
    if (m) out[m[1]!] = m[2]!
  }
  return out
}

// ---- prototype ----
function prototypeOf(f: FNode): Interaction[] {
  const out: Interaction[] = []
  const list = Array.isArray(f.interactions) ? f.interactions : Array.isArray(f.reactions) ? f.reactions : []
  for (const i of list as FNode[]) {
    const actions = Array.isArray(i.actions) ? i.actions : i.action ? [i.action] : []
    out.push({ trigger: i.trigger ?? null, ...(actions.length ? { actions } : {}) } as Interaction)
  }
  if (out.length === 0 && typeof f.transitionNodeID === "string") {
    out.push({ trigger: { type: "ON_CLICK" }, actions: [{ type: "NODE", destinationId: f.transitionNodeID, navigation: "NAVIGATE", transition: f.transitionDuration !== undefined ? { type: "DISSOLVE", duration: Number(f.transitionDuration), easing: { type: String(f.transitionEasing ?? "EASE_OUT") } } : null }] } as Interaction)
  }
  return out
}

// ---- instances: the difference between an expanded instance and its component ----
const POSITIONAL = new Set(["x", "y", "w", "h"])
function diffInstance(inst: FNode, comp: FNode, ctx: Ctx): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {}
  const prefix = `I${inst.id};`
  const index = new Map<string, FNode>()
  const indexComp = (n: FNode, into: Map<string, FNode>, depth = 0) => { if (depth > MAX_IMPORT_DEPTH || !Array.isArray(n.children)) return; for (const c of n.children) { if (typeof c !== "object" || c === null) continue; into.set(String(c.id), c); indexComp(c, into, depth + 1) } }
  indexComp(comp, index)
  const find = (key: string): { node: FNode; parent: FNode | null } | null => {
    const segs = key.split(";")
    let cur: FNode | undefined = index.get(segs[0]!)
    for (let i = 1; i < segs.length && cur; i++) {
      const sub = ctx.components.get(String(cur.componentId))
      if (!sub) return null
      const m = new Map<string, FNode>()
      indexComp(sub, m)
      cur = m.get(segs[i]!)
    }
    return cur ? { node: cur, parent: null } : null
  }
  const walk = (n: FNode, parentFlow: boolean, depth = 0): void => {
    if (depth > MAX_IMPORT_DEPTH || !Array.isArray(n.children)) return
    for (const c of n.children) {
      if (typeof c !== "object" || c === null) continue
      const cid = String(c.id)
      if (cid.startsWith(prefix)) {
        const key = cid.slice(prefix.length)
        const orig = find(key)
        if (orig) {
          const d = fieldDiff(norm(c, ctx), norm(orig.node, ctx), parentFlow)
          if (Object.keys(d).length) out[key] = d
        }
      }
      walk(c, c.layoutMode === "HORIZONTAL" || c.layoutMode === "VERTICAL" || c.layoutMode === "GRID", depth + 1)
    }
  }
  walk(inst, inst.layoutMode === "HORIZONTAL" || inst.layoutMode === "VERTICAL" || inst.layoutMode === "GRID")
  return out
}

/** A node's registry fields as plain parsed values (what a board file would hold), for comparing. */
function norm(f: FNode, ctx: Ctx): Record<string, unknown> {
  const o: Record<string, unknown> = {}
  const t = parseTransform(f.relativeTransform)
  if (f.size) { o.w = f.size.x; o.h = f.size.y }
  if (t) { o.x = t[0]![2]; o.y = t[1]![2] }
  for (const k of FIELD_ORDER) {
    if (POSITIONAL.has(k) || k === "gora" || k === "ext" || k === "interactions" || k === "overrides" || k === "componentId") continue
    let v = f[k]
    if (v === undefined) continue
    try {
      if (k === "fills" || k === "strokes") v = (v as FNode[]).map((p, i) => preparePaint(p, { ...ctx, report: { ...ctx.report, imageRefs: [] } }, undefined, undefined, i))
      else if (k === "style" || k === "styleOverrideTable") v = prepareTextStyles(k, v, ctx)
    } catch { continue }
    const r = parseField(k, v)
    if (r.ok) o[k] = r.data
  }
  // Figma leaves `visible` and `opacity` out at their defaults: an absent one is true / 1, so a hidden or translucent component child an instance shows again is a difference
  o.visible = f.visible !== false
  o.opacity = typeof f.opacity === "number" ? f.opacity : 1
  return o
}
function fieldDiff(a: Record<string, unknown>, b: Record<string, unknown>, parentFlow: boolean): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const k of keys) {
    if (k === "x" || k === "y") { if (parentFlow) continue }
    if ((k === "w" || k === "h") && parentFlow) continue
    if (JSON.stringify(a[k]) !== JSON.stringify(b[k]) && a[k] !== undefined) out[k] = a[k]
    // else: a field the instance lost is not representable as an override
  }
  return out
}

/** Replaces the `fig:<hash>` placeholders of images with the `media/...` files they were downloaded to. */
export function rewriteImageRefs(doc: CanvasDocument, files: Record<string, string>): number {
  let n = 0
  const fix = (paints: Array<{ type: string; imageRef?: string }> | undefined) => {
    for (const p of paints ?? []) if (p.type === "IMAGE" && p.imageRef?.startsWith("fig:") && files[p.imageRef.slice(4)]) { p.imageRef = files[p.imageRef.slice(4)]!; n++ }
  }
  for (const b of doc.boards) for (const node of b.nodes) {
    fix(node.fills); fix(node.strokes)
    for (const o of Object.values(node.overrides ?? {})) { fix(o.fills as never); fix(o.strokes as never) }
  }
  return n
}
