/**
 * Plugin API values to the Figma REST API's shapes. Pure functions, no `figma` global: the field names and units here are the
 * contract with Gora's one importer (REST `GET /v1/files/:key`), so every difference between the two APIs is settled in this file.
 */
export type Rec = Record<string, unknown>
// The plugin API's node and paint objects are read field by field; typing each as the library's union buys nothing here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Any = any

export const rgba = (c: Any, alpha?: number): Rec => ({ r: c.r, g: c.g, b: c.b, a: typeof c.a === "number" ? c.a : alpha ?? 1 })

const round = (n: number, digits = 6): number => { const k = 10 ** digits; return Math.round(n * k) / k }
export const clean = (v: unknown): unknown => (typeof v === "number" ? round(v) : v)

/** `[[a,b,c],[d,e,f]]` is `x' = a x + b y + c`. The gradient transform maps the node's unit square to gradient space. */
export function gradientHandles(t: number[][]): Array<{ x: number; y: number }> {
  const [[a, b, c], [d, e, f]] = t as [number[], number[]] as [[number, number, number], [number, number, number]]
  const det = a * e - b * d
  if (!det) return [{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }, { x: 0, y: 1 }]
  const ia = e / det, ib = -b / det, ic = (b * f - c * e) / det
  const id = -d / det, ie = a / det, iff = (c * d - a * f) / det
  const at = (x: number, y: number) => ({ x: round(ia * x + ib * y + ic), y: round(id * x + ie * y + iff) })
  return [at(0, 0.5), at(1, 0.5), at(0, 1)]
}

/** One paint. Gradient transforms become the REST handle positions (the plugin's transform is kept next to them); an image paint is keyed by `imageRef` (the plugin's `imageHash`). */
export function convertPaint(p: Any, images?: Set<string>): Rec {
  const out: Rec = { type: p.type }
  if (p.visible === false) out.visible = false
  if (typeof p.opacity === "number" && p.opacity !== 1) out.opacity = round(p.opacity)
  if (p.blendMode && p.blendMode !== "NORMAL") out.blendMode = p.blendMode
  if (p.boundVariables && Object.keys(p.boundVariables).length) out.boundVariables = p.boundVariables
  if (p.type === "SOLID") {
    out.color = rgba(p.color, 1)
  } else if (typeof p.type === "string" && p.type.startsWith("GRADIENT_")) {
    out.gradientStops = (p.gradientStops ?? []).map((s: Any) => ({ position: round(s.position), color: rgba(s.color), ...(s.boundVariables ? { boundVariables: s.boundVariables } : {}) }))
    if (p.gradientTransform) {
      out.gradientHandlePositions = gradientHandles(p.gradientTransform)
      out.gradientTransform = p.gradientTransform
    }
  } else if (p.type === "IMAGE") {
    if (p.imageHash) { out.imageRef = p.imageHash; images?.add(p.imageHash) }
    // The REST API reports a cropped image as STRETCH with `imageTransform`
    out.scaleMode = p.scaleMode === "CROP" ? "STRETCH" : p.scaleMode
    if (p.imageTransform) out.imageTransform = p.imageTransform
    if (typeof p.scalingFactor === "number") out.scalingFactor = p.scalingFactor
    if (typeof p.rotation === "number" && p.rotation) out.rotation = p.rotation
    if (p.filters && Object.keys(p.filters).length) out.filters = p.filters
  } else if (p.type === "VIDEO") {
    if (p.videoHash) out.videoHash = p.videoHash
    out.scaleMode = p.scaleMode
  }
  return out
}

export const convertPaints = (list: Any, images?: Set<string>): Rec[] | undefined =>
  Array.isArray(list) ? list.map((p) => convertPaint(p, images)) : undefined

export function convertEffect(e: Any): Rec {
  const out: Rec = { type: e.type, visible: e.visible !== false }
  if (typeof e.radius === "number") out.radius = e.radius
  if (e.color) out.color = rgba(e.color)
  if (e.offset) out.offset = { x: e.offset.x, y: e.offset.y }
  if (typeof e.spread === "number") out.spread = e.spread
  if (e.blendMode) out.blendMode = e.blendMode
  if (typeof e.showShadowBehindNode === "boolean") out.showShadowBehindNode = e.showShadowBehindNode
  if (e.blurType) out.blurType = e.blurType
  if (typeof e.startRadius === "number") out.startRadius = e.startRadius
  if (e.startOffset) out.startOffset = e.startOffset
  if (e.endOffset) out.endOffset = e.endOffset
  if (e.boundVariables && Object.keys(e.boundVariables).length) out.boundVariables = e.boundVariables
  return out
}

/** Plugin `reactions` are REST `interactions`: `{trigger, actions}` with the same field names; a legacy reaction with a single `action` is lifted into `actions`. */
export function convertReaction(r: Any): Rec | null {
  if (!r || typeof r !== "object") return null
  const actions: Any[] = Array.isArray(r.actions) ? r.actions : r.action ? [r.action] : []
  return { trigger: r.trigger ? { ...r.trigger } : null, actions: actions.filter(Boolean).map((a) => ({ ...a })) }
}

const WEIGHTS: Array<[RegExp, number]> = [[/thin|hairline/i, 100], [/extra.?light|ultra.?light/i, 200], [/light/i, 300], [/medium/i, 500], [/semi.?bold|demi.?bold/i, 600], [/extra.?bold|ultra.?bold|heavy/i, 800], [/black/i, 900], [/bold/i, 700]]
export function weightOfStyle(style: string): number {
  for (const [re, w] of WEIGHTS) if (re.test(style)) return w
  return 400
}

/** The fields of a text run (what `getStyledTextSegments` returns) as a REST `TypeStyle`. Only what is present is written. */
export function typeStyleOf(f: Any, images?: Set<string>): Rec {
  const s: Rec = {}
  if (f.fontName && typeof f.fontName === "object") {
    s.fontFamily = f.fontName.family
    s.fontStyle = f.fontName.style
    s.italic = /italic|oblique/i.test(String(f.fontName.style))
    s.fontPostScriptName = `${String(f.fontName.family).replace(/\s+/g, "")}-${String(f.fontName.style).replace(/\s+/g, "")}`
  }
  if (typeof f.fontWeight === "number") s.fontWeight = f.fontWeight
  else if (f.fontName?.style) s.fontWeight = weightOfStyle(String(f.fontName.style))
  if (typeof f.fontSize === "number") s.fontSize = f.fontSize
  if (f.textCase) s.textCase = f.textCase
  if (f.textDecoration) s.textDecoration = f.textDecoration
  const size = typeof f.fontSize === "number" ? f.fontSize : undefined
  if (f.letterSpacing && typeof f.letterSpacing === "object" && size !== undefined) s.letterSpacing = round(f.letterSpacing.unit === "PERCENT" ? (f.letterSpacing.value / 100) * size : f.letterSpacing.value)
  const lh = f.lineHeight
  if (lh && typeof lh === "object") {
    if (lh.unit === "PIXELS") { s.lineHeightUnit = "PIXELS"; s.lineHeightPx = lh.value }
    else if (lh.unit === "PERCENT") { s.lineHeightUnit = "FONT_SIZE_%"; s.lineHeightPercentFontSize = lh.value; if (size !== undefined) s.lineHeightPx = round((lh.value / 100) * size) }
    else { s.lineHeightUnit = "INTRINSIC_%"; s.lineHeightPercent = 100 }
  }
  if (typeof f.paragraphIndent === "number") s.paragraphIndent = f.paragraphIndent
  if (typeof f.paragraphSpacing === "number") s.paragraphSpacing = f.paragraphSpacing
  if (typeof f.listSpacing === "number") s.listSpacing = f.listSpacing
  if (f.fills) s.fills = convertPaints(f.fills, images)
  if (f.hyperlink && typeof f.hyperlink === "object") s.hyperlink = f.hyperlink.type === "URL" ? { type: "URL", url: f.hyperlink.value } : { type: "NODE", nodeID: f.hyperlink.value }
  if (f.openTypeFeatures && typeof f.openTypeFeatures === "object") s.opentypeFlags = f.openTypeFeatures
  return s
}

/** Fields of `over` that differ from `base` (deep compare by JSON). */
export function diffStyle(base: Rec, over: Rec): Rec {
  const out: Rec = {}
  for (const k of Object.keys(over)) if (JSON.stringify(over[k]) !== JSON.stringify(base[k])) out[k] = over[k]
  return out
}

/** Magic-byte sniff of an image file. */
export function sniffMime(b: Uint8Array): { mime: string; ext: string } {
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { mime: "image/png", ext: "png" }
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" }
  if (b.length > 5 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return { mime: "image/gif", ext: "gif" }
  if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return { mime: "image/webp", ext: "webp" }
  return { mime: "application/octet-stream", ext: "bin" }
}
