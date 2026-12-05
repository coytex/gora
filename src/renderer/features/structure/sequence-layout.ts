/**
 * Pure layout of a process sequence diagram (swimlanes). Lanes are the actors, a message is an arrow between two
 * lanes (a loop for a self message), fragments (alt, loop, tx) are boxes around their rows, and an error exit is a
 * small pill hanging off the lane it leaves, never an arrow back across the diagram.
 */
import type { SeqItem } from "../../../shared/structure"
import { clipWords } from "./flow-layout"

export interface SeqActor {
  id: string
  kind: string
  label: string
}

export const SEQ_GEO = {
  pad: 12,
  headerH: 44,
  laneMin: 150,
  laneMax: 220,
  labelH: 16,
  arrowGap: 8,
  noteH: 14,
  rowTail: 8,
  fragHead: 20,
  fragPad: 8,
  fragInset: 10,
  elseH: 18,
  exitH: 24,
  selfW: 30,
  exitGap: 14,
  exitMaxW: 250,
} as const

export interface SeqLane {
  id: string
  kind: string
  label: string
  x: number
}
export interface SeqMsgRow {
  type: "msg"
  id: string
  y: number
  h: number
  /** Arrow line y. */
  arrowY: number
  x1: number
  x2: number
  self: boolean
  label: string
  title: string
  note?: string
  kind: string
  dashed: boolean
  status: "ok" | "planned" | "attention"
  ai: boolean
  inexact: boolean
  ref?: { flowKey: string; stepId: string }
  depth: number
}
export interface SeqExitRow {
  type: "exit"
  id: string
  y: number
  h: number
  /** Lane centre the pill hangs off. */
  x: number
  w: number
  label: string
  title: string
  ref?: { flowKey: string; stepId: string }
  depth: number
}
export type SeqRow = SeqMsgRow | SeqExitRow
export interface SeqFrag {
  id: string
  kind: "alt" | "loop" | "tx"
  cond: string
  x: number
  y: number
  w: number
  h: number
  depth: number
  /** y of the divider between the two halves of an alt. */
  elseY?: number
}
export interface SeqLayout {
  lanes: SeqLane[]
  rows: SeqRow[]
  frags: SeqFrag[]
  width: number
  height: number
  headerH: number
}

type Msg = Extract<SeqItem, { t: "msg" }>

/** An exit is a refusal that leaves the process: a thrown error, or a 4xx/5xx answer in an alt fragment. */
export function isErrorExit(item: Msg, insideAlt: boolean): boolean {
  if (item.kind === "throw") return true
  if (!insideAlt) return false
  return (item.kind === "return" || item.kind === "respond") && /^\s*[45]\d\d\b/.test(item.label)
}

interface Range {
  lo: number
  hi: number
  minX: number
  maxX: number
  nest: number
}
const EMPTY: Range = { lo: Number.POSITIVE_INFINITY, hi: Number.NEGATIVE_INFINITY, minX: Number.POSITIVE_INFINITY, maxX: Number.NEGATIVE_INFINITY, nest: 0 }
const join = (a: Range, b: Range): Range => ({ lo: Math.min(a.lo, b.lo), hi: Math.max(a.hi, b.hi), minX: Math.min(a.minX, b.minX), maxX: Math.max(a.maxX, b.maxX), nest: Math.max(a.nest, b.nest) })

export function layoutSequence(actors: SeqActor[], items: SeqItem[], width: number): SeqLayout {
  const g = SEQ_GEO
  const n = Math.max(actors.length, 1)
  const laneW = Math.min(g.laneMax, Math.max(g.laneMin, Math.floor((width - 2 * g.pad) / n)))
  const lanes: SeqLane[] = actors.map((a, i) => ({ id: a.id, kind: a.kind, label: a.label, x: g.pad + laneW * i + laneW / 2 }))
  const laneIndex = new Map(lanes.map((l, i) => [l.id, i]))
  const rows: SeqRow[] = []
  const frags: SeqFrag[] = []
  let y: number = g.headerH + g.fragPad
  let counter = 0

  const place = (list: SeqItem[], depth: number, insideAlt: boolean): Range => {
    let range = EMPTY
    for (const item of list) {
      if (item.t === "frag") {
        const top = y
        y += g.fragHead
        let inner = place(item.items, depth + 1, item.kind === "alt")
        let elseY: number | undefined
        if (item.else?.length) {
          elseY = y + g.elseH / 2
          y += g.elseH
          inner = join(inner, place(item.else, depth + 1, item.kind === "alt"))
        }
        y += g.fragPad
        // an empty fragment still gets a box around the head
        const lo = Number.isFinite(inner.lo) ? inner.lo : 0
        const hi = Number.isFinite(inner.hi) ? inner.hi : 0
        const nest = inner.nest + 1
        const margin = g.fragInset + 8 * (nest - 1)
        const minX = Math.min(lanes[lo]?.x ?? g.pad, inner.minX) - margin
        const maxX = Math.max(lanes[hi]?.x ?? g.pad, inner.maxX) + margin
        const x = Math.max(2, minX)
        frags.push({ id: item.id || `f${counter++}`, kind: item.kind, cond: clipWords(item.cond, 6), x, y: top, w: maxX - x, h: y - top, depth, elseY })
        range = join(range, { lo, hi, minX: x, maxX, nest })
        continue
      }
      const from = laneIndex.get(item.from)
      const to = laneIndex.get(item.to)
      if (from === undefined || to === undefined) continue
      const label = clipWords(item.label)
      const ref = item.ref
      if (isErrorExit(item, insideAlt)) {
        const w = Math.min(g.exitMaxW, Math.max(56, Math.round(label.length * 7.4) + 38))
        const x = lanes[from]!.x
        rows.push({ type: "exit", id: item.id, y, h: g.exitH, x, w, label, title: item.note ? `${item.label}: ${item.note}` : item.label, ref, depth })
        y += g.exitH + 4
        range = join(range, { lo: from, hi: from, minX: x, maxX: x + g.exitGap + w, nest: 0 })
        continue
      }
      const self = from === to
      const note = item.note?.trim() ? item.note.trim() : undefined
      const h = g.labelH + g.arrowGap + (note ? g.noteH : 0) + g.rowTail + (self ? 10 : 0)
      const arrowY = y + g.labelH + 2
      const x1 = lanes[from]!.x
      const x2 = self ? x1 + g.selfW : lanes[to]!.x
      rows.push({
        type: "msg",
        id: item.id,
        y,
        h,
        arrowY,
        x1,
        x2,
        self,
        label,
        title: item.label,
        note,
        kind: item.kind,
        dashed: !!item.dashed || item.kind === "return",
        status: item.status,
        ai: item.confidence === "ai" || !!note,
        inexact: item.confidence === "inexact",
        ref,
        depth,
      })
      y += h
      range = join(range, { lo: Math.min(from, to), hi: Math.max(from, to), minX: Math.min(x1, x2), maxX: self ? x2 + 120 : Math.max(x1, x2), nest: 0 })
    }
    return range
  }

  place(items, 0, false)
  const innerWidth = g.pad * 2 + laneW * n
  const frontier = frags.reduce((m, f) => Math.max(m, f.x + f.w), 0)
  const exitFrontier = rows.reduce((m, r) => (r.type === "exit" ? Math.max(m, r.x + g.exitGap + r.w) : m), 0)
  return { lanes, rows, frags, width: Math.max(innerWidth, frontier + g.pad, exitFrontier + g.pad), height: y + g.pad, headerH: g.headerH }
}
