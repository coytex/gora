/**
 * Pure layout of one request flow: a single vertical column of nodes. A `branch` with an exit is a diamond with the
 * error hanging off its right as a small pill (never a second column of boxes). `tx` and expanded `call`s are brackets
 * around their children. Also the plain numbered list used by the compact variant (the 360 px detail panel).
 * No React, no DOM: positions are integers, the output is deterministic.
 */
import type { FlowStepView } from "../../../shared/structure"

/** The translator the layout needs (the renderer's `t`); tests pass a stub. */
export type Tr = (key: string, params?: Record<string, string | number>) => string

export type FlowIconKey = "input" | "check" | "read" | "write" | "call" | "event" | "respond" | "error" | "branch" | "note"

export const FLOW_GEO = {
  pad: 12,
  colW: 320,
  nodeH: 34,
  diamondH: 52,
  gap: 16,
  bracketInset: 10,
  bracketPadTop: 8,
  bracketHead: 14,
  bracketPadBottom: 8,
  pillGap: 26,
  pillH: 22,
  pillMaxW: 280,
} as const

export interface FlowNode {
  id: string
  /** The step's own id (a node can be a diamond for a branch). */
  stepId: string
  shape: "box" | "diamond"
  x: number
  y: number
  w: number
  h: number
  icon: FlowIconKey
  kind: FlowStepView["kind"]
  /** At most five words. */
  label: string
  /** The whole sentence for the tooltip. */
  title: string
  planned: boolean
  /** Described by an agent: has a note or confidence "ai". */
  ai: boolean
  inexact: boolean
  inLoop: boolean
  /** Present on a `call` with children. */
  collapsible?: { expanded: boolean; children: number }
  /** Terminal error step. */
  error: boolean
}
export interface FlowPill {
  id: string
  ownerId: string
  x: number
  y: number
  w: number
  h: number
  text: string
  status: number | null
  /** Number of further exits not drawn, 0 when all are shown. */
  more: number
}
export interface FlowBracket {
  id: string
  kind: "tx" | "call" | "then" | "else"
  x: number
  y: number
  w: number
  h: number
  label: string
}
export interface FlowEdge {
  id: string
  kind: "main" | "exit"
  x1: number
  y1: number
  x2: number
  y2: number
  dashed: boolean
}
export interface FlowLayout {
  nodes: FlowNode[]
  pills: FlowPill[]
  brackets: FlowBracket[]
  edges: FlowEdge[]
  width: number
  height: number
}

export function clipWords(text: string, max = 5): string {
  const words = text.trim().split(/\s+/).filter(Boolean)
  if (words.length <= max) return words.join(" ")
  return `${words.slice(0, max).join(" ")}…`
}

const tableName = (key: string) => key.replace(/^table:/, "")
const serviceName = (key: string) => key.replace(/^(service|queue|unit):/, "")

function tablesText(tables: string[]): string {
  const [first, ...rest] = tables.map(tableName)
  if (!first) return ""
  return rest.length ? `${first} +${rest.length}` : first
}

export function flowIconKey(step: FlowStepView): FlowIconKey {
  switch (step.kind) {
    case "input":
    case "middleware":
      return step.kind === "input" ? "input" : "check"
    case "db":
      return step.op === "select" || step.op === "query" ? "read" : "write"
    case "call":
    case "external":
      return "call"
    case "publish":
    case "consume":
      return "event"
    case "respond":
      return "respond"
    case "throw":
      return "error"
    case "branch":
      return "branch"
    default:
      return "note"
  }
}

const notePlain = (step: FlowStepView): string | null => {
  if (step.kind === "note") return step.text
  return step.note?.text ?? null
}

/** The generated plain label of a step, before the five-word cut. */
export function stepText(step: FlowStepView, t: Tr): string {
  const note = notePlain(step)
  if (note) return note
  switch (step.kind) {
    case "input":
      return t(`structure.flow.step.input.${step.place}`)
    case "middleware":
      return step.role === "authn"
        ? t("structure.flow.step.authn")
        : step.role === "authz"
          ? t("structure.flow.step.authz")
          : t("structure.flow.step.check", { name: step.name })
    case "db": {
      const tables = tablesText(step.tables)
      const key = step.raw ? "raw" : step.op
      return t(`structure.flow.step.db.${key}`, { tables })
    }
    case "call":
      return t(step.recursive ? "structure.flow.step.callAgain" : "structure.flow.step.call", { fn: step.fn })
    case "external":
      return t("structure.flow.step.external", { service: serviceName(step.service) })
    case "publish":
      return t("structure.flow.step.publish", { queue: serviceName(step.queue) })
    case "consume":
      return t("structure.flow.step.consume", { queue: serviceName(step.queue) })
    case "branch":
      return t("structure.flow.step.branch", { cond: step.cond })
    case "tx":
      return t("structure.flow.step.tx")
    case "respond":
      return t("structure.flow.step.respond", { statuses: step.statuses.join(` ${t("structure.flow.or")} `) || "200" })
    case "throw":
      return exitText(step.exit, t)
    default:
      return step.label
  }
}

export function exitText(exit: { status: number | null; code?: string; message?: string }, t: Tr): string {
  const why = exit.message || exit.code || ""
  const head = exit.status === null ? t("structure.flow.exit.error") : String(exit.status)
  return why ? `${head} · ${why}` : head
}

function nodeFor(step: FlowStepView, t: Tr): Pick<FlowNode, "label" | "title" | "icon" | "planned" | "ai" | "inexact" | "inLoop" | "kind" | "stepId" | "error"> {
  const text = stepText(step, t)
  return {
    stepId: step.id,
    kind: step.kind,
    label: clipWords(text),
    title: text,
    icon: flowIconKey(step),
    planned: !!step.planned,
    ai: !!step.note || step.confidence === "ai",
    inexact: step.confidence === "inexact",
    inLoop: !!step.inLoop,
    error: step.kind === "throw",
  }
}

export interface LayoutFlowOptions {
  /** Call ids whose children are shown, or hidden when listed in `collapsed`. Default: depth 0 calls open, deeper closed. */
  expanded?: ReadonlySet<string>
  collapsed?: ReadonlySet<string>
}

export function layoutFlow(steps: FlowStepView[], t: Tr, opts: LayoutFlowOptions = {}): FlowLayout {
  const g = FLOW_GEO
  const cx = g.pad + g.colW / 2
  const nodes: FlowNode[] = []
  const pills: FlowPill[] = []
  const brackets: FlowBracket[] = []
  const edges: FlowEdge[] = []
  let y = g.pad
  let prev: { id: string; bottom: number } | null = null
  let maxRight = g.pad + g.colW
  let seq = 0

  const widthAt = (depth: number) => g.colW - depth * 2 * g.bracketInset

  const link = (to: FlowNode) => {
    if (prev) edges.push({ id: `e${seq++}`, kind: "main", x1: cx, y1: prev.bottom, x2: cx, y2: to.y, dashed: to.planned })
    prev = { id: to.id, bottom: to.y + to.h }
  }

  const addNode = (step: FlowStepView, depth: number, shape: "box" | "diamond", extra?: Partial<FlowNode>): FlowNode => {
    const w = widthAt(depth)
    const h = shape === "diamond" ? g.diamondH : g.nodeH
    if (prev) y += g.gap
    const node: FlowNode = { id: `n${seq++}`, shape, x: cx - w / 2, y, w, h, ...nodeFor(step, t), collapsible: undefined, ...extra } as FlowNode
    nodes.push(node)
    link(node)
    y += h
    return node
  }

  const addPills = (node: FlowNode, exits: { status: number | null; code?: string; message?: string }[]) => {
    if (!exits.length) return
    const [first] = exits
    if (!first) return
    const text = exitText(first, t)
    const w = Math.min(g.pillMaxW, Math.max(60, Math.round(text.length * 7.4) + 34))
    const x = node.x + node.w + g.pillGap
    const py = node.y + node.h / 2 - g.pillH / 2
    pills.push({ id: `p${seq++}`, ownerId: node.id, x, y: py, w, h: g.pillH, text, status: first.status, more: exits.length - 1 })
    edges.push({ id: `e${seq++}`, kind: "exit", x1: node.x + node.w, y1: node.y + node.h / 2, x2: x, y2: node.y + node.h / 2, dashed: false })
    maxRight = Math.max(maxRight, x + w)
  }

  const bracket = (kind: FlowBracket["kind"], label: string, depth: number, body: () => void) => {
    // the frame starts half a gap below the previous node; the first child adds its own gap below the head
    const top = prev ? y + g.gap / 2 : y
    y = top + (label ? g.bracketHead : 0)
    body()
    y += g.bracketPadBottom
    const w = widthAt(depth)
    brackets.push({ id: `b${seq++}`, kind, x: cx - w / 2, y: top, w, h: y - top, label })
  }

  const walk = (list: FlowStepView[], depth: number, callDepth: number) => {
    for (const step of list) {
      switch (step.kind) {
        case "branch": {
          const node = addNode(step, depth, "diamond")
          if (step.exit) {
            addPills(node, [step.exit])
            if (step.else?.length) bracket("else", t("structure.flow.else"), depth, () => walk(step.else ?? [], depth + 1, callDepth))
          } else {
            if (step.then.length) bracket("then", t("structure.flow.then"), depth, () => walk(step.then, depth + 1, callDepth))
            if (step.else?.length) bracket("else", t("structure.flow.else"), depth, () => walk(step.else ?? [], depth + 1, callDepth))
          }
          break
        }
        case "tx":
          bracket("tx", t("structure.flow.tx"), depth, () => walk(step.steps, depth + 1, callDepth))
          break
        case "call": {
          const hasChildren = step.steps.length > 0
          const open = hasChildren && (opts.collapsed?.has(step.id) ? false : opts.expanded?.has(step.id) ? true : callDepth === 0)
          const node = addNode(step, depth, "box", hasChildren ? { collapsible: { expanded: open, children: countSteps(step.steps) } } : undefined)
          if (open) bracket("call", "", depth, () => walk(step.steps, depth + 1, callDepth + 1))
          void node
          break
        }
        case "middleware": {
          const node = addNode(step, depth, "box")
          addPills(node, step.exits ?? [])
          break
        }
        default:
          addNode(step, depth, "box")
      }
    }
  }

  walk(steps, 0, 0)
  return { nodes, pills, brackets, edges, width: maxRight + g.pad, height: y + g.pad }
}

/** Steps counted recursively (what hides behind a collapsed call). */
export function countSteps(steps: FlowStepView[]): number {
  let n = 0
  for (const s of steps) {
    n += 1
    if (s.kind === "call" || s.kind === "tx") n += countSteps(s.steps)
    if (s.kind === "branch") n += countSteps(s.then) + countSteps(s.else ?? [])
  }
  return n
}

export interface FlowListRow {
  n: number
  id: string
  text: string
  icon: FlowIconKey
  indent: number
  planned: boolean
  ai: boolean
  inexact: boolean
  /** Error exit text of a guard, shown as a small trailing pill. */
  exit?: string
  error: boolean
}

/**
 * The compact variant: plain numbered steps. Calls and transactions are flattened away (their children are the
 * steps), a guard is one row with its exit, a non-terminating branch is a row followed by indented rows.
 */
export function flattenFlow(steps: FlowStepView[], t: Tr): FlowListRow[] {
  const rows: FlowListRow[] = []
  const push = (step: FlowStepView, indent: number, extra?: { exit?: string; text?: string }) => {
    const base = nodeFor(step, t)
    rows.push({
      n: rows.length + 1,
      id: step.id,
      text: extra?.text ?? base.title,
      icon: base.icon,
      indent,
      planned: base.planned,
      ai: base.ai,
      inexact: base.inexact,
      exit: extra?.exit,
      error: base.error,
    })
  }
  const walk = (list: FlowStepView[], indent: number) => {
    for (const step of list) {
      switch (step.kind) {
        case "branch":
          push(step, indent, step.exit ? { exit: exitText(step.exit, t) } : undefined)
          if (!step.exit) walk(step.then, indent + 1)
          if (step.else?.length) walk(step.else, indent + 1)
          break
        case "tx":
          walk(step.steps, indent)
          break
        case "call":
          if (step.steps.length) {
            if (notePlain(step)) push(step, indent)
            walk(step.steps, indent)
          } else push(step, indent)
          break
        case "middleware":
          push(step, indent, step.exits?.length ? { exit: exitText(step.exits[0]!, t) } : undefined)
          break
        default:
          push(step, indent)
      }
    }
  }
  walk(steps, 0)
  return rows
}
