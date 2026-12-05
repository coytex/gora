/** The pages and top-level frames of a Figma file, for the picker: what can be imported, with sizes and the device each would get. */
import { deviceOf } from "./figma-import"

type FNode = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
export interface OutlineFrame { id: string; name: string; type: string; w: number; h: number; dev: string; section?: string }
export interface OutlinePage { id: string; name: string; frames: OutlineFrame[] }
export interface FileOutline { name: string; pages: OutlinePage[]; frames: number; truncated: boolean }
const BOARD_TYPES = new Set(["FRAME", "COMPONENT", "COMPONENT_SET", "INSTANCE"])
export const OUTLINE_MAX_FRAMES = 2000

export function outlineOf(file: { name?: string; document: FNode }): FileOutline {
  const pages: OutlinePage[] = []
  let count = 0
  let truncated = false
  const children = file.document.type === "CANVAS" ? [file.document] : Array.isArray(file.document.children) ? file.document.children : []
  for (const page of children as FNode[]) {
    if (!page || page.type !== "CANVAS") continue
    const frames: OutlineFrame[] = []
    const take = (n: FNode, section?: string): void => {
      if (!n || typeof n !== "object") return
      if (n.type === "SECTION") { for (const c of Array.isArray(n.children) ? n.children : []) take(c, String(n.name ?? "")); return }
      if (!BOARD_TYPES.has(String(n.type))) return
      if (count >= OUTLINE_MAX_FRAMES) { truncated = true; return }
      const box = n.absoluteBoundingBox as { width?: number; height?: number } | undefined
      const w = Math.round(Number(box?.width ?? n.size?.x ?? 0)), h = Math.round(Number(box?.height ?? n.size?.y ?? 0))
      count++
      frames.push({ id: String(n.id), name: String(n.name ?? n.id), type: String(n.type), w, h, dev: deviceOf(w), ...(section ? { section } : {}) })
    }
    for (const n of Array.isArray(page.children) ? page.children : []) take(n)
    pages.push({ id: String(page.id), name: String(page.name ?? "Page"), frames })
  }
  return { name: String(file.name ?? ""), pages, frames: count, truncated }
}
