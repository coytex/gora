/**
 * A re-import must not cost the owner what Gora added. The importer builds the document from Figma again; this puts the Gora layer back
 * by node id: `gora` (role, bind, go, data, note, icon) of every node that is still there, the screen link and status of a board,
 * the nodes made in Gora (ids that are not Figma's) whose parent still exists. Boards and variables the new file does not mention stay.
 * What cannot be put back (the node is gone from Figma) is counted and listed, never dropped quietly. Pure.
 */
import type { Board, CanvasDocument, CanvasNode, PageInfo, VariableCollection } from "../../../shared/design-canvas/model"

/** An id Figma wrote (`12:34`, `I12:34;56:78`, the synthetic `12:34~board`); everything else was made in Gora. */
export const isFigmaId = (id: string): boolean => /^I?\d+:\d+(?:;\d+:\d+)*(?:~board)?$/.test(id)
const hasGora = (n: CanvasNode): boolean => !!n.gora && Object.keys(n.gora).length > 0

export interface MergeStats {
  boardsNew: number
  boardsUpdated: number
  boardsKept: number
  goraKept: number
  nodesAdded: number
  /** Gora layers and Gora-made nodes whose place is gone from Figma. */
  lost: Array<{ board: string; node: string; name: string; why: "node-gone" | "parent-gone" }>
  linksKept: number
}

export function mergeImport(old: CanvasDocument | null, fresh: CanvasDocument): { doc: CanvasDocument; stats: MergeStats } {
  const stats: MergeStats = { boardsNew: 0, boardsUpdated: 0, boardsKept: 0, goraKept: 0, nodesAdded: 0, lost: [], linksKept: 0 }
  if (!old) { stats.boardsNew = fresh.boards.length; return { doc: fresh, stats } }
  const oldBoards = new Map(old.boards.map((b) => [b.header.id, b] as const))
  const freshIds = new Set(fresh.boards.map((b) => b.header.id))
  const boards: Board[] = []
  for (const nb of fresh.boards) {
    const ob = oldBoards.get(nb.header.id)
    if (!ob) { boards.push(nb); stats.boardsNew++; continue }
    boards.push(mergeBoard(ob, nb, stats))
    stats.boardsUpdated++
  }
  for (const ob of old.boards) if (!freshIds.has(ob.header.id)) { boards.push(ob); stats.boardsKept++ }

  // pages: the old directory of a page stays (its files do not move); new pages get a free one
  const pages: PageInfo[] = old.index.pages.map((p) => ({ ...p }))
  const dirs = new Set(pages.map((p) => p.dir))
  for (const p of fresh.index.pages) {
    const at = pages.findIndex((x) => x.id === p.id)
    if (at >= 0) pages[at] = { ...p, dir: pages[at]!.dir }
    else { let dir = p.dir; for (let k = 2; dirs.has(dir); k++) dir = `${p.dir.slice(0, 70)}-${k}`; dirs.add(dir); pages.push({ ...p, dir }) }
  }
  const collections = new Map<string, VariableCollection>(old.variables.collections.map((c) => [c.id, c] as const))
  for (const c of fresh.variables.collections) collections.set(c.id, c)
  const doc: CanvasDocument = {
    index: { ...fresh.index, pages },
    boards,
    variables: { collections: [...collections.values()] },
    components: { ...old.components, ...fresh.components },
    styles: { ...old.styles, ...fresh.styles },
  }
  return { doc, stats }
}

function mergeBoard(ob: Board, nb: Board, stats: MergeStats): Board {
  const oldById = new Map(ob.nodes.map((n) => [n.id, n] as const))
  const freshById = new Map(nb.nodes.map((n) => [n.id, n] as const))
  const nodes: CanvasNode[] = nb.nodes.map((n) => {
    const o = oldById.get(n.id)
    if (o && hasGora(o)) { stats.goraKept++; return { ...n, gora: { ...o.gora } } }
    return n
  })
  // the nodes made in Gora: re-added in their old order once their parent is there
  const mine = ob.nodes.filter((n) => !isFigmaId(n.id) && !freshById.has(n.id))
  const have = new Set(nodes.map((n) => n.id))
  let pending = mine
  for (let round = 0; round < 50 && pending.length; round++) {
    const next: CanvasNode[] = []
    for (const n of pending) {
      if (n.p !== undefined && have.has(n.p)) { nodes.push(n); have.add(n.id); stats.nodesAdded++ } else next.push(n)
    }
    if (next.length === pending.length) break
    pending = next
  }
  for (const n of pending) stats.lost.push({ board: ob.header.id, node: n.id, name: n.name, why: "parent-gone" })
  // a Gora layer on a Figma node that is gone from the file
  for (const o of ob.nodes) if (isFigmaId(o.id) && !freshById.has(o.id) && hasGora(o)) stats.lost.push({ board: ob.header.id, node: o.id, name: o.name, why: "node-gone" })
  const header = { ...nb.header, ...(ob.header.screen ? { screen: ob.header.screen } : {}), ...(ob.header.status ? { status: ob.header.status } : {}) }
  if (ob.header.screen) stats.linksKept++
  return { header, nodes }
}
