/**
 * The prototype of a document as transitions between boards: the Figma `interactions` (kept verbatim on the nodes) read as
 * "this node, on this trigger, goes to that board". Phase 4 turns these into Gora's screen actions and links; here is the read.
 */
import type { CanvasDocument, CanvasNode } from "./model"

export interface BoardTransition {
  fromBoard: string
  fromNode: string
  trigger: string
  /** NAVIGATE, SWAP, OVERLAY, SCROLL_TO, CHANGE_TO, BACK, CLOSE, URL */
  kind: string
  toBoard: string | null
  toNode: string | null
  url?: string
  transition?: { type: string; duration?: number }
}

export function projectInteractions(doc: CanvasDocument): BoardTransition[] {
  const boardOf = new Map<string, string>()
  const byId = new Map<string, CanvasNode>()
  for (const b of doc.boards) for (const n of b.nodes) { boardOf.set(n.id, b.header.id); byId.set(n.id, n) }
  const out: BoardTransition[] = []
  for (const b of doc.boards) for (const n of b.nodes) {
    for (const i of n.interactions ?? []) {
      const trigger = String(i.trigger?.type ?? "NONE")
      for (const a of i.actions ?? []) {
        const type = String(a.type)
        if (type === "NODE") {
          const dest = typeof a.destinationId === "string" ? a.destinationId : null
          const t = a.transition as { type?: string; duration?: number } | null | undefined
          out.push({ fromBoard: b.header.id, fromNode: n.id, trigger, kind: String(a.navigation ?? "NAVIGATE"), toBoard: dest ? boardOf.get(dest) ?? null : null, toNode: dest && byId.has(dest) ? dest : null, ...(t && t.type ? { transition: { type: t.type, ...(typeof t.duration === "number" ? { duration: t.duration } : {}) } } : {}) })
        } else if (type === "URL") out.push({ fromBoard: b.header.id, fromNode: n.id, trigger, kind: "URL", toBoard: null, toNode: null, url: String(a.url ?? "") })
        else if (type === "BACK" || type === "CLOSE") out.push({ fromBoard: b.header.id, fromNode: n.id, trigger, kind: type, toBoard: null, toNode: null })
      }
    }
  }
  return out
}
