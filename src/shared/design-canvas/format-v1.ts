/**
 * The frame format of the screen canvas.
 *
 * One frame = one JSONL file. Line 1 is the header (`v`, `screen`, `dev`, size, position); every next line is one element, and
 * the line order is the z-order. Keys are written in a fixed order, defaults are not written, numbers are plain (no `px`).
 *
 * Parsing is forgiving and reports EVERYTHING at once: a bad line is skipped and listed, a doubtful value is fixed and listed as
 * a warning, so an agent corrects a whole frame in one round. Nothing here touches the disk (src/main/lib/design/canvas-store.ts).
 */
import { DEFAULT_TOKEN_KEYS, suggestToken } from "./tokens"

export const CANVAS_DIR = "canvas"
export const CANVAS_FORMAT_VERSION = 1
export const CANVAS_LIMITS = {
  /** One frame file, in UTF-8 bytes (the other design files keep 64 KB). */
  fileBytes: 256 * 1024,
  /** Elements in one frame; the editor draws only the visible frames, up to ~300 elements each. */
  elements: 500,
  frame: { min: 1, max: 4000 },
  coord: 20000,
  id: 40,
  text: 2000,
  /** One image in `media/`, in bytes. */
  mediaBytes: 2 * 1024 * 1024,
} as const

export const ELEMENT_TYPES = ["text", "rect", "image", "icon", "button", "input"] as const
export type ElementType = (typeof ELEMENT_TYPES)[number]
export const ALIGNS = ["left", "center", "right"] as const
export const FITS = ["cover", "contain"] as const

export interface FrameMeta {
  /** `screen:<app>/<slug>` */
  screen: string
  /** Device key: `m390`, `web1200` ... */
  dev: string
  w: number
  h: number
  title: string
  bg: string
  /** Position of the frame on the canvas. */
  x: number
  y: number
}

/** One flat element: only the fields its type uses are set (the parser drops the others with a warning). */
export interface CanvasElement {
  id: string
  t: ElementType
  /** Parent element id: x and y are then relative to the parent's box. */
  p?: string
  x: number
  y: number
  w: number
  h: number
  text?: string
  /** Placeholder of an input. */
  ph?: string
  size?: number
  weight?: number
  color?: string
  align?: (typeof ALIGNS)[number]
  fill?: string
  r?: number
  stroke?: string
  sw?: number
  src?: string
  fit?: (typeof FITS)[number]
  /** Gora icon name (see canvas-icons.ts). */
  name?: string
  /** Transition to a screen key (becomes code later). */
  go?: string
  /** Endpoint or data field (becomes code later). */
  bind?: string
  /** A hint for the future markup; never drawn. */
  note?: string
  hide?: boolean
  lock?: boolean
}

export interface CanvasFrame { meta: FrameMeta; elements: CanvasElement[] }

export interface FrameIssue { line: number; field?: string; message: string; hint?: string }
export interface ParseResult {
  /** True when nothing was wrong at all (warnings aside). */
  ok: boolean
  /** The frame as far as it could be read; null only when the header is unusable. */
  frame: CanvasFrame | null
  errors: FrameIssue[]
  warnings: FrameIssue[]
}

// ---- field specs ----
type Kind = "num" | "str" | "color" | "bool" | "align" | "fit" | "weight"
interface FieldSpec { kind: Kind; def?: unknown; max?: number }

const COMMON: Record<string, FieldSpec> = {
  id: { kind: "str", max: CANVAS_LIMITS.id }, p: { kind: "str", max: CANVAS_LIMITS.id },
  x: { kind: "num", def: 0 }, y: { kind: "num", def: 0 }, w: { kind: "num" }, h: { kind: "num" },
  go: { kind: "str", max: 120 }, bind: { kind: "str", max: 120 }, note: { kind: "str", max: 400 },
  hide: { kind: "bool", def: false }, lock: { kind: "bool", def: false },
}
const TEXTY: Record<string, FieldSpec> = {
  text: { kind: "str", def: "", max: CANVAS_LIMITS.text }, size: { kind: "num", def: 16 }, weight: { kind: "weight", def: 400 },
  color: { kind: "color", def: "$fg" },
}
const BY_TYPE: Record<ElementType, Record<string, FieldSpec>> = {
  text: { ...TEXTY, align: { kind: "align", def: "left" } },
  rect: { fill: { kind: "color", def: "$surface" }, r: { kind: "num", def: 0 }, stroke: { kind: "color" }, sw: { kind: "num", def: 1 } },
  image: { src: { kind: "str", max: 200 }, r: { kind: "num", def: 0 }, fit: { kind: "fit", def: "cover" } },
  icon: { name: { kind: "str", max: 40 }, color: { kind: "color", def: "$fg" } },
  button: { ...TEXTY, text: { kind: "str", def: "", max: 200 }, weight: { kind: "weight", def: 700 }, color: { kind: "color", def: "$accentFg" }, fill: { kind: "color", def: "$accent" }, r: { kind: "num", def: 8 }, align: { kind: "align", def: "center" } },
  input: { ...TEXTY, ph: { kind: "str", def: "", max: 200 }, fill: { kind: "color", def: "$bg" }, stroke: { kind: "color", def: "$border" }, r: { kind: "num", def: 8 } },
}
const specOf = (t: ElementType, field: string): FieldSpec | undefined => COMMON[field] ?? BY_TYPE[t][field]

/** Default height of an element that has no `h` (the others, and text, need a size or are measured). */
const DEFAULT_H: Partial<Record<ElementType, number>> = { button: 48, input: 48 }

/** Key order of one written element line. */
const ELEMENT_KEYS = ["id", "t", "p", "x", "y", "w", "h", "text", "ph", "size", "weight", "color", "align", "fill", "r", "stroke", "sw", "src", "fit", "name", "go", "bind", "note", "hide", "lock"] as const
const META_KEYS = ["v", "screen", "dev", "w", "h", "title", "bg", "x", "y"] as const

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/
const DEV_RE = /^[a-z][a-z0-9]{0,15}$/
export const SCREEN_RE = /^screen:([a-z0-9]+(?:-[a-z0-9]+)*)\/([a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)*)$/
/** `src` of an image: a file of the project's `media/` folder or a Gora asset; an address on the net is never fetched. */
const SRC_RE = /^(?:media\/[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.(?:png|jpe?g|webp|gif|svg)|gora-asset:\/\/[A-Za-z0-9._~\/-]{1,160})$/
const SAFE_COLOR_RE = /^(?:\$[A-Za-z][A-Za-z0-9]{0,23}|#[0-9a-fA-F]{3,8}|(?:rgb|rgba|hsl|hsla)\([0-9a-zA-Z.,%\s\/-]{1,60}\)|[a-zA-Z]{3,24})$/

export const frameKey = (app: string, slug: string, dev: string): string => `${app}/${slug}.${dev}`
export const frameFileName = (slug: string, dev: string): string => `${slug}.${dev}.jsonl`

/** The `<app>`, `<slug>` and `<dev>` a frame has per its header (null when the screen key is malformed). */
export function framePathOf(meta: Pick<FrameMeta, "screen" | "dev">): { app: string; slug: string; dev: string } | null {
  const m = SCREEN_RE.exec(meta.screen)
  return m && DEV_RE.test(meta.dev) ? { app: m[1]!, slug: m[2]!, dev: meta.dev } : null
}

const round = (n: number): number => Math.round(n * 100) / 100

function coerceNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null
  if (typeof v === "string") {
    const m = /^\s*(-?\d+(?:\.\d+)?)\s*(?:px)?\s*$/i.exec(v)
    return m ? Number(m[1]) : null
  }
  return null
}

interface Ctx { line: number; errors: FrameIssue[]; warnings: FrameIssue[]; tokenKeys: readonly string[] }

function coerce(spec: FieldSpec, field: string, raw: unknown, ctx: Ctx): unknown | undefined {
  const bad = (message: string, hint?: string): undefined => { ctx.errors.push({ line: ctx.line, field, message, ...(hint ? { hint } : {}) }); return undefined }
  switch (spec.kind) {
    case "num": {
      const n = coerceNumber(raw)
      if (n === null) return bad(`${field} must be a number, got ${JSON.stringify(raw)}`)
      if (Math.abs(n) > CANVAS_LIMITS.coord) return bad(`${field} is outside ±${CANVAS_LIMITS.coord}`)
      return round(n)
    }
    case "weight": {
      const n = coerceNumber(raw)
      if (n === null || n < 100 || n > 900) return bad(`weight must be 100..900, got ${JSON.stringify(raw)}`)
      return Math.round(n / 100) * 100
    }
    case "str": {
      if (typeof raw !== "string") return bad(`${field} must be a string`)
      if (spec.max !== undefined && raw.length > spec.max) return bad(`${field} is longer than ${spec.max} characters`)
      return raw
    }
    case "bool": {
      if (typeof raw === "boolean") return raw
      if (raw === 1 || raw === "1" || raw === "true") return true
      if (raw === 0 || raw === "0" || raw === "false") return false
      return bad(`${field} must be true or false`)
    }
    case "align": case "fit": {
      const list: readonly string[] = spec.kind === "align" ? ALIGNS : FITS
      if (typeof raw === "string" && list.includes(raw)) return raw
      return bad(`${field} must be one of ${list.join(", ")}`)
    }
    case "color": {
      if (typeof raw !== "string" || !SAFE_COLOR_RE.test(raw.trim())) return bad(`${field} is not a colour (use $token, #hex, rgb()/hsl() or a name)`)
      const v = raw.trim()
      if (v.startsWith("$") && !ctx.tokenKeys.includes(v.slice(1))) {
        const hint = suggestToken(v.slice(1), ctx.tokenKeys)
        ctx.warnings.push({ line: ctx.line, field, message: `unknown token ${v}; the default text colour is used`, ...(hint ? { hint: `maybe $${hint}` } : {}) })
      }
      return v
    }
  }
}

function parseHeader(obj: Record<string, unknown>, ctx: Ctx): FrameMeta | null {
  let ok = true
  const fail = (field: string, message: string) => { ctx.errors.push({ line: ctx.line, field, message }); ok = false }
  for (const k of Object.keys(obj)) if (!(META_KEYS as readonly string[]).includes(k)) ctx.warnings.push({ line: ctx.line, field: k, message: `unknown header field ${k} is ignored` })
  if (coerceNumber(obj.v) !== CANVAS_FORMAT_VERSION) fail("v", `v must be ${CANVAS_FORMAT_VERSION}`)
  const screen = typeof obj.screen === "string" ? obj.screen : ""
  if (!SCREEN_RE.test(screen)) fail("screen", "screen must look like screen:<app>/<slug>, lowercase letters, digits, hyphens, dots in the slug")
  const dev = typeof obj.dev === "string" ? obj.dev : ""
  if (!DEV_RE.test(dev)) fail("dev", "dev must be a short lowercase key such as m390 or web1200")
  const size = (field: "w" | "h"): number => {
    const n = coerceNumber(obj[field])
    if (n === null || n < CANVAS_LIMITS.frame.min || n > CANVAS_LIMITS.frame.max) { fail(field, `${field} must be a number ${CANVAS_LIMITS.frame.min}..${CANVAS_LIMITS.frame.max}`); return 0 }
    return Math.round(n)
  }
  const w = size("w"), h = size("h")
  const pos = (field: "x" | "y"): number => {
    if (obj[field] === undefined) return 0
    const n = coerceNumber(obj[field])
    if (n === null || Math.abs(n) > CANVAS_LIMITS.coord * 10) { fail(field, `${field} must be a number`); return 0 }
    return round(n)
  }
  const x = pos("x"), y = pos("y")
  let bg = "$bg"
  if (obj.bg !== undefined) {
    const c = coerce({ kind: "color" }, "bg", obj.bg, ctx)
    if (typeof c === "string") bg = c
    else ok = false
  }
  const title = typeof obj.title === "string" ? obj.title.slice(0, 120) : ""
  if (obj.title !== undefined && typeof obj.title !== "string") fail("title", "title must be a string")
  return ok ? { screen, dev, w, h, title, bg, x, y } : null
}

function parseElement(obj: Record<string, unknown>, ctx: Ctx): CanvasElement | null {
  const before = ctx.errors.length
  const t = obj.t
  if (typeof t !== "string" || !(ELEMENT_TYPES as readonly string[]).includes(t)) {
    ctx.errors.push({ line: ctx.line, field: "t", message: `t must be one of ${ELEMENT_TYPES.join(", ")}, got ${JSON.stringify(t)}` })
    return null
  }
  const type = t as ElementType
  const out: Record<string, unknown> = { t: type }
  for (const [field, raw] of Object.entries(obj)) {
    if (field === "t") continue
    const spec = specOf(type, field)
    if (!spec) {
      const also = (Object.keys(BY_TYPE) as ElementType[]).filter((o) => o !== type && BY_TYPE[o][field]).join(", ")
      ctx.warnings.push({ line: ctx.line, field, message: `field ${field} is ignored on ${type}`, ...(also ? { hint: `${field} belongs to ${also}` } : {}) })
      continue
    }
    const v = coerce(spec, field, raw, ctx)
    if (v !== undefined) out[field] = v
  }
  if (typeof out.id !== "string" || out.id === "") ctx.errors.push({ line: ctx.line, field: "id", message: "id is required" })
  else if (!ID_RE.test(out.id as string)) ctx.errors.push({ line: ctx.line, field: "id", message: "id may hold letters, digits, - and _ and must start with a letter or digit" })
  if (out.w === undefined) ctx.errors.push({ line: ctx.line, field: "w", message: "w is required" })
  if (out.h === undefined) {
    const d = DEFAULT_H[type]
    if (d !== undefined) out.h = d
    else if (type === "icon" && typeof out.w === "number") out.h = out.w
    else if (type === "text") out.h = 0 // measured at render time: `textHeight`
    else ctx.errors.push({ line: ctx.line, field: "h", message: "h is required" })
  }
  if ((out.w as number) < 0 || (out.h as number) < 0) ctx.errors.push({ line: ctx.line, field: "w", message: "w and h cannot be negative" })
  if (type === "image" && typeof out.src === "string" && !SRC_RE.test(out.src)) ctx.errors.push({ line: ctx.line, field: "src", message: "src must be media/<file>.png|jpg|webp|gif|svg or a gora-asset:// address; addresses on the net are blocked" })
  if (type === "icon" && out.name === undefined) ctx.errors.push({ line: ctx.line, field: "name", message: "name is required for an icon" })
  if (ctx.errors.length > before) return null
  if (out.x === undefined) out.x = 0
  if (out.y === undefined) out.y = 0
  return out as unknown as CanvasElement
}

/** Parse the text of a frame file. Never throws; every problem of every line is in `errors` / `warnings`. */
export function parseFrame(text: string, options: { tokenKeys?: readonly string[] } = {}): ParseResult {
  const errors: FrameIssue[] = [], warnings: FrameIssue[] = []
  const tokenKeys = options.tokenKeys ?? DEFAULT_TOKEN_KEYS
  const lines = text.replace(/^﻿/, "").split(/\r?\n/)
  let meta: FrameMeta | null = null
  let headerSeen = false
  const elements: CanvasElement[] = []
  const ids = new Set<string>()
  const parents: Array<{ el: CanvasElement; line: number }> = []
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!.trim()
    if (raw === "") continue
    const ctx: Ctx = { line: i + 1, errors, warnings, tokenKeys }
    let obj: unknown
    try { obj = JSON.parse(raw) } catch (e) {
      errors.push({ line: ctx.line, message: `not valid JSON (${(e as Error).message.slice(0, 80)})` })
      if (!headerSeen) headerSeen = true
      continue
    }
    if (typeof obj !== "object" || obj === null || Array.isArray(obj)) { errors.push({ line: ctx.line, message: "a line must be a JSON object" }); headerSeen = true; continue }
    if (!headerSeen) {
      headerSeen = true
      if ("v" in obj || !("t" in obj)) { meta = parseHeader(obj as Record<string, unknown>, ctx); continue }
      errors.push({ line: ctx.line, message: "the first line must be the header {\"v\":1,\"screen\":...,\"dev\":...,\"w\":...,\"h\":...}" })
    }
    const el = parseElement(obj as Record<string, unknown>, ctx)
    if (!el) continue
    if (ids.has(el.id)) {
      let n = 2
      while (ids.has(`${el.id}_${n}`)) n++
      warnings.push({ line: ctx.line, field: "id", message: `duplicate id ${el.id}, renamed to ${el.id}_${n}` })
      el.id = `${el.id}_${n}`
    }
    ids.add(el.id)
    elements.push(el)
    if (el.p !== undefined) parents.push({ el, line: ctx.line })
    if (elements.length > CANVAS_LIMITS.elements) { errors.push({ line: ctx.line, message: `more than ${CANVAS_LIMITS.elements} elements in one frame` }); break }
  }
  if (!headerSeen) errors.push({ line: 1, message: "the file is empty" })
  // a parent that is not there (or comes later, or is itself) means the frame root
  const seen = new Set<string>()
  for (const el of elements) {
    if (el.p !== undefined && (el.p === el.id || !seen.has(el.p))) {
      warnings.push({ line: parents.find((x) => x.el === el)?.line ?? 0, field: "p", message: `parent ${el.p} is not an element above this one; the element goes to the frame root` })
      delete el.p
    }
    seen.add(el.id)
  }
  return { ok: errors.length === 0, frame: meta ? { meta, elements } : null, errors, warnings }
}

const isDefault = (spec: FieldSpec | undefined, v: unknown): boolean => spec !== undefined && "def" in spec && spec.def === v

/** The canonical text of a frame: fixed key order, defaults left out, one line per element. */
export function serializeFrame(frame: CanvasFrame): string {
  const { meta } = frame
  const head: Record<string, unknown> = { v: CANVAS_FORMAT_VERSION, screen: meta.screen, dev: meta.dev, w: meta.w, h: meta.h }
  if (meta.title) head.title = meta.title
  if (meta.bg !== "$bg") head.bg = meta.bg
  if (meta.x !== 0) head.x = meta.x
  if (meta.y !== 0) head.y = meta.y
  const lines = [JSON.stringify(META_KEYS.filter((k) => k in head).reduce<Record<string, unknown>>((o, k) => { o[k] = head[k]; return o }, {}))]
  for (const el of frame.elements) {
    const o: Record<string, unknown> = {}
    for (const k of ELEMENT_KEYS) {
      const v = (el as unknown as Record<string, unknown>)[k]
      if (v === undefined) continue
      if (k !== "id" && k !== "t" && isDefault(specOf(el.t, k), v)) continue
      if (k === "h" && ((el.t === "text" && v === 0) || DEFAULT_H[el.t] === v || (el.t === "icon" && v === el.w))) continue
      if ((k === "x" || k === "y") && v === 0) continue
      if (typeof v === "number") o[k] = round(v)
      else o[k] = v
    }
    lines.push(JSON.stringify(o))
  }
  return `${lines.join("\n")}\n`
}

/** Validate a frame object the way a file is validated (the text round trip), for writers that hold objects. */
export function validateFrame(frame: CanvasFrame): ParseResult {
  return parseFrame(serializeFrame(frame))
}

export { DEFAULT_TOKEN_KEYS }
