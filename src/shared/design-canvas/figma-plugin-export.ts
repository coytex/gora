/**
 * What the Gora Export plugin writes (and the REST body it imitates) read into the pieces the importer needs: the file in the
 * REST shape, the variables with their modes (`gora.variables`), the image and render files by key, the components of other libraries
 * (`gora.usedComponents`, put on a page of their own so instances can be drawn). Pure: no disk, no network.
 */
import type { FigmaFileLike } from "./figma-import"
import type { FigmaVariablesMeta } from "./figma-source"

type FNode = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
export interface PluginFileMeta { /** Path inside the inbox folder (`media/<id>.png`) the receiver wrote the bytes to. */ file?: string; mimeType?: string; base64?: string; width?: number; height?: number }
export interface PluginExport {
  file: FigmaFileLike
  variables: FigmaVariablesMeta | null
  images: Record<string, PluginFileMeta>
  renders: Record<string, PluginFileMeta>
  fileKey: string | null
  exportedAt: string | null
  /** The plugin's own counters and warnings, shown in the report. */
  warnings: string[]
  usedComponents: number
}

export const LIBRARY_PAGE_ID = "gora:lib"
const isObj = (v: unknown): v is FNode => typeof v === "object" && v !== null && !Array.isArray(v)

function shiftBox(b: unknown, dx: number, dy: number): void {
  if (isObj(b) && typeof b.x === "number" && typeof b.y === "number") { b.x += dx; b.y += dy }
}
/** Moves a subtree by (dx, dy) in page space (absolute boxes); the relative transform of the root follows. */
function shiftTree(n: FNode, dx: number, dy: number, isRoot: boolean, depth = 0): void {
  if (depth > 200) return
  shiftBox(n.absoluteBoundingBox, dx, dy)
  shiftBox(n.absoluteRenderBounds, dx, dy)
  if (isRoot && Array.isArray(n.relativeTransform) && Array.isArray(n.relativeTransform[0]) && Array.isArray(n.relativeTransform[1])) {
    n.relativeTransform = [[...n.relativeTransform[0]], [...n.relativeTransform[1]]]
    n.relativeTransform[0][2] = (Number(n.relativeTransform[0][2]) || 0) + dx
    n.relativeTransform[1][2] = (Number(n.relativeTransform[1][2]) || 0) + dy
  }
  if (Array.isArray(n.children)) for (const c of n.children) if (isObj(c)) shiftTree(c, dx, dy, false, depth + 1)
}

export function parsePluginExport(input: unknown): PluginExport {
  const raw = (typeof input === "string" ? JSON.parse(input) : input) as FNode
  if (!isObj(raw) || !isObj(raw.document)) throw new Error("This is not a Figma file: there is no `document`")
  const g = isObj(raw.gora) ? raw.gora : {}
  const doc = raw.document as FNode
  let document = doc
  const used = isObj(g.usedComponents) ? Object.values(g.usedComponents).filter(isObj) : []
  if (used.length > 0 && Array.isArray(doc.children)) {
    const clones = structuredClone(used) as FNode[]
    let x = 0
    for (const n of clones) {
      const box = n.absoluteBoundingBox
      const w = isObj(box) && typeof box.width === "number" ? box.width : 100
      const dx = x - (isObj(box) && typeof box.x === "number" ? box.x : 0)
      const dy = -(isObj(box) && typeof box.y === "number" ? box.y : 0)
      shiftTree(n, dx, dy, true)
      x += w + 80
    }
    // i18n-ignore: the name of a page in the imported document (data, kept in the file like any Figma page name)
    document = { ...doc, children: [...doc.children, { id: LIBRARY_PAGE_ID, name: "Из библиотек", type: "CANVAS", children: clones }] }
  }
  const warnings = isObj(g.report) && Array.isArray(g.report.warnings) ? g.report.warnings.filter((w: unknown): w is string => typeof w === "string").slice(0, 50) : []
  const vars = g.variables
  const variables = isObj(vars) && isObj(vars.variableCollections) && isObj(vars.variables) && Object.keys(vars.variables).length > 0 ? (vars as unknown as FigmaVariablesMeta) : null
  const file: FigmaFileLike = { ...(typeof raw.name === "string" ? { name: raw.name } : {}), ...(typeof raw.version === "string" ? { version: raw.version } : {}), document, components: isObj(raw.components) ? raw.components : {}, componentSets: isObj(raw.componentSets) ? raw.componentSets : {}, styles: isObj(raw.styles) ? raw.styles : {} }
  // the library components are components of this file now
  for (const n of used) if (typeof n.id === "string" && !(n.id in (file.components ?? {}))) (file.components as Record<string, FNode>)[n.id] = { key: n.key, name: n.name, description: n.description }
  return {
    file, variables,
    images: isObj(g.images) ? (g.images as Record<string, PluginFileMeta>) : {},
    renders: isObj(g.renders) ? (g.renders as Record<string, PluginFileMeta>) : {},
    fileKey: typeof g.fileKey === "string" ? g.fileKey : null,
    exportedAt: typeof g.exportedAt === "string" ? g.exportedAt : null,
    warnings, usedComponents: used.length,
  }
}

/** The render file key the receiver gave a frame (`1:2` becomes `1-2`). */
export const renderKeyOf = (nodeId: string): string => nodeId.replace(/[^A-Za-z0-9_-]+/g, "-")
