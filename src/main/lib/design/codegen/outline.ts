/** The outline of a board for a brief: one line per node (id, type, name, size, text), indented by depth. Pure. */
import { flattenResolved, resolveBoard } from "../../../../shared/design-canvas/render"
import type { Board, CanvasDocument } from "../../../../shared/design-canvas/model"

export function outlineOf(board: Board, doc: Pick<CanvasDocument, "boards" | "variables">, maxLines = 80): string {
  const rows = flattenResolved(resolveBoard(board, { doc })).filter((r) => !r.n.id.startsWith("I"))
  const lines = rows.slice(0, maxLines).map(({ n, depth }) => {
    const size = n.w !== undefined && n.h !== undefined ? ` ${Math.round(n.w)}x${Math.round(n.h)}` : ""
    const text = n.type === "TEXT" && n.characters ? ` "${n.characters.replace(/\s+/g, " ").slice(0, 40)}"` : ""
    const go = n.gora?.go ? ` go=${n.gora.go}` : ""
    const gb = n.gora?.bind
    const bind = gb ? ` bind=${typeof gb === "string" ? gb : [gb.kind, gb.endpoint].filter(Boolean).join(" ")}` : ""
    return `${"  ".repeat(Math.min(depth, 8))}${n.id} ${n.type} ${JSON.stringify(n.name).slice(0, 40)}${size}${text}${go}${bind}`
  })
  if (rows.length > maxLines) lines.push(`(+${rows.length - maxLines} more nodes)`)
  return lines.join("\n")
}
