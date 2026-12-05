import type { MapPlane } from "./canvas/depth"
import type { DisplayNode } from "./structure-map-model"

/**
 * The plane of a displayed node of the server map. Open containers are the floor the cards stand on; a folded container
 * is a card of its own: a folded table or queue group is data, the folded outside services stand outside, every other
 * folded group or service is part of the API plane.
 */
export function planeOf(node: Pick<DisplayNode, "type" | "collapsed" | "leaf" | "group">): MapPlane {
  if (node.type === "unit") return node.collapsed ? "api" : "floor"
  if (node.type === "group") {
    if (!node.collapsed) return "floor"
    return node.group?.kind === "table" || node.group?.kind === "queue" ? "data" : node.group?.kind === "service" ? "outside" : "api"
  }
  switch (node.leaf?.kind) {
    case "app": return "client"
    case "service": return "outside"
    case "table":
    case "queue": return "data"
    default: return "api"
  }
}
