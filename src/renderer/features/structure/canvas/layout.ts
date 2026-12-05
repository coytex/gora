/**
 * Layout of the map and the data view, every size the same way. Pure, synchronous and deterministic.
 *
 * Columns left to right: what calls stands to the left of what is called; things that depend on each other in a
 * circle share one rank. A rank too tall for the panel is wrapped into several columns, an open group too tall for it
 * into several columns of members; of the ways to wrap, the one that shows the map biggest in the panel wins.
 * Inside a column the cards share one left edge and the members of a group keep their order.
 *
 * Lines are orthogonal and run in the channels between the columns, every bundle on a lane of its own. A bundle is
 * the lines of one card that say the same thing (all «меняет» into one file, all «вызывает» out of one app): they
 * share a trunk and one label right at that card. Lines that have neither end in common never share a stretch.
 * A line that has to pass a column does it in the gap between two cards. A label sits on the stub of its own port,
 * next to the card, where no other line runs.
 */
export interface Pt { x: number; y: number }
export interface Rect extends Pt { w: number; h: number }
export interface LayoutSpecNode {
  id: string
  w: number
  h: number
  /** A compound node: its members are laid out inside it. */
  children?: LayoutSpecNode[]
}
export interface LayoutSpecEdge {
  id: string
  from: string
  to: string
  /** `text` lets the lines of one card that say the same share one label. */
  label?: { w: number; h: number; text?: string }
}
export interface LayoutResult {
  /** Position and size; for a member of a compound node relative to its container (containers nest), else absolute. */
  nodes: Map<string, Rect>
  /** Orthogonal polyline in absolute coordinates, from the source to the target, plus the label box when the edge has one. */
  edges: Map<string, { points: Pt[]; label?: Rect }>
}
export interface LayoutOptions {
  /** Width / height of the panel: the layout wraps toward the shape that shows it biggest there. Without it nothing is wrapped. */
  aspect?: number
}

/** Longest line of an edge label, in characters; a longer text stands in two lines. */
const LABEL_LINE = 22
/**
 * The box of an edge label (11 px text): one line, or two for a long text, cut at the space nearest to its middle;
 * a line that is still too long ends in an ellipsis. `text` comes back with the line break in it.
 */
let measureCtx: CanvasRenderingContext2D | null | undefined
const measured = new Map<string, number>()
/** Width of a label line at 11 px in the app font: measured on a canvas, estimated where there is none (tests). */
function textWidth(line: string): number {
  try {
    if (measureCtx === undefined) {
      measureCtx = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d")
    }
    if (measureCtx) {
      const family = getComputedStyle(document.body).fontFamily || "sans-serif"
      measureCtx.font = `11px ${family}`
      const key = `${family}|${line}`
      let w = measured.get(key)
      if (w === undefined) { w = measureCtx.measureText(line).width; if (w > 0) measured.set(key, w) }
      if (w > 0) return w
    }
  } catch { /* no canvas: the estimate below */ }
  return line.length * 6.2
}

export function labelBox(text: string): { text: string; w: number; h: number } {
  const clip = (line: string) => (line.length > LABEL_LINE + 4 ? `${line.slice(0, LABEL_LINE + 3)}…` : line)
  let lines = [text]
  if (text.length > LABEL_LINE) {
    const middle = text.length / 2
    let cut = -1
    for (let i = 0; i < text.length; i++) if (text[i] === " " && (cut < 0 || Math.abs(i - middle) < Math.abs(cut - middle))) cut = i
    lines = cut > 0 ? [text.slice(0, cut), text.slice(cut + 1)] : [text.slice(0, LABEL_LINE), text.slice(LABEL_LINE)]
  }
  lines = lines.map(clip)
  return { text: lines.join("\n"), w: Math.ceil(Math.max(...lines.map(textWidth)) + 16), h: 4 + 14 * lines.length }
}

/** Height of the header a container draws (`h-7` in the map and the data view). */
export const DRAWN_HEADER = 28
/**
 * Space above the members of a compound node for its header: the drawn header is 28 px, and a member card may travel
 * up to 14 px toward it with the pointer (see structure-depth), so the header stays readable under any parallax.
 */
export const GROUP_HEADER = 48
export const GROUP_PAD = 14
/** The band a container's ports stand in: below the title row (and clear of the corner radius), not on it. */
const CONTAINER_BAND = DRAWN_HEADER + 40
/** Where the ports of a holder may start, measured from its top: under the title row for a container. */
const bandStart = (h: { container: boolean }): number => (h.container ? DRAWN_HEADER + 8 : 4)
/** Every card and every passing line starts on this grid, so rows line up across the columns. */
const GRID = 12
const GAP_Y = 24
const GAP_X = 28
/** Distance between two lanes of a channel. */
const LANE = 8
/** Free space between a lane and the cards (or the group border) beside the channel. */
const CLEAR = 14
const LABEL_PAD = 10
const MIN_CHANNEL = 44
const LOOSE_GAP = 48
/** A wrapped column is never lower than this. */
const MIN_CAP = 330
const DEFAULT_ASPECT = 1.5

const snap = (v: number): number => Math.ceil((v - 1e-6) / GRID) * GRID

// ---- what the engine works with ----

/** Something a line can end at: a card, or the header of a container. */
interface Holder {
  id: string
  spec: LayoutSpecNode
  container: boolean
  level: number
  colL: number
  colR: number
  x: number
  w: number
  top: number
  h: number
  /** Height of the band the ports stand in: the card, or the drawn header. */
  band: number
  L: Port[]
  R: Port[]
  /** The unit of the column this holder moves with (none for a group that spans columns). */
  item: Item | null
  parent?: Holder
  multi?: Multi
}
interface Port {
  kind: "port"
  holder: Holder
  side: "L" | "R"
  role: "in" | "out"
  routes: Route[]
  y: number
  /** All its lines say the same: a label on its stub names every one of them. */
  text?: string
  size?: { w: number; h: number }
  /** `off`: how far from the card the box starts — past the label of the port next to it when the two would touch. */
  label?: { w: number; h: number; off: number }
}
/** A line passing a column between two cards. `inside`: in a group that spans columns and holds an end of the line, between its members. */
interface Dummy { kind: "dummy"; col: number; y: number; net: Net; inside: boolean }
type Pin = Port | Dummy
interface Route {
  edge: LayoutSpecEdge
  /** The ends by column: `lo` leaves on its right side; `hi` is entered on its left (on its right when both share a column). */
  lo: Holder
  hi: Holder
  pl: Port
  ph: Port
  /** The source is `lo`. */
  forward: boolean
  turn: boolean
  net: Net
}
/** The lines of one port of one card: they share a trunk. */
interface Net { hub: Port; routes: Route[]; dummies: Map<number, Dummy>; segs: Map<number, Seg> }
/** A net inside one channel: pins on the left and on the right, joined by one lane. */
interface Seg { net: Net; L: Pin[]; R: Pin[]; lo: number; hi: number; x: number; track: boolean }
type Item = { kind: "node"; holder: Holder } | Dummy
interface Column { index: number; items: Item[]; multi?: Multi; depth: number; cardW: number; w: number; x: number; offset: number; base: number; height: number }
/** An open group that stands in several columns. */
interface Multi { holder: Holder; cols: Column[]; bottom: number }
type ColumnPlan = { nodes: LayoutSpecNode[] } | { group: LayoutSpecNode; parts: LayoutSpecNode[][] }

interface Arranged { rects: Map<string, Rect>; edges: Map<string, { points: Pt[]; label?: Rect }>; w: number; h: number; columns: number }

// ---- ranks ----

/**
 * Rank of every linked top-level node. Nodes on a common circle share a rank; otherwise a node stands one rank after
 * the last of those that lead to it, and a node nothing leads to right before the first it leads to.
 */
function rankNodes(ids: readonly string[], links: readonly { from: string; to: string }[]): Map<string, number> {
  const index = new Map(ids.map((id, i) => [id, i]))
  const out: number[][] = ids.map(() => [])
  for (const l of links) out[index.get(l.from)!]!.push(index.get(l.to)!)
  // Tarjan, iterative: a big map must not depend on the call stack
  const n = ids.length
  const low = new Int32Array(n)
  const num = new Int32Array(n).fill(-1)
  const comp = new Int32Array(n).fill(-1)
  const onStack = new Uint8Array(n)
  const stack: number[] = []
  let counter = 0
  let comps = 0
  for (let root = 0; root < n; root++) {
    if (num[root] !== -1) continue
    const work: { v: number; next: number }[] = [{ v: root, next: 0 }]
    num[root] = low[root] = counter++
    stack.push(root)
    onStack[root] = 1
    while (work.length) {
      const top = work[work.length - 1]!
      const succ = out[top.v]!
      if (top.next < succ.length) {
        const w = succ[top.next++]!
        if (num[w] === -1) {
          num[w] = low[w] = counter++
          stack.push(w)
          onStack[w] = 1
          work.push({ v: w, next: 0 })
        } else if (onStack[w]) low[top.v] = Math.min(low[top.v]!, num[w]!)
      } else {
        work.pop()
        const parent = work[work.length - 1]
        if (parent) low[parent.v] = Math.min(low[parent.v]!, low[top.v]!)
        if (low[top.v] === num[top.v]) {
          for (;;) {
            const w = stack.pop()!
            onStack[w] = 0
            comp[w] = comps
            if (w === top.v) break
          }
          comps += 1
        }
      }
    }
  }
  // Components come out sinks first: walk them backwards for the longest path
  const preds: Set<number>[] = Array.from({ length: comps }, () => new Set<number>())
  const succs: Set<number>[] = Array.from({ length: comps }, () => new Set<number>())
  for (let v = 0; v < n; v++) for (const w of out[v]!) if (comp[v] !== comp[w]) { preds[comp[w]!]!.add(comp[v]!); succs[comp[v]!]!.add(comp[w]!) }
  const rank = new Int32Array(comps)
  for (let c = comps - 1; c >= 0; c--) for (const p of preds[c]!) rank[c] = Math.max(rank[c]!, rank[p]! + 1)
  for (let c = 0; c < comps; c++) {
    if (preds[c]!.size > 0 || succs[c]!.size === 0) continue
    rank[c] = Math.min(...[...succs[c]!].map((s) => rank[s]!)) - 1
  }
  return new Map(ids.map((id, i) => [id, rank[comp[i]!]!]))
}

/** A rough height of a node in a column, the gap under it included. */
function roughHeight(node: LayoutSpecNode): number {
  if (!node.children?.length) return snap(node.h + GAP_Y)
  return GROUP_HEADER + node.children.reduce((sum, c) => sum + roughHeight(c), 0) + GROUP_PAD
}

/** Cuts a list into `count` runs of about the same height, in order. */
function runs<T>(list: readonly T[], count: number, height: (item: T) => number): T[][] {
  const total = list.reduce((sum, item) => sum + height(item), 0)
  const out: T[][] = [[]]
  let filled = 0
  for (const item of list) {
    const h = height(item)
    const share = (total * out.length) / count
    if (out[out.length - 1]!.length > 0 && out.length < count && filled + h / 2 > share) out.push([])
    out[out.length - 1]!.push(item)
    filled += h
  }
  return out
}

/** The columns of the map under a height limit: every rank in as many columns as it needs. */
function planColumns(ranks: readonly LayoutSpecNode[][], cap: number): ColumnPlan[] {
  const out: ColumnPlan[] = []
  for (const rank of ranks) {
    const plain: LayoutSpecNode[] = []
    const wide: ColumnPlan[] = []
    for (const node of rank) {
      const kids = node.children ?? []
      const body = kids.reduce((sum, c) => sum + roughHeight(c), 0)
      const room = Math.max(cap - GROUP_HEADER - GROUP_PAD, 200)
      if (kids.length >= 2 && body > room * 1.15) wide.push({ group: node, parts: runs(kids, Math.min(kids.length, Math.ceil(body / room)), roughHeight) })
      else plain.push(node)
    }
    if (plain.length) {
      const total = plain.reduce((sum, node) => sum + roughHeight(node), 0)
      for (const nodes of runs(plain, Math.min(plain.length, Math.max(1, Math.ceil(total / (cap * 1.08)))), roughHeight)) out.push({ nodes })
    }
    out.push(...wide)
  }
  return out
}

/** The height limits worth trying: every way to cut some rank into equal columns. */
function candidateCaps(ranks: readonly LayoutSpecNode[][], aspect: number, budget: number): number[] {
  const heights = ranks.map((rank) => rank.reduce((sum, node) => sum + roughHeight(node), 0))
  const caps = new Set<number>()
  for (const h of heights) for (let parts = 2; parts <= 12 && h / parts >= MIN_CAP; parts++) caps.add(Math.ceil(h / parts / GRID) * GRID)
  // a first guess at how big each would show, to try the promising ones only
  const guess = (cap: number) => {
    let columns = 0
    let tallest = 0
    for (const h of heights) {
      const parts = h > cap * 1.08 ? Math.ceil(h / (cap * 1.08)) : 1
      columns += parts
      tallest = Math.max(tallest, h / parts)
    }
    return Math.min(aspect / (columns * 340), 1 / (tallest * 1.1))
  }
  const sorted = [...caps].sort((a, b) => guess(b) - guess(a)).slice(0, budget - 1)
  return [Infinity, ...sorted.sort((a, b) => b - a)]
}

// ---- one arrangement under a height limit ----

function arrange(edges: readonly LayoutSpecEdge[], ranks: readonly LayoutSpecNode[][], cap: number): Arranged {
  const holders = new Map<string, Holder>()
  const cols: Column[] = []
  const newColumn = (): Column => { const c: Column = { index: cols.length, items: [], depth: 0, cardW: 0, w: 0, x: 0, offset: 0, base: 0, height: 0 }; cols.push(c); return c }
  const register = (node: LayoutSpecNode, level: number, col: Column, item: Item | null, parent?: Holder): Holder => {
    const container = !!node.children?.length
    const holder: Holder = { id: node.id, spec: node, container, level, colL: col.index, colR: col.index, x: 0, w: node.w, top: 0, h: node.h, band: container ? CONTAINER_BAND : node.h, L: [], R: [], item, parent }
    holders.set(node.id, holder)
    if (container) for (const child of node.children!) register(child, level + 1, col, item, holder)
    else { col.depth = Math.max(col.depth, level); col.cardW = Math.max(col.cardW, node.w) }
    return holder
  }
  /** Stacks a node and what is in it from `y` down; returns its bottom. Tops are local to the column. */
  const place = (node: LayoutSpecNode, y: number): number => {
    const holder = holders.get(node.id)!
    const top = snap(y)
    holder.top = top
    if (!holder.container) return top + node.h
    let cursor = top + GROUP_HEADER
    for (const child of node.children!) cursor = place(child, cursor) + GAP_Y
    holder.h = cursor - GAP_Y + GROUP_PAD - top
    return top + holder.h
  }
  for (const plan of planColumns(ranks, cap)) {
    if ("nodes" in plan) {
      const col = newColumn()
      for (const node of plan.nodes) {
        const item: Item = { kind: "node", holder: undefined as unknown as Holder }
        item.holder = register(node, 0, col, item)
        col.items.push(item)
      }
      continue
    }
    // a group over several columns: its members stand at the top of each, in their order
    const first = cols.length
    const partCols = plan.parts.map(() => newColumn())
    const holder: Holder = { id: plan.group.id, spec: plan.group, container: true, level: 0, colL: first, colR: first + partCols.length - 1, x: 0, w: 0, top: 0, h: 0, band: CONTAINER_BAND, L: [], R: [], item: null }
    holders.set(plan.group.id, holder)
    const multi: Multi = { holder, cols: partCols, bottom: 0 }
    holder.multi = multi
    plan.parts.forEach((part, k) => {
      const col = partCols[k]!
      col.multi = multi
      col.depth = 1
      for (const member of part) {
        const item: Item = { kind: "node", holder: undefined as unknown as Holder }
        item.holder = register(member, 1, col, item, holder)
        col.items.push(item)
      }
    })
  }
  if (cols.length === 0) return { rects: new Map(), edges: new Map(), w: 0, h: 0, columns: 0 }

  // ---- lines: which side of which card, which port, which bundle ----
  const routes: Route[] = []
  interface Said { holder: Holder; side: "L" | "R"; role: "in" | "out"; text?: string; ends: { route: Route; source: boolean }[] }
  const sides = new Map<string, Map<string, Said>>()
  const endOf = (route: Route, holder: Holder, side: "L" | "R", source: boolean) => {
    const role: "in" | "out" = source ? "out" : "in"
    const text = route.edge.label ? (route.edge.label.text ?? `\u0001${route.edge.id}`) : undefined
    const at = `${holder.id}\u0000${side}`
    const key = `${role}\u0000${text ?? ""}`
    const groups = sides.get(at) ?? new Map<string, Said>()
    sides.set(at, groups)
    const group: Said = groups.get(key) ?? { holder, side, role, text, ends: [] }
    groups.set(key, group)
    group.ends.push({ route, source })
  }
  for (const edge of edges) {
    const a = holders.get(edge.from)
    const b = holders.get(edge.to)
    if (!a || !b || a === b) continue
    let route: Route
    const blank = undefined as unknown as Port
    if (a.colR < b.colL) route = { edge, lo: a, hi: b, pl: blank, ph: blank, forward: true, turn: false, net: undefined as unknown as Net }
    else if (b.colR < a.colL) route = { edge, lo: b, hi: a, pl: blank, ph: blank, forward: false, turn: false, net: undefined as unknown as Net }
    else if (a.colR === b.colR) route = { edge, lo: a, hi: b, pl: blank, ph: blank, forward: true, turn: true, net: undefined as unknown as Net }
    else continue
    routes.push(route)
    endOf(route, route.lo, "R", route.forward)
    endOf(route, route.hi, route.turn ? "R" : "L", !route.forward)
  }
  const maxPorts = (holder: Holder) => Math.max(1, Math.floor((holder.band - bandStart(holder) - 4) / GRID) + 1)
  for (const groups of sides.values()) {
    let list = [...groups.values()]
    const { holder, side } = list[0]!
    if (list.length > maxPorts(holder)) {
      // too many things said on one side: one port for what comes in, one for what goes out
      const byRole = new Map<string, Said>()
      for (const g of list) {
        const merged = byRole.get(g.role)
        if (!merged) byRole.set(g.role, { ...g, ends: [...g.ends] })
        else { merged.ends.push(...g.ends); if (merged.text !== g.text) merged.text = undefined }
      }
      list = [...byRole.values()]
    }
    for (const g of list) {
      const labelled = g.ends.every((e) => e.route.edge.label)
      const port: Port = { kind: "port", holder, side, role: g.role, routes: g.ends.map((e) => e.route), y: 0, text: labelled ? g.text : undefined }
      if (port.text !== undefined) port.size = { w: Math.max(...g.ends.map((e) => e.route.edge.label!.w)), h: Math.max(...g.ends.map((e) => e.route.edge.label!.h)) }
      holder[side].push(port)
      for (const e of g.ends) { if (e.source === e.route.forward) e.route.pl = port; else e.route.ph = port }
    }
  }
  // The bundle of a line is the port with more lines of its two; a tie goes to the target
  const nets = new Map<Port, Net>()
  const busy = (holder: Holder, side: "L" | "R", role: "in" | "out") => holder[side].reduce((sum, p) => sum + (p.role === role ? p.routes.length : 0), 0)
  for (const route of routes) {
    const source = route.forward ? route.pl : route.ph
    const target = route.forward ? route.ph : route.pl
    const hub = busy(target.holder, target.side, "in") >= busy(source.holder, source.side, "out") ? target : source
    const net: Net = nets.get(hub) ?? { hub, routes: [], dummies: new Map(), segs: new Map() }
    nets.set(hub, net)
    net.routes.push(route)
    route.net = net
  }
  const channels: Seg[][] = cols.map(() => [])
  const uniq = <T,>(list: T[]): T[] => [...new Set(list)]
  for (const net of nets.values()) {
    const hub = net.hub
    const leaf = (route: Route) => (route.pl === hub ? route.ph : route.pl)
    const dummy = (col: number): Dummy => {
      let d = net.dummies.get(col)
      if (!d) {
        // between the members of a group over columns only when every line that passes here has an end in that group
        const group = cols[col]!.multi?.holder
        const within = (h: Holder | undefined): boolean => !!h && (h === group || within(h.parent))
        const passing = net.routes.filter((r) => (hub.side === "R" ? leaf(r).side === "L" && leaf(r).holder.colL > col : leaf(r).holder.colR < col))
        d = { kind: "dummy", col, y: 0, net, inside: !!group && passing.every((r) => within(r.lo) || within(r.hi)) }
        net.dummies.set(col, d)
        cols[col]!.items.push(d)
      }
      return d
    }
    const add = (channel: number, L: Pin[], R: Pin[]) => {
      const seg: Seg = { net, L: uniq(L), R: uniq(R), lo: 0, hi: 0, x: 0, track: false }
      net.segs.set(channel, seg)
      channels[channel]!.push(seg)
    }
    if (hub.side === "R") {
      const from = hub.holder.colR
      const turns = net.routes.filter((r) => leaf(r).side === "R").map(leaf)
      const ahead = net.routes.filter((r) => leaf(r).side === "L").map(leaf)
      const far = Math.max(from, ...ahead.map((p) => p.holder.colL))
      for (let j = from; j <= Math.max(from, far - 1); j++) {
        add(j, j === from ? [hub, ...turns] : [dummy(j)], [...ahead.filter((p) => p.holder.colL === j + 1), ...(far > j + 1 ? [dummy(j + 1)] : [])])
      }
    } else {
      const to = hub.holder.colL
      const leaves = net.routes.map(leaf)
      const near = Math.min(...leaves.map((p) => p.holder.colR))
      for (let j = near; j <= to - 1; j++) {
        add(j, [...leaves.filter((p) => p.holder.colR === j), ...(j > near ? [dummy(j)] : [])], j === to - 1 ? [hub] : [dummy(j + 1)])
      }
    }
  }

  // ---- rows: order inside the columns, then how high every column stands ----
  /**
   * Stacks the units of a column. The last time (`settled`) a passing line also looks at the column to its left: it
   * goes on straight from its own line there when it can, and never stands at the height of another bundle's line,
   * so the two cannot run into each other in the channel between.
   */
  const bans = new Map<Dummy, Set<number>>()
  const stack = (col: Column, settled = false): void => {
    if (!col.multi) { stackPart(col, settled, col.base - GAP_Y, null); return }
    // a group over columns: first its members and the lines between them, then, under its bottom, the lines that only pass
    const multi = col.multi
    multi.holder.top = col.base
    const ends = multi.cols.map((part) => stackPart(part, settled, part.base + GROUP_HEADER - GAP_Y, true))
    multi.bottom = Math.max(...ends) + GROUP_PAD
    multi.holder.h = multi.bottom - col.base
    for (const part of multi.cols) stackPart(part, settled, multi.bottom, false)
  }
  /** Stacks the units of one column from `start`; of a group over columns only the inside or only the outside ones. Returns the bottom. */
  const stackPart = (col: Column, settled: boolean, start: number, inside: boolean | null): number => {
    let bottom = start
    let line = -Infinity
    const before = new Map<number, Net>()
    if (settled) for (const item of cols[col.index - 1]?.items ?? []) if (item.kind === "dummy") before.set(item.y + cols[col.index - 1]!.offset - col.offset, item.net)
    for (const item of col.items) {
      if (inside !== null && (item.kind === "dummy" ? item.inside : true) !== inside) continue
      if (item.kind === "dummy") {
        let y = snap(Math.max(bottom + GRID, line + GRID))
        if (settled) {
          const own = [...before].find(([, net]) => net === item.net)?.[0]
          if (own !== undefined && own >= y && own - y <= GRID * 3) y = own
          while ((before.has(y) && before.get(y) !== item.net) || bans.get(item)?.has(y)) y += GRID
        }
        item.y = y
        line = y
      } else bottom = place(item.holder.spec, Math.max(bottom + GAP_Y, line + GRID))
    }
    if (inside !== true) col.height = Math.max(bottom, line, 0)
    return Math.max(bottom, line)
  }
  const pinY = (pin: Pin): number => (pin.kind === "dummy" ? pin.y + cols[pin.col]!.offset : pin.holder.top + cols[pin.holder.colL]!.offset + (bandStart(pin.holder) + pin.holder.band - 4) / 2)
  const itemOf = (pin: Pin): Item | null => (pin.kind === "dummy" ? pin : pin.holder.item)
  const itemTop = (item: Item): number => (item.kind === "dummy" ? item.y + cols[item.col]!.offset : item.holder.top + cols[item.holder.colL]!.offset)
  const itemHeight = (item: Item): number => (item.kind === "dummy" ? 0 : item.holder.h)
  const mean = (list: number[]): number => list.reduce((s, v) => s + v, 0) / list.length
  /** Sorts a column by where its neighbours on one side stand. */
  const settle = (col: Column, side: -1 | 1) => {
    const segs = channels[side < 0 ? col.index - 1 : col.index]
    // (the members of a group over columns keep their order; its passing lines are placed afterwards)
    if (!segs || col.items.length < 2 || col.multi) return
    const want = new Map<Item, { sum: number; n: number }>()
    for (const seg of segs) {
      const mine = side < 0 ? seg.R : seg.L
      const other = side < 0 ? seg.L : seg.R
      if (!other.length) continue
      const at = mean(other.map(pinY))
      for (const pin of mine) {
        const item = itemOf(pin)
        if (!item || (pin.kind === "port" && pin.holder.colL !== col.index)) continue
        const w = want.get(item) ?? { sum: 0, n: 0 }
        w.sum += at - (pinY(pin) - itemTop(item))
        w.n += 1
        want.set(item, w)
      }
    }
    const centre = new Map(col.items.map((item) => {
      const w = want.get(item)
      return [item, (w ? w.sum / w.n : itemTop(item)) + itemHeight(item) / 2]
    }))
    const was = new Map(col.items.map((item, i) => [item, i]))
    col.items.sort((a, b) => centre.get(a)! - centre.get(b)! || was.get(a)! - was.get(b)!)
    stack(col)
  }
  // a passing line starts next to the card it comes from
  for (const col of cols) stack(col)
  for (let sweep = 0; sweep < 6; sweep++) {
    if (sweep % 2 === 0) for (let c = 1; c < cols.length; c++) settle(cols[c]!, -1)
    else for (let c = cols.length - 2; c >= 0; c--) settle(cols[c]!, 1)
  }
  // Blocks (a column, or the columns of one group) stand beside what they are linked to, inside the tallest one's height
  const blockOf = (col: Column): Column[] => (col.multi ? col.multi.cols : [col])
  const blocks = [...new Set(cols.map((col) => blockOf(col)[0]!))].map((first) => blockOf(first))
  const blockHeight = (block: Column[]) => Math.max(...block.map((c) => c.height))
  const tallest = Math.max(...blocks.map(blockHeight))
  const raise = (final: boolean, placed: Set<Column>) => {
    for (const block of [...blocks].sort((a, b) => blockHeight(b) - blockHeight(a) || a[0]!.index - b[0]!.index)) {
      const inside = new Set(block)
      const pulls: number[] = []
      for (const col of block) for (const j of [col.index - 1, col.index]) for (const seg of channels[j] ?? []) {
        const mine = (j === col.index ? seg.L : seg.R).filter((p) => inside.has(cols[p.kind === "dummy" ? p.col : j === col.index ? p.holder.colR : p.holder.colL]!))
        const other = (j === col.index ? seg.R : seg.L).filter((p) => { const c = cols[p.kind === "dummy" ? p.col : p.holder.colL]!; return !inside.has(c) && (final || placed.has(c)) })
        if (mine.length && other.length) pulls.push(mean(other.map(pinY)) - mean(mine.map(pinY)))
      }
      const room = tallest - blockHeight(block)
      const now = block[0]!.offset
      const wanted = pulls.length ? now + mean(pulls) : room / 2
      const offset = Math.floor(Math.min(room, Math.max(0, wanted)) / GRID) * GRID
      for (const col of block) { col.offset = offset; placed.add(col) }
    }
  }
  raise(false, new Set())
  raise(true, new Set(cols))
  for (let sweep = 0; sweep < 2; sweep++) {
    if (sweep % 2 === 0) for (let c = 1; c < cols.length; c++) settle(cols[c]!, -1)
    else for (let c = cols.length - 2; c >= 0; c--) settle(cols[c]!, 1)
  }
  raise(true, new Set(cols))
  // A passing line takes the gap between two cards that is nearest to where it comes from and goes to
  for (let round = 0; round < 2; round++) {
    for (const col of cols) {
      const lines = col.items.filter((item): item is Dummy => item.kind === "dummy")
      if (!lines.length) continue
      const ideal = new Map<Dummy, number>()
      for (const j of [col.index - 1, col.index]) for (const seg of channels[j] ?? []) {
        const mine = (j === col.index ? seg.L : seg.R).find((p): p is Dummy => p.kind === "dummy" && p.col === col.index)
        const other = j === col.index ? seg.R : seg.L
        if (mine && other.length) ideal.set(mine, (ideal.get(mine) ?? 0) + mean(other.map(pinY)) / 2)
      }
      const cards = col.items.filter((item) => item.kind === "node")
      const merged: Item[] = []
      const sorted = [...lines].sort((a, b) => ideal.get(a)! - ideal.get(b)!)
      const waiting = col.multi ? sorted.filter((d) => d.inside) : sorted
      for (const card of cards) {
        const centre = itemTop(card) + itemHeight(card) / 2
        while (waiting.length && ideal.get(waiting[0]!)! < centre) merged.push(waiting.shift()!)
        merged.push(card)
      }
      merged.push(...waiting)
      if (col.multi) merged.push(...sorted.filter((d) => !d.inside))
      col.items = merged
      stack(col)
    }
  }
  // From here on everything is absolute: the offsets become the base the columns are stacked from
  for (const holder of holders.values()) holder.top += cols[holder.colL]!.offset
  for (const col of cols) {
    for (const item of col.items) if (item.kind === "dummy") item.y += col.offset
    col.base = col.offset
    col.offset = 0
  }
  for (const col of cols) stack(col, true)

  // ---- ports and channels; a passing line that would run into another line's stub moves, and it is done again ----
  const settleLines = () => {
  const unresolved: Dummy[] = []
  for (const holder of holders.values()) for (const port of [...holder.L, ...holder.R]) port.label = undefined
  const far = new Map<Port, Pin[]>()
  for (const segs of channels) for (const seg of segs) {
    const note = (mine: Pin[], other: Pin[]) => { for (const p of mine) if (p.kind === "port" && other.length) far.set(p, [...(far.get(p) ?? []), ...other.filter((o) => o !== p)]) }
    note(seg.L, seg.R.length ? seg.R : seg.L)
    note(seg.R, seg.L)
  }
  /** Ports of one side are apart, a label covers no other port, and two labels do not touch. */
  const sideOk = (ports: readonly Port[], holder: Holder): boolean => {
    for (let i = 0; i < ports.length; i++) {
      const p = ports[i]!
      if (p.y < holder.top + bandStart(holder) - 0.01 || p.y > holder.top + holder.band - 4 + 0.01) return false
      if (p.label && (p.y - p.label.h / 2 < holder.top - 7 || p.y + p.label.h / 2 > holder.top + holder.band + 7)) return false
      for (let k = i + 1; k < ports.length; k++) {
        const q = ports[k]!
        const gap = Math.abs(p.y - q.y)
        if (gap < 6 - 0.01) return false
        if (p.label && gap < p.label.h / 2 + 2) return false
        if (q.label && gap < q.label.h / 2 + 2) return false
        if (p.label && q.label && gap < (p.label.h + q.label.h) / 2 + 1 && p.label.off < q.label.off + q.label.w + LABEL_PAD && q.label.off < p.label.off + p.label.w + LABEL_PAD) return false
      }
    }
    return true
  }
  for (const holder of holders.values()) for (const side of ["L", "R"] as const) {
    const ports = holder[side]
    if (!ports.length) continue
    const middle = holder.top + (bandStart(holder) + holder.band - 4) / 2
    const aim = new Map(ports.map((p, i) => [p, { y: far.get(p)?.length ? mean(far.get(p)!.map(pinY)) : middle, i }]))
    ports.sort((a, b) => aim.get(a)!.y - aim.get(b)!.y || aim.get(a)!.i - aim.get(b)!.i)
    const pitch = ports.length > 1 ? Math.min(22, (holder.band - 4 - bandStart(holder)) / (ports.length - 1)) : 0
    ports.forEach((p, i) => { p.y = Math.round(middle + (i - (ports.length - 1) / 2) * pitch) })
  }
  // A port a few px off the line it continues moves onto it: no kink in a line that can be straight
  for (const holder of holders.values()) for (const side of ["L", "R"] as const) for (const port of holder[side]) {
    const was = port.y
    const near = (far.get(port) ?? []).map((p) => p.y).filter((y) => Math.abs(y - was) > 0.01 && Math.abs(y - was) <= 5).sort((a, b) => Math.abs(a - was) - Math.abs(b - was))[0]
    if (near === undefined) continue
    port.y = near
    if (!sideOk(holder[side], holder)) port.y = was
  }
  // One label per port whose lines all say the same; the ports with the most lines first
  const labelled = new Map<Route, Port>()
  const wanting = [...holders.values()].flatMap((h) => [...h.L, ...h.R]).filter((p) => p.text !== undefined)
  wanting.sort((a, b) => b.routes.length - a.routes.length || Number(b === b.routes[0]!.net.hub) - Number(a === a.routes[0]!.net.hub))
  for (const port of wanting) {
    const fresh = port.routes.filter((r) => !labelled.has(r))
    if (!fresh.length) continue
    const side = port.holder[port.side]
    port.label = { ...port.size!, off: 0 }
    if (!sideOk(side, port.holder)) {
      // beside the labels of the ports next to it, when it is only those it would touch
      const size = port.size!
      port.label.off = Math.max(0, ...side.filter((q) => q !== port && q.label && Math.abs(q.y - port.y) < (q.label.h + size.h) / 2 + 1).map((q) => q.label!.off + q.label!.w + LABEL_PAD))
      if (!sideOk(side, port.holder)) { port.label = undefined; continue }
    }
    for (const r of port.routes) if (!labelled.has(r)) labelled.set(r, port)
  }

  /** How far a passing line may move between the cards and the other passing lines around it. */
  const roomOf = (d: Dummy): { min: number; max: number } => {
    const col = cols[d.col]!
    const i = col.items.indexOf(d)
    const before = col.items[i - 1]
    const after = col.items[i + 1]
    let min = before ? (before.kind === "dummy" ? before.y + LANE : before.holder.top + before.holder.h + 8) : -Infinity
    let max = after ? (after.kind === "dummy" ? after.y - LANE : after.holder.top - 8) : Infinity
    if (col.multi) {
      const edge = col.multi.holder.top + col.multi.holder.h
      if (d.inside) { min = Math.max(min, col.multi.holder.top + DRAWN_HEADER + 8); max = Math.min(max, edge - 8) }
      else min = Math.max(min, edge + 8)
    }
    return { min, max }
  }

  // ---- channels: a lane for every bundle, as wide as its lanes and labels need ----
  const widths: number[] = []
  const labelBand = (p: Port) => ({ lo: p.y - p.label!.h / 2 - 2, hi: p.y + p.label!.h / 2 + 2, w: p.label!.off + p.label!.w + LABEL_PAD * 2 })
  cols.forEach((col, j) => {
    const segs = channels[j]!
    const next = cols[j + 1]
    if (!segs.length) { widths.push(next ? GAP_X : 0); return }
    const leftUse = new Map<Pin, Set<Net>>()
    const rightUse = new Map<Pin, Set<Net>>()
    for (const seg of segs) {
      for (const p of seg.L) leftUse.set(p, (leftUse.get(p) ?? new Set()).add(seg.net))
      for (const p of seg.R) rightUse.set(p, (rightUse.get(p) ?? new Set()).add(seg.net))
    }
    const yOf = (p: Pin) => p.y
    const segOf = new Map(segs.map((seg) => [seg.net, seg]))
    const straight = (net: Net) => { const seg = segOf.get(net)!; return seg.L.length === 1 && seg.R.length === 1 }
    /** A pin on the left and one on the right at the same height, of bundles that are not one line: their stubs could run into each other. */
    const clash = (l: Pin, r: Pin): boolean => {
      if (Math.abs(yOf(l) - yOf(r)) >= 5) return false
      for (const a of leftUse.get(l)!) for (const b of rightUse.get(r)!) {
        if (a === b) continue
        // one line straight from l to r shares its ends with the others there: nothing to run into
        if ((straight(a) && rightUse.get(r)!.has(a)) || (straight(b) && leftUse.get(l)!.has(b))) continue
        return true
      }
      return false
    }
    const clashes = (pin: Pin, left: boolean): boolean => {
      for (const other of (left ? rightUse : leftUse).keys()) if (left ? clash(pin, other) : clash(other, pin)) return true
      return false
    }
    const nudge = (pin: Pin, left: boolean): boolean => {
      const was = pin.y
      if (pin.kind === "dummy") {
        // a passing line of the next column may move inside its gap; one of this column is already drawn to the left
        if (left) return false
        const room = roomOf(pin)
        for (const d of [-6, 6, -4, 4, -8, 8]) {
          pin.y = was + d
          if (pin.y >= room.min && pin.y <= room.max && !clashes(pin, left)) return true
        }
        pin.y = was
        return false
      }
      for (const d of [6, -6, 4, -4, 9, -9, 3, -3]) {
        pin.y = was + d
        if (sideOk(pin.holder[pin.side], pin.holder) && !clashes(pin, left)) return true
      }
      pin.y = was
      return false
    }
    for (const r of rightUse.keys()) for (const l of leftUse.keys()) if (clash(l, r)) { if (!nudge(r, false) && !nudge(l, true)) { const d = r.kind === "dummy" ? r : l.kind === "dummy" ? l : null; if (d) unresolved.push(d) } }
    const tracks: Seg[] = []
    for (const seg of segs) {
      const ys = [...seg.L, ...seg.R].map(yOf)
      seg.lo = Math.min(...ys)
      seg.hi = Math.max(...ys)
      seg.track = seg.hi - seg.lo > 0.5
      if (seg.track) tracks.push(seg)
    }
    /** What it costs to run a's lane left of b's: crossings, and stubs that would run into each other. */
    const cost = (a: Seg, b: Seg): number => {
      if (a.hi < b.lo - LANE || b.hi < a.lo - LANE) return 0
      let n = 0
      for (const p of b.L) { const y = yOf(p); if (y > a.lo && y < a.hi && !a.L.includes(p)) n += 1 }
      for (const p of a.R) { const y = yOf(p); if (y > b.lo && y < b.hi && !b.R.includes(p)) n += 1 }
      for (const l of b.L) for (const r of a.R) if (Math.abs(yOf(l) - yOf(r)) < 5) n += 1000
      return n
    }
    tracks.sort((a, b) => a.lo - b.lo || a.hi - b.hi)
    const order: Seg[] = []
    for (const seg of tracks) {
      // the place among the lanes already there that costs the least
      let total = order.reduce((sum, other) => sum + cost(seg, other), 0)
      let best = total
      let at = 0
      for (let i = 0; i < order.length; i++) {
        total += cost(order[i]!, seg) - cost(seg, order[i]!)
        if (total < best) { best = total; at = i + 1 }
      }
      order.splice(at, 0, seg)
    }
    const leftLabels = labelledPorts(holders, j, "R")
    const rightLabels = next ? labelledPorts(holders, j + 1, "L") : []
    const lefts = leftLabels.map(labelBand)
    const rights = rightLabels.map(labelBand)
    let width = 0
    for (let i = 0; i < order.length; i++) {
      const seg = order[i]!
      let x = CLEAR
      for (let k = 0; k < i; k++) { const other = order[k]!; if (other.lo < seg.hi + LANE && seg.lo < other.hi + LANE) x = Math.max(x, other.x + LANE) }
      for (const band of lefts) if (band.lo < seg.hi && seg.lo < band.hi) x = Math.max(x, band.w + LANE)
      seg.x = x
      width = Math.max(width, x + CLEAR)
      for (const band of rights) if (band.lo < seg.hi && seg.lo < band.hi) width = Math.max(width, x + LANE + band.w)
    }
    for (const band of lefts) {
      width = Math.max(width, band.w + CLEAR)
      for (const other of rights) if (band.lo < other.hi && other.lo < band.hi) width = Math.max(width, band.w + other.w + LANE)
    }
    for (const band of rights) width = Math.max(width, band.w + CLEAR)
    widths.push(next ? Math.max(MIN_CHANNEL, width) : width)
  })
  return { widths, labelled, unresolved }
  }
  let lines = settleLines()
  for (let round = 0; round < 4 && lines.unresolved.length; round++) {
    for (const d of lines.unresolved) bans.set(d, (bans.get(d) ?? new Set<number>()).add(d.y))
    for (const col of cols) stack(col, true)
    lines = settleLines()
  }
  const { widths, labelled } = lines

  // ---- x of everything ----
  let x = 0
  cols.forEach((col, j) => {
    col.w = col.cardW + GROUP_PAD * 2 * col.depth
    col.x = x
    x += col.w + widths[j]!
  })
  for (const holder of holders.values()) {
    const col = cols[holder.colL]!
    if (holder.multi) { const last = cols[holder.colR]!; holder.x = col.x; holder.w = last.x + last.w - col.x }
    else if (holder.container) { holder.x = col.x + GROUP_PAD * holder.level; holder.w = col.w - GROUP_PAD * 2 * holder.level }
    else { holder.x = col.x + GROUP_PAD * col.depth; holder.w = holder.spec.w }
  }
  const out = new Map<string, { points: Pt[]; label?: Rect }>()
  const labelRect = (port: Port): Rect => {
    const size = port.label!
    const col = cols[port.side === "R" ? port.holder.colR : port.holder.colL]!
    const left = port.side === "R" ? col.x + col.w + LABEL_PAD + size.off : col.x - LABEL_PAD - size.off - size.w
    return { x: Math.round(left), y: Math.round(port.y - size.h / 2), w: size.w, h: size.h }
  }
  const rectOf = new Map<Port, Rect>()
  for (const route of routes) {
    const { lo, hi, pl, ph, net } = route
    const points: Pt[] = [{ x: lo.x + lo.w, y: pl.y }]
    if (route.turn) {
      const lane = cols[lo.colR]!.x + cols[lo.colR]!.w + net.segs.get(lo.colR)!.x
      points.push({ x: lane, y: pl.y }, { x: lane, y: ph.y }, { x: hi.x + hi.w, y: ph.y })
    } else {
      for (let j = lo.colR; j < hi.colL; j++) {
        const from = j === lo.colR ? pl.y : net.dummies.get(j)!.y
        const to = j === hi.colL - 1 ? ph.y : net.dummies.get(j + 1)!.y
        if (Math.abs(from - to) < 0.5) continue
        const lane = cols[j]!.x + cols[j]!.w + net.segs.get(j)!.x
        points.push({ x: lane, y: from }, { x: lane, y: to })
      }
      points.push({ x: hi.x, y: ph.y })
    }
    if (!route.forward) points.reverse()
    const port = labelled.get(route)
    let label: Rect | undefined
    if (port) { label = rectOf.get(port) ?? labelRect(port); rectOf.set(port, label) }
    out.set(route.edge.id, { points: straighten(points), label })
  }
  const last = cols[cols.length - 1]!
  const reach = last.x + last.w + channels[cols.length - 1]!.reduce((w, seg) => Math.max(w, seg.track ? seg.x : 0), 0)
  const rects = new Map<string, Rect>()
  for (const h of holders.values()) rects.set(h.id, { x: h.x, y: h.top, w: h.w, h: h.h })
  let w = reach
  let h = 0
  for (const r of [...rects.values(), ...rectOf.values()]) { w = Math.max(w, r.x + r.w); h = Math.max(h, r.y + r.h) }
  for (const e of out.values()) for (const p of e.points) h = Math.max(h, p.y)
  return { rects, edges: out, w, h, columns: cols.length }
}

/** Ports with a label on the given side of the holders that face a channel from inside a column. */
function labelledPorts(holders: Map<string, Holder>, col: number, side: "L" | "R"): Port[] {
  const out: Port[] = []
  for (const h of holders.values()) if ((side === "L" ? h.colL : h.colR) === col) for (const p of h[side]) if (p.label) out.push(p)
  return out
}

/** Drops the points that lie on a straight run. */
function straighten(points: Pt[]): Pt[] {
  const out: Pt[] = []
  for (const p of points) {
    const a = out[out.length - 2]
    const b = out[out.length - 1]
    if (b && Math.abs(b.x - p.x) < 0.01 && Math.abs(b.y - p.y) < 0.01) continue
    if (a && b && ((Math.abs(a.x - b.x) < 0.01 && Math.abs(b.x - p.x) < 0.01) || (Math.abs(a.y - b.y) < 0.01 && Math.abs(b.y - p.y) < 0.01))) out[out.length - 1] = p
    else out.push(p)
  }
  return out
}

/**
 * Puts the parts of a map together: the linked part, then the open groups nothing outside is linked to and the cards
 * nothing is linked to at all, as one tidy block under a linked part that is wider than the panel's shape and to the
 * right of one that is taller. Alone, the loose cards are a grid of that shape.
 */
function compose(main: Arranged, apart: Arranged | null, loose: readonly LayoutSpecNode[], below: boolean, aspect: number): Arranged {
  const rects = new Map(main.rects)
  const edges = new Map(main.edges)
  let w = main.w
  let h = main.h
  const put = (part: Arranged, dx: number, dy: number) => {
    for (const [id, r] of part.rects) rects.set(id, { x: r.x + dx, y: r.y + dy, w: r.w, h: r.h })
    for (const [id, e] of part.edges) edges.set(id, { points: e.points.map((p) => ({ x: p.x + dx, y: p.y + dy })), label: e.label ? { ...e.label, x: e.label.x + dx, y: e.label.y + dy } : undefined })
    w = Math.max(w, dx + part.w)
    h = Math.max(h, dy + part.h)
  }
  const n = loose.length
  const cellW = n ? Math.max(...loose.map((b) => b.w)) + GAP_X : 0
  const cellH = n ? snap(Math.max(...loose.map((b) => b.h)) + GAP_Y) : 0
  const grid = (x: number, y: number, perRow: number) => {
    loose.forEach((node, i) => rects.set(node.id, { x: x + (i % perRow) * cellW, y: y + Math.floor(i / perRow) * cellH, w: node.w, h: node.h }))
    w = Math.max(w, x + Math.min(n, perRow) * cellW - GAP_X)
    h = Math.max(h, y + Math.ceil(n / perRow) * cellH - (cellH - Math.max(...loose.map((b) => b.h))))
  }
  if (main.rects.size === 0 && !apart) {
    if (n) grid(0, 0, Math.min(n, Math.max(1, Math.round(Math.sqrt((n * aspect * cellH) / cellW)))))
  } else if (below) {
    const top = main.rects.size ? snap(main.h + LOOSE_GAP) : 0
    let x = 0
    if (apart) { put(apart, 0, top); x = apart.w + LOOSE_GAP }
    if (n) {
      const fit = Math.floor((Math.max(main.w, x) - x + GAP_X) / cellW)
      if (fit >= 1) grid(x, top, fit)
      else grid(0, snap(top + (apart?.h ?? 0) + LOOSE_GAP), Math.max(1, Math.floor((Math.max(main.w, apart?.w ?? 0) + GAP_X) / cellW)))
    }
  } else {
    const left = main.rects.size ? main.w + LOOSE_GAP : 0
    let y = 0
    if (apart) { put(apart, left, 0); y = snap(apart.h + LOOSE_GAP) }
    if (n) {
      const rows = Math.floor((Math.max(main.h, y) - y + GAP_Y) / cellH)
      if (rows >= 1) grid(left, y, Math.ceil(n / rows))
      else grid(left + (apart?.w ?? 0) + LOOSE_GAP, 0, Math.ceil(n / Math.max(1, Math.floor((Math.max(main.h, apart?.h ?? 0) + GAP_Y) / cellH))))
    }
  }
  return { rects, edges, w, h, columns: main.columns }
}

export function layoutStructure(nodes: readonly LayoutSpecNode[], edges: readonly LayoutSpecEdge[], opts: LayoutOptions = {}): LayoutResult {
  // The map must show whatever happens: should the routing ever fail, the cards are laid out without their lines
  try {
    return layout(nodes, edges, opts)
  } catch {
    return layout(nodes, [], opts)
  }
}

function layout(nodes: readonly LayoutSpecNode[], edges: readonly LayoutSpecEdge[], opts: LayoutOptions): LayoutResult {
  if (nodes.length === 0) return { nodes: new Map(), edges: new Map() }
  // The top-level node every node sits in
  const ownerOf = new Map<string, string>()
  const walk = (list: readonly LayoutSpecNode[], owner?: string) => { for (const n of list) { ownerOf.set(n.id, owner ?? n.id); walk(n.children ?? [], owner ?? n.id) } }
  walk(nodes)
  const usable = edges.filter((e) => e.from !== e.to && ownerOf.has(e.from) && ownerOf.has(e.to))
  const seen = new Set<string>()
  const links: { from: string; to: string }[] = []
  for (const e of usable) {
    const from = ownerOf.get(e.from)!
    const to = ownerOf.get(e.to)!
    if (from === to || seen.has(`${from}\u0000${to}`)) continue
    seen.add(`${from}\u0000${to}`)
    links.push({ from, to })
  }
  const touched = new Set(links.flatMap((l) => [l.from, l.to]))
  const linked = nodes.filter((n) => touched.has(n.id))
  const rank = rankNodes(linked.map((n) => n.id), links)
  const ranks: LayoutSpecNode[][] = []
  for (const n of linked) (ranks[rank.get(n.id)!] ??= []).push(n)
  // an open group nothing outside is linked to still shows its members and the lines between them: a part of its own
  const apart = nodes.filter((n) => !touched.has(n.id) && n.children?.length)
  const loose = nodes.filter((n) => !touched.has(n.id) && !n.children?.length)
  const filled = ranks.filter((r) => r?.length)
  const aspect = opts.aspect
  const total = ownerOf.size
  const caps = aspect ? candidateCaps(filled, aspect, total > 250 ? 4 : total > 90 ? 6 : 9) : [Infinity]
  let best: Arranged | undefined
  let bestZoom = 0
  const shape = aspect ?? DEFAULT_ASPECT
  // The groups apart are wrapped too: every way to cut the tallest of them into equal columns is tried with the map
  const apartCaps: number[] = []
  if (apart.length && aspect) {
    const tallest = Math.max(...apart.map(roughHeight))
    for (const parts of [1, 2, 3, 4, 6, 8, 12, 16, 24]) {
      const cap = Math.max(MIN_CAP, Math.ceil(tallest / parts / GRID) * GRID)
      if (!apartCaps.includes(cap)) apartCaps.push(cap)
    }
  } else if (apart.length) apartCaps.push(Infinity)
  const side = new Map<number, Arranged>()
  const sideAt = (cap: number): Arranged => { let a = side.get(cap); if (!a) { a = arrange(usable, [apart], cap); side.set(cap, a) } return a }
  for (const cap of caps) {
    const main = arrange(usable, filled, cap)
    const below = main.rects.size === 0 || main.w / Math.max(main.h, 1) >= shape
    for (const apartCap of apartCaps.length ? apartCaps : [0]) {
      const a = compose(main, apartCaps.length ? sideAt(apartCap) : null, loose, below, shape)
      // how big the map shows in a panel of that shape; a tie goes to the fewer columns
      const zoom = aspect ? Math.min(aspect / Math.max(a.w, 1), 1 / Math.max(a.h, 1)) : 1
      if (!best || zoom > bestZoom * 1.03) { best = a; bestZoom = zoom }
    }
  }
  // members relative to their container
  const local = new Map<string, Rect>()
  const place = (list: readonly LayoutSpecNode[], origin: Pt) => {
    for (const node of list) {
      const r = best!.rects.get(node.id)
      if (!r) continue
      local.set(node.id, { x: r.x - origin.x, y: r.y - origin.y, w: r.w, h: r.h })
      if (node.children?.length) place(node.children, r)
    }
  }
  place(nodes, { x: 0, y: 0 })
  return { nodes: local, edges: best!.edges }
}

/** Absolute boxes of every node of a result (a member's box is relative to its container there). */
export function absoluteRects(nodes: readonly LayoutSpecNode[], result: Pick<LayoutResult, "nodes">): { rects: Map<string, Rect>; parentOf: Map<string, string>; containers: Set<string> } {
  const rects = new Map<string, Rect>()
  const parentOf = new Map<string, string>()
  const containers = new Set<string>()
  const walk = (list: readonly LayoutSpecNode[], origin: Pt, parent?: string) => {
    for (const n of list) {
      const r = result.nodes.get(n.id)
      if (!r) continue
      const abs = { x: origin.x + r.x, y: origin.y + r.y, w: r.w, h: r.h }
      rects.set(n.id, abs)
      if (parent !== undefined) parentOf.set(n.id, parent)
      if (n.children?.length) { containers.add(n.id); walk(n.children, abs, n.id) }
    }
  }
  walk(nodes, { x: 0, y: 0 })
  return { rects, parentOf, containers }
}
