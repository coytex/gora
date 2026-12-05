/**
 * Our layout tree <-> dockview's serialized form. Type-only imports of dockview: this file runs in tests and in the
 * renderer without pulling the engine in.
 *
 * Dockview's grid: the root is a branch whose `orientation` (HORIZONTAL = children side by side) says how ITS children
 * lie, and `size` of every node is its extent along the axis of the node's PARENT (the root's own size is the height).
 * A child branch lies across its parent. This is dockview's convention, checked against `toJSON()` of a real instance
 * in dock-engine.test.tsx.
 */
import type { SerializedDockview } from "dockview-core"
import { type LayoutNode, type SplitDir, type SplitItem, group, normalizeTree, split } from "./dock-layout-v2"
import { type TabId, isTabId } from "./dock-model"

/** The id of the content component every panel uses. */
export const DOCK_PANEL_COMPONENT = "dock-tab"

type GridObject = SerializedDockview["grid"]["root"]

const flip = (dir: SplitDir): SplitDir => (dir === "row" ? "col" : "row")

/** `total` px split by weights; every share is at least 1 px and the shares add up to `total` exactly. */
export function distribute(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0) || 1
  const out = weights.map((w) => Math.max(1, Math.floor((total * w) / sum)))
  const drift = Math.round(total) - out.reduce((a, b) => a + b, 0)
  out[out.length - 1] = Math.max(1, out[out.length - 1] + drift)
  return out
}

interface Box {
  w: number
  h: number
}

/** Our tree as a dockview layout for a box of `width × height` px. Group ids are `g1`, `g2`, ... in reading order. */
export function treeToDockview(tree: LayoutNode, width: number, height: number): SerializedDockview {
  const w = Math.max(1, Math.round(width))
  const h = Math.max(1, Math.round(height))
  let nextGroup = 0
  const panels: SerializedDockview["panels"] = {}

  const build = (node: LayoutNode, box: Box, parent: SplitDir): GridObject => {
    // The extent of this node along its parent's axis
    const size = parent === "row" ? box.w : box.h
    if (node.t === "g") {
      for (const tab of node.tabs) panels[tab] = { id: tab, contentComponent: DOCK_PANEL_COMPONENT, title: tab }
      return {
        type: "leaf",
        data: { views: [...node.tabs], activeView: node.active ?? node.tabs[0], id: `g${++nextGroup}` },
        size,
      }
    }
    return { type: "branch", data: children(node.dir, node.items, box), size }
  }

  const children = (dir: SplitDir, items: SplitItem[], box: Box): GridObject[] => {
    const shares = distribute(dir === "row" ? box.w : box.h, items.map((i) => i.size))
    return items.map((item, i) => build(item.n, dir === "row" ? { w: shares[i], h: box.h } : { w: box.w, h: shares[i] }, dir))
  }

  const box = { w, h }
  const data: GridObject[] = tree.t === "s" && tree.dir === "row" ? children("row", tree.items, box) : [build(tree, box, "row")]
  return {
    grid: { root: { type: "branch", data, size: h }, width: w, height: h, orientation: "HORIZONTAL" as SerializedDockview["grid"]["orientation"] },
    panels,
  }
}

/** Dockview's layout as our tree. Panels that are not catalog tabs are ignored (floating and popout groups too). */
export function dockviewToTree(json: SerializedDockview): LayoutNode | null {
  const rootDir: SplitDir = String(json.grid.orientation).toUpperCase() === "VERTICAL" ? "col" : "row"

  const read = (obj: GridObject, parent: SplitDir): SplitItem | null => {
    const size = typeof obj.size === "number" && obj.size > 0 ? obj.size : 1
    if (obj.type === "leaf") {
      const data = obj.data as { views?: unknown; activeView?: unknown }
      const tabs = Array.isArray(data.views) ? data.views.filter((v): v is TabId => isTabId(v)) : []
      if (tabs.length === 0) return null
      const active = isTabId(data.activeView) ? data.activeView : undefined
      return { n: group(tabs, active), size }
    }
    const dir = flip(parent)
    const items = (obj.data as GridObject[]).map((c) => read(c, dir)).filter((i): i is SplitItem => !!i)
    return items.length ? { n: split(dir, items), size } : null
  }

  const items = (json.grid.root.data as GridObject[]).map((c) => read(c, rootDir)).filter((i): i is SplitItem => !!i)
  return normalizeTree(items.length ? split(rootDir, items) : null)
}

/** The group ids of a serialized dockview, in reading order: used to tell which group is which after a reload. */
export function dockviewGroupIds(json: SerializedDockview): string[] {
  const out: string[] = []
  const walk = (obj: GridObject) => {
    if (obj.type === "leaf") out.push((obj.data as { id: string }).id)
    else for (const c of obj.data as GridObject[]) walk(c)
  }
  walk(json.grid.root)
  return out
}
