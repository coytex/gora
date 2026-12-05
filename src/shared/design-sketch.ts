/**
 * The low-fidelity sketch of a screen: a deterministic drawing made from what the UX schema says about it (its regions and
 * the kinds of component each region uses), shown on the card of the screens map before the screen has any layout and
 * before a real snapshot is attached. Pure: the same regions always give the same shapes, so a sketch never flickers
 * between polls and a test can pin it.
 *
 * The sketch is a list of rectangles on a 160 x 100 sheet; the renderer decides colours (a `role` says what a shape is).
 * No project name or path is read: the kind of a component comes from the words of its slug (`data-table`, `login-form`).
 */

export const SKETCH_W = 160
export const SKETCH_H = 100

/** The kinds of block a sketch can draw. */
export const SKETCH_KINDS = ["header", "sidebar", "footer", "tabs", "table", "list", "form", "card", "chart", "image", "modal", "button", "text"] as const
export type SketchKind = (typeof SKETCH_KINDS)[number]

/** What a shape is: the outline of a block, a filled block, a faint fill, the one accent, a thin line of text. */
export type SketchRole = "frame" | "fill" | "soft" | "accent" | "line"

export interface SketchShape {
  x: number
  y: number
  w: number
  h: number
  role: SketchRole
  /** Corner radius; undefined is square. */
  r?: number
  /** The region this shape belongs to (a shape of the sheet itself has none). */
  region?: string
}

export interface SketchRegion { id: string; x: number; y: number; w: number; h: number; kind: SketchKind }
export interface Sketch { w: number; h: number; shapes: SketchShape[]; regions: SketchRegion[] }

export interface SketchRegionInput { id: string; label?: string; uses: readonly string[] }

// ---- what a component or a region is, from its words ----
const word = (words: string): RegExp => new RegExp(`(^|[^a-z])(?:${words})s?([^a-z]|$)`)
const WORDS: ReadonlyArray<readonly [SketchKind, RegExp]> = [
  ["modal", word("modal|dialog|popup|drawer|sheet|overlay")],
  ["sidebar", word("sidebar|side-?nav|side-?bar|menu-?rail|rail")],
  ["header", word("header|top-?bar|navbar|nav-?bar|app-?bar|toolbar|masthead|nav")],
  ["footer", word("footer|bottom-?bar|status-?bar")],
  ["tabs", word("tab|segmented|stepper|breadcrumb|pagination|pager")],
  ["table", word("table|grid|datagrid|spreadsheet|ledger")],
  ["chart", word("chart|graph|plot|sparkline|metric|kpi|stat|gauge|analytics")],
  ["form", word("form|input|field|select|search|login|signup|checkout|editor|textarea|picker|filter")],
  ["list", word("list|feed|timeline|inbox|menu|queue|log|history|result")],
  ["image", word("image|photo|avatar|hero|gallery|banner|media|video|map|cover|thumbnail")],
  ["card", word("card|tile|panel|summary|widget|detail|profile|empty|state|status")],
  ["button", word("button|btn|cta|action|link|toggle|switch|fab")],
]

/** The kind a word says; `text` when it says nothing. */
export function kindOfWords(words: string): SketchKind {
  const w = words.toLowerCase()
  for (const [kind, re] of WORDS) if (re.test(w)) return kind
  return "text"
}

/** The kind of a component key (`component:data-table` is a table). */
export function kindOfComponent(key: string): SketchKind {
  return kindOfWords(key.replace(/^component:/, ""))
}

/** The kind of a region: its first component that says something, else its own id and label. */
export function kindOfRegion(region: SketchRegionInput): SketchKind {
  for (const use of region.uses) {
    const kind = kindOfComponent(use)
    if (kind !== "text") return kind
  }
  const own = kindOfWords(`${region.id} ${region.label ?? ""}`)
  return own !== "text" || region.uses.length === 0 ? own : kindOfComponent(region.uses[0]!)
}

// ---- a small seeded generator: the same words always give the same numbers ----
function seedOf(text: string): number {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return h >>> 0
}
function rng(seed: number): () => number {
  let a = seed || 1
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// ---- the layout ----
const PAD = 4
const GAP = 3
/** How much height a block asks for next to the others (a table is tall, a row of tabs thin). */
const WEIGHT: Record<SketchKind, number> = { header: 0, sidebar: 0, footer: 0, modal: 0, tabs: 1, button: 1, text: 1.6, card: 2, list: 3, form: 3, image: 3, chart: 3, table: 4 }
const MAX_ROWS = 6

type Push = (shape: Omit<SketchShape, "region">) => void

/** Draws the inside of one block: the small marks that say what kind it is. */
function glyph(kind: SketchKind, box: { x: number; y: number; w: number; h: number }, random: () => number, push: Push): void {
  const ix = box.x + 3, iy = box.y + 3, iw = Math.max(box.w - 6, 2), ih = Math.max(box.h - 6, 2)
  const line = (y: number, frac: number, role: SketchRole = "line") => { if (y + 1.5 <= box.y + box.h - 1) push({ x: ix, y, w: Math.max(iw * frac, 3), h: 1.5, role }) }
  switch (kind) {
    case "table": {
      push({ x: ix, y: iy, w: iw, h: 3, role: "fill" })
      const rows = Math.max(Math.min(Math.floor((ih - 5) / 5), 6), 1)
      for (let i = 0; i < rows; i++) {
        const y = iy + 6 + i * 5
        if (y + 2 > box.y + box.h - 1) break
        push({ x: ix, y, w: iw * (0.25 + random() * 0.1), h: 1.5, role: "line" })
        push({ x: ix + iw * 0.45, y, w: iw * (0.2 + random() * 0.2), h: 1.5, role: "line" })
        push({ x: ix, y: y + 3, w: iw, h: 0.6, role: "soft" })
      }
      break
    }
    case "list": {
      const rows = Math.max(Math.min(Math.floor(ih / 6), 6), 1)
      for (let i = 0; i < rows; i++) {
        const y = iy + i * 6
        push({ x: ix, y, w: 3, h: 3, role: "fill", r: 1.5 })
        push({ x: ix + 6, y: y + 0.5, w: (iw - 6) * (0.4 + random() * 0.5), h: 1.5, role: "line" })
      }
      break
    }
    case "form": {
      const fields = Math.max(Math.min(Math.floor((ih - 7) / 8), 4), 1)
      for (let i = 0; i < fields; i++) {
        const y = iy + i * 8
        line(y, 0.25)
        push({ x: ix, y: y + 2.5, w: iw, h: 4, role: "frame", r: 1 })
      }
      push({ x: ix, y: Math.min(iy + fields * 8, box.y + box.h - 7), w: Math.min(iw * 0.35, 28), h: 4.5, role: "accent", r: 2 })
      break
    }
    case "card": {
      line(iy, 0.5, "fill")
      line(iy + 4, 0.9)
      line(iy + 7, 0.7)
      if (ih > 18) push({ x: ix, y: box.y + box.h - 9, w: Math.min(iw * 0.3, 24), h: 4.5, role: "accent", r: 2 })
      break
    }
    case "chart": {
      const bars = 6
      const bw = iw / (bars * 1.6)
      for (let i = 0; i < bars; i++) {
        const h = Math.max(ih * (0.25 + random() * 0.7), 3)
        push({ x: ix + i * bw * 1.6, y: iy + ih - h, w: bw, h, role: i === bars - 1 ? "accent" : "fill" })
      }
      break
    }
    case "image": {
      push({ x: ix, y: iy, w: iw, h: ih, role: "soft", r: 1 })
      push({ x: ix + iw * 0.18, y: iy + ih * 0.52, w: iw * 0.64, h: ih * 0.28, role: "fill" })
      push({ x: ix + iw * 0.62, y: iy + ih * 0.14, w: 5, h: 5, role: "fill", r: 2.5 })
      break
    }
    case "tabs": {
      const n = 3 + Math.floor(random() * 2)
      const tw = iw / (n + 1)
      for (let i = 0; i < n; i++) push({ x: ix + i * (tw + 2), y: iy, w: tw, h: Math.min(ih, 4), role: i === 0 ? "accent" : "fill", r: 1.5 })
      break
    }
    case "button": {
      push({ x: ix, y: iy, w: Math.min(iw * 0.4, 32), h: Math.min(ih, 5), role: "accent", r: 2.5 })
      push({ x: ix + Math.min(iw * 0.4, 32) + 3, y: iy, w: Math.min(iw * 0.3, 24), h: Math.min(ih, 5), role: "frame", r: 2.5 })
      break
    }
    default: {
      const rows = Math.max(Math.min(Math.floor(ih / 4), 5), 1)
      for (let i = 0; i < rows; i++) line(iy + i * 4, i === 0 ? 0.55 : 0.5 + random() * 0.45, i === 0 ? "fill" : "line")
    }
  }
}

/**
 * The sketch of a screen. Header-like blocks stand on top, a sidebar on the left, a footer at the bottom, a modal over the
 * middle; every other block is stacked in the room that is left, higher for a table or a chart than for a row of tabs, in
 * two columns when there are more than six. A screen with no blocks yet is drawn as a skeleton so its card is not blank.
 */
export function sketchOf(input: { regions: readonly SketchRegionInput[] }): Sketch {
  const shapes: SketchShape[] = []
  const placed: SketchRegion[] = []
  const add = (shape: SketchShape) => shapes.push(shape)
  add({ x: 0.5, y: 0.5, w: SKETCH_W - 1, h: SKETCH_H - 1, role: "frame", r: 3 })

  const kinds = input.regions.map((region) => ({ region, kind: kindOfRegion(region) }))
  const take = (kind: SketchKind) => kinds.filter((k) => k.kind === kind)
  const header = take("header")[0]
  const sidebar = take("sidebar")[0]
  const footer = take("footer")[0]
  const modal = take("modal")[0]
  const body = kinds.filter((k) => k !== header && k !== sidebar && k !== footer && k !== modal)
  // (a second header-like block is a block of the body)
  for (const extra of [take("header").slice(1), take("sidebar").slice(1), take("footer").slice(1), take("modal").slice(1)].flat()) if (!body.includes(extra)) body.push(extra)

  let x0 = PAD, y0 = PAD, x1 = SKETCH_W - PAD, y1 = SKETCH_H - PAD
  const block = (entry: { region: SketchRegionInput; kind: SketchKind }, box: { x: number; y: number; w: number; h: number }) => {
    const random = rng(seedOf(entry.region.id))
    add({ ...box, role: "frame", r: 2, region: entry.region.id })
    glyph(entry.kind, box, random, (shape) => add({ ...shape, region: entry.region.id }))
    placed.push({ id: entry.region.id, ...box, kind: entry.kind })
  }

  if (header) {
    const box = { x: x0, y: y0, w: x1 - x0, h: 9 }
    block(header, box)
    // a header carries a logo mark, a few links and one accent
    add({ x: box.x + 3, y: box.y + 3, w: 6, h: 3, role: "fill", region: header.region.id })
    for (let i = 0; i < 3; i++) add({ x: box.x + 16 + i * 10, y: box.y + 3.8, w: 7, h: 1.5, role: "line", region: header.region.id })
    add({ x: box.x + box.w - 12, y: box.y + 2.5, w: 9, h: 4, role: "accent", r: 2, region: header.region.id })
    y0 += 9 + GAP
  }
  if (footer) {
    const box = { x: x0, y: y1 - 7, w: x1 - x0, h: 7 }
    block(footer, box)
    y1 -= 7 + GAP
  }
  if (sidebar) {
    const box = { x: x0, y: y0, w: 26, h: y1 - y0 }
    block(sidebar, box)
    for (let i = 0; i < 5; i++) add({ x: box.x + 4, y: box.y + 5 + i * 6, w: 15, h: 1.5, role: i === 0 ? "accent" : "line", region: sidebar.region.id })
    x0 += 26 + GAP
  }

  if (body.length === 0 && !modal && placed.length === 0) {
    // a screen with no blocks yet: a skeleton, so the card says "nothing described" instead of looking broken
    add({ x: x0, y: y0, w: 40, h: 5, role: "fill", r: 1 })
    add({ x: x0, y: y0 + 9, w: x1 - x0, h: 1.5, role: "line" })
    add({ x: x0, y: y0 + 13, w: (x1 - x0) * 0.7, h: 1.5, role: "line" })
    add({ x: x0, y: y0 + 22, w: x1 - x0, h: y1 - y0 - 22, role: "soft", r: 2 })
  } else if (body.length > 0) {
    const cols = body.length > MAX_ROWS ? 2 : 1
    const perCol = Math.ceil(body.length / cols)
    const colW = (x1 - x0 - GAP * (cols - 1)) / cols
    for (let c = 0; c < cols; c++) {
      const column = body.slice(c * perCol, (c + 1) * perCol)
      const total = column.reduce((n, k) => n + WEIGHT[k.kind], 0) || 1
      const room = y1 - y0 - GAP * (column.length - 1)
      let y = y0
      for (const entry of column) {
        const h = Math.max((room * WEIGHT[entry.kind]) / total, 6)
        block(entry, { x: x0 + c * (colW + GAP), y, w: colW, h: Math.min(h, y1 - y) })
        y += h + GAP
      }
    }
  }
  if (modal) {
    const w = (SKETCH_W - 2 * PAD) * 0.5, h = SKETCH_H * 0.5
    const box = { x: (SKETCH_W - w) / 2, y: (SKETCH_H - h) / 2, w, h }
    // the modal stands over a dimmed sheet
    add({ x: 0.5, y: 0.5, w: SKETCH_W - 1, h: SKETCH_H - 1, role: "soft", r: 3 })
    block(modal, box)
    add({ x: box.x + 4, y: box.y + 4, w: box.w * 0.4, h: 2, role: "fill", region: modal.region.id })
    add({ x: box.x + 4, y: box.y + box.h - 9, w: 20, h: 5, role: "accent", r: 2.5, region: modal.region.id })
  }

  // numbers on the sheet stay in range whatever the input
  const clamp = (n: number, max: number) => Math.min(Math.max(n, 0), max)
  const round = (n: number) => Math.round(n * 100) / 100
  const fit = <T extends { x: number; y: number; w: number; h: number }>(s: T): T => {
    const x = clamp(s.x, SKETCH_W), y = clamp(s.y, SKETCH_H)
    return { ...s, x: round(x), y: round(y), w: round(Math.min(s.w, SKETCH_W - x)), h: round(Math.min(s.h, SKETCH_H - y)) }
  }
  return { w: SKETCH_W, h: SKETCH_H, shapes: shapes.map((s) => fit(s)).filter((s) => s.w > 0 && s.h > 0), regions: placed.map((r) => fit(r)) }
}

// ---- which region an action belongs to ----
const tokens = (text: string): string[] => text.toLowerCase().split(/[^a-z0-9а-яё]+/).filter((t) => t.length > 2) // i18n-ignore: word characters of the owner's text, not interface text

/**
 * The region an action is pinned to: a region whose id or label shares a word with the action, else (for a transition) the
 * header, tabs or a list, (for a change) the first form or button, else the first region. The model has no field that ties
 * an action to a region, so this is a stable guess for drawing pins; null only when the screen has no regions.
 */
export function regionOfAction(regions: readonly SketchRegionInput[], action: { id: string; label?: string; kind: "navigate" | "mutate" | "local" }): string | null {
  if (regions.length === 0) return null
  const words = new Set(tokens(`${action.id} ${action.label ?? ""}`))
  for (const region of regions) if (tokens(`${region.id} ${region.label ?? ""}`).some((t) => words.has(t))) return region.id
  const wanted: SketchKind[] = action.kind === "navigate" ? ["header", "sidebar", "tabs", "list", "card"] : action.kind === "mutate" ? ["form", "button", "modal", "table"] : ["button", "tabs", "form"]
  for (const kind of wanted) {
    const found = regions.find((r) => kindOfRegion(r) === kind)
    if (found) return found.id
  }
  return regions[0]!.id
}
