/**
 * Reads a v1 frame (the six-element WIP format, `format-v1.ts`) and returns a v2 board. Read only: v1 files are never written again.
 * `text/rect/image` become TEXT/RECTANGLE (image = an IMAGE fill), `button` and `input` a FRAME with auto-layout and a TEXT, `icon` a
 * FRAME that names its Gora icon; `go` becomes a prototype `interactions` entry (and stays in `gora.go` until a destination is linked).
 */
import type { CanvasElement, CanvasFrame } from "./format-v1"
import type { Board, CanvasNode, Paint } from "./model"
import { normalizeColor } from "./model"

const solid = (c: string | undefined, def: string): Paint[] => [{ type: "SOLID", color: String(normalizeColor(c ?? def)) }]
const wt = (w: number | undefined, def: number): number => w ?? def

export function migrateV1Frame(frame: CanvasFrame): Board {
  const { meta } = frame
  const m = /^screen:([^/]+)\/(.+)$/.exec(meta.screen)
  const id = m ? `${m[1]}_${m[2]!.replace(/[^A-Za-z0-9_.-]/g, "_")}_${meta.dev}` : `v1_${meta.dev}`
  const nodes: CanvasNode[] = [{ id, type: "FRAME", name: meta.title || meta.screen, x: 0, y: 0, w: meta.w, h: meta.h, clipsContent: true, fills: solid(meta.bg, "$bg") }]
  for (const el of frame.elements) nodes.push(...elementNodes(el, id))
  return { header: { id, name: meta.title || meta.screen, page: "v1", x: meta.x, y: meta.y, screen: meta.screen, dev: meta.dev }, nodes }
}

function textNode(id: string, p: string, el: CanvasElement, w: number, h: number, extra: Partial<CanvasNode> = {}): CanvasNode {
  const style: NonNullable<CanvasNode["style"]> = { fontFamily: "PT Sans", fontWeight: wt(el.weight, el.t === "button" ? 700 : 400), fontSize: el.size ?? 16, lineHeightPx: Math.round((el.size ?? 16) * 1.3 * 100) / 100, lineHeightUnit: "PIXELS", textAlignHorizontal: el.align === "center" ? "CENTER" : el.align === "right" ? "RIGHT" : "LEFT", textAutoResize: "HEIGHT" }
  return { id, type: "TEXT", name: "text", p, x: el.x, y: el.y, w, h, characters: el.text ?? "", style, fills: solid(el.color, "$fg"), ...extra }
}

function elementNodes(el: CanvasElement, root: string): CanvasNode[] {
  const p = el.p ?? root
  const common: Partial<CanvasNode> = {}
  if (el.hide) common.visible = false
  if (el.lock) common.locked = true
  const gora: NonNullable<CanvasNode["gora"]> = {}
  if (el.go) gora.go = el.go
  if (el.bind) gora.bind = el.bind
  if (el.note) gora.note = el.note
  const withGora = (n: CanvasNode): CanvasNode => {
    if (Object.keys(gora).length) n.gora = { ...gora, ...n.gora }
    if (el.go) n.interactions = [{ trigger: { type: "ON_CLICK" }, actions: [{ type: "NODE", destinationId: null, navigation: "NAVIGATE", transition: null }] }]
    return n
  }
  switch (el.t) {
    case "text": return [withGora({ ...textNode(el.id, p, el, el.w, el.h > 0 ? el.h : 0), ...common })]
    case "rect": {
      const n: CanvasNode = { id: el.id, type: "RECTANGLE", name: "rect", p, x: el.x, y: el.y, w: el.w, h: el.h, fills: solid(el.fill, "$surface"), ...common }
      if (el.r) n.cornerRadius = el.r
      if (el.stroke) { n.strokes = solid(el.stroke, "$border"); n.strokeWeight = el.sw ?? 1; n.strokeAlign = "INSIDE" }
      return [withGora(n)]
    }
    case "image": {
      const n: CanvasNode = { id: el.id, type: "RECTANGLE", name: "image", p, x: el.x, y: el.y, w: el.w, h: el.h, fills: el.src ? [{ type: "IMAGE", imageRef: el.src, scaleMode: el.fit === "contain" ? "FIT" : "FILL" }] : solid("$surface", "$surface"), ...common }
      if (el.r) n.cornerRadius = el.r
      return [withGora(n)]
    }
    case "icon": {
      const n: CanvasNode = { id: el.id, type: "FRAME", name: el.name ?? "icon", p, x: el.x, y: el.y, w: el.w, h: el.h, strokes: solid(el.color, "$fg"), gora: { icon: el.name ?? "" }, ...common }
      return [withGora(n)]
    }
    case "button": {
      const frame: CanvasNode = { id: el.id, type: "FRAME", name: "button", p, x: el.x, y: el.y, w: el.w, h: el.h, layoutMode: "HORIZONTAL", primaryAxisAlignItems: el.align === "left" ? "MIN" : el.align === "right" ? "MAX" : "CENTER", counterAxisAlignItems: "CENTER", paddingLeft: 16, paddingRight: 16, fills: solid(el.fill, "$accent"), clipsContent: true, ...common }
      if (el.r ?? 8) frame.cornerRadius = el.r ?? 8
      const t = textNode(`${el.id}.t`, el.id, { ...el, color: el.color ?? "$accentFg" }, 0, 0)
      t.style = { ...t.style!, textAutoResize: "WIDTH_AND_HEIGHT", textAlignHorizontal: "CENTER" }
      return [withGora(frame), t]
    }
    case "input": {
      const frame: CanvasNode = { id: el.id, type: "FRAME", name: "input", p, x: el.x, y: el.y, w: el.w, h: el.h, layoutMode: "HORIZONTAL", counterAxisAlignItems: "CENTER", paddingLeft: 12, paddingRight: 12, fills: solid(el.fill, "$bg"), strokes: solid(el.stroke, "$border"), strokeWeight: 1, strokeAlign: "INSIDE", clipsContent: true, ...common }
      if (el.r ?? 8) frame.cornerRadius = el.r ?? 8
      const shown = el.text ? el.text : (el.ph ?? "")
      const t = textNode(`${el.id}.t`, el.id, { ...el, text: shown, color: el.text ? (el.color ?? "$fg") : "$muted" }, 0, 0)
      t.style = { ...t.style!, textAutoResize: "WIDTH_AND_HEIGHT", textAlignHorizontal: "LEFT" }
      return [withGora(frame), t]
    }
  }
}
