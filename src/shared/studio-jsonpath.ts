/**
 * Студия: a small, safe JSONPath subset for custom providers (docs/studio/custom-providers.md). The paths come from a spec an agent
 * wrote, so nothing here evaluates code: a path is parsed into segments and walked over plain JSON data.
 *
 *   $                        the root
 *   .name  ['name']  ["name"]  a key of an object (own properties only; __proto__, constructor and prototype are refused)
 *   [3]  [-1]                an array element (negative counts from the end)
 *   .*  [*]                  every element of an array or every value of an object
 *   [?(@.key == "x")]        the elements whose (nested) key equals a literal; also != ; literals: "text", 12, true, false, null
 *
 * Not supported: recursive descent (..), slices, unions, scripts, functions. A path is at most 200 characters and 12 segments, and a
 * walk visits at most 20 000 nodes and returns at most 500, so a hostile path or answer cannot run away.
 */
export const JSONPATH_MAX_CHARS = 200
export const JSONPATH_MAX_SEGMENTS = 12
export const JSONPATH_MAX_VISITS = 20_000
export const JSONPATH_MAX_RESULTS = 500

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"])

export type JsonPathLiteral = string | number | boolean | null
export type JsonPathSegment =
  | { t: "key"; name: string }
  | { t: "index"; i: number }
  | { t: "all" }
  | { t: "filter"; keys: string[]; op: "==" | "!="; value: JsonPathLiteral }

export type JsonPathParse = { ok: true; segments: JsonPathSegment[] } | { ok: false; error: string }

const bad = (error: string): JsonPathParse => ({ ok: false, error })

function readQuoted(source: string, start: number): { value: string; end: number } | null {
  const quote = source[start]
  if (quote !== "'" && quote !== '"') return null
  let value = ""
  for (let at = start + 1; at < source.length; at += 1) {
    const char = source[at]!
    if (char === "\\") {
      const next = source[at + 1]
      if (next === undefined) return null
      value += next
      at += 1
    } else if (char === quote) {
      return { value, end: at + 1 }
    } else value += char
  }
  return null
}

function parseFilter(inner: string): JsonPathSegment | string {
  const match = /^\?\(\s*@((?:\.[A-Za-z0-9_-]+)+)\s*(==|!=)\s*(.+?)\s*\)$/.exec(inner)
  if (!match) return "Only filters like [?(@.key == \"value\")] are supported"
  const keys = match[1]!.slice(1).split(".")
  if (keys.some((key) => FORBIDDEN_KEYS.has(key))) return "A forbidden key is used"
  const raw = match[3]!
  let value: JsonPathLiteral
  if (raw === "true") value = true
  else if (raw === "false") value = false
  else if (raw === "null") value = null
  else if (/^-?\d+(\.\d+)?$/.test(raw)) value = Number(raw)
  else {
    const quoted = readQuoted(raw, 0)
    if (!quoted || quoted.end !== raw.length) return "A filter literal is a quoted string, a number, true, false or null"
    value = quoted.value
  }
  return { t: "filter", keys, op: match[2] as "==" | "!=", value }
}

export function parseJsonPath(source: string): JsonPathParse {
  if (typeof source !== "string" || source.length === 0) return bad("The path is empty")
  if (source.length > JSONPATH_MAX_CHARS) return bad(`The path is longer than ${JSONPATH_MAX_CHARS} characters`)
  if (source[0] !== "$") return bad("A path starts with $")
  const segments: JsonPathSegment[] = []
  let at = 1
  while (at < source.length) {
    if (segments.length >= JSONPATH_MAX_SEGMENTS) return bad(`A path has at most ${JSONPATH_MAX_SEGMENTS} steps`)
    const char = source[at]!
    if (char === ".") {
      if (source[at + 1] === ".") return bad("Recursive descent (..) is not supported")
      const rest = /^[A-Za-z0-9_-]+|^\*/.exec(source.slice(at + 1))
      if (!rest) return bad("A name or * must follow a dot")
      if (rest[0] === "*") segments.push({ t: "all" })
      else {
        if (FORBIDDEN_KEYS.has(rest[0])) return bad("A forbidden key is used")
        segments.push({ t: "key", name: rest[0] })
      }
      at += 1 + rest[0].length
    } else if (char === "[") {
      const quoted = readQuoted(source, at + 1)
      if (quoted) {
        if (source[quoted.end] !== "]") return bad("A quoted key must be closed with ]")
        if (FORBIDDEN_KEYS.has(quoted.value)) return bad("A forbidden key is used")
        segments.push({ t: "key", name: quoted.value })
        at = quoted.end + 1
        continue
      }
      const close = source.indexOf("]", at)
      if (close < 0) return bad("A [ is not closed")
      let inner = source.slice(at + 1, close)
      // A filter may contain "]" inside a quoted literal: extend to the real closing bracket.
      if (inner.startsWith("?(")) {
        let end = at + 1
        let quote: string | null = null
        for (; end < source.length; end += 1) {
          const c = source[end]!
          if (quote) {
            if (c === "\\") end += 1
            else if (c === quote) quote = null
          } else if (c === "'" || c === '"') quote = c
          else if (c === "]") break
        }
        if (end >= source.length) return bad("A [ is not closed")
        inner = source.slice(at + 1, end)
        const filter = parseFilter(inner)
        if (typeof filter === "string") return bad(filter)
        segments.push(filter)
        at = end + 1
        continue
      }
      if (inner === "*") segments.push({ t: "all" })
      else if (/^-?\d{1,6}$/.test(inner)) segments.push({ t: "index", i: Number(inner) })
      else return bad("Inside [ ] expect an index, *, a quoted key or a filter")
      at = close + 1
    } else return bad(`Unexpected character "${char}" in the path`)
  }
  return { ok: true, segments }
}

const hasOwn = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key)
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

function pick(value: unknown, keys: string[]): unknown {
  let current = value
  for (const key of keys) {
    if (!isObject(current) || !hasOwn(current, key)) return undefined
    current = current[key]
  }
  return current
}

/** Every value the path selects, in document order (an empty list when nothing matches). */
export function queryJsonPath(root: unknown, path: string | JsonPathSegment[]): unknown[] {
  let segments: JsonPathSegment[]
  if (typeof path === "string") {
    const parsed = parseJsonPath(path)
    if (!parsed.ok) return []
    segments = parsed.segments
  } else segments = path
  let nodes: unknown[] = [root]
  let visits = 0
  for (const segment of segments) {
    const next: unknown[] = []
    for (const node of nodes) {
      visits += 1
      if (visits > JSONPATH_MAX_VISITS) return next.slice(0, JSONPATH_MAX_RESULTS)
      if (segment.t === "key") {
        if (isObject(node) && hasOwn(node, segment.name)) next.push(node[segment.name])
      } else if (segment.t === "index") {
        if (Array.isArray(node)) {
          const at = segment.i < 0 ? node.length + segment.i : segment.i
          if (at >= 0 && at < node.length) next.push(node[at])
        }
      } else if (segment.t === "all") {
        const list = Array.isArray(node) ? node : isObject(node) ? Object.values(node) : []
        for (const item of list) {
          visits += 1
          if (visits > JSONPATH_MAX_VISITS) break
          next.push(item)
        }
      } else if (Array.isArray(node)) {
        for (const item of node) {
          visits += 1
          if (visits > JSONPATH_MAX_VISITS) break
          const found = pick(item, segment.keys)
          if (segment.op === "==" ? found === segment.value : found !== segment.value) next.push(item)
        }
      }
      if (next.length > JSONPATH_MAX_RESULTS) break
    }
    nodes = next.slice(0, JSONPATH_MAX_RESULTS)
    if (nodes.length === 0) return nodes
  }
  return nodes
}

/** The first selected value, or undefined. */
export const firstJsonPath = (root: unknown, path: string): unknown => queryJsonPath(root, path)[0]
