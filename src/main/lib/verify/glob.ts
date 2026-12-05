/**
 * A small glob matcher (no dependency, no regular expressions, so no backtracking blow-up): double star, star, ?, {a,b}, [abc].
 * Paths are posix and relative. A double star segment matches zero or more directories; a pattern without a slash
 * matches in the root folder only. Matching is segment by segment with a memo table: O(path segments * pattern segments).
 */
export const MAX_BRACE_OUTPUT = 256
export const MAX_GLOB_LENGTH = 200

/** Brace expansion, iterative, capped: `{a,b}{c,d}` is 4 patterns, never exponential work. Null when the cap is exceeded. */
export function expandBraces(pattern: string): string[] | null {
  const queue = [pattern]
  const done: string[] = []
  let guard = 0
  while (queue.length) {
    if (++guard > 4096) return null
    const current = queue.shift()!
    const start = current.indexOf("{")
    if (start < 0) { done.push(current); if (done.length > MAX_BRACE_OUTPUT) return null; continue }
    let depth = 0
    let end = -1
    for (let i = start; i < current.length; i += 1) {
      if (current[i] === "{") depth += 1
      else if (current[i] === "}" && --depth === 0) { end = i; break }
    }
    if (end < 0) { done.push(current); continue }
    const inner = current.slice(start + 1, end)
    const parts: string[] = []
    let level = 0
    let from = 0
    for (let j = 0; j < inner.length; j += 1) {
      if (inner[j] === "{") level += 1
      else if (inner[j] === "}") level -= 1
      else if (inner[j] === "," && level === 0) { parts.push(inner.slice(from, j)); from = j + 1 }
    }
    parts.push(inner.slice(from))
    const head = current.slice(0, start)
    const tail = current.slice(end + 1)
    for (const part of parts) { queue.push(head + part + tail); if (queue.length + done.length > MAX_BRACE_OUTPUT * 4) return null }
  }
  return done
}

/** A class like `[a-z]`, `[!x]`: returns whether `ch` is in it. A reversed range (`z-a`) is empty, never an error. */
function inClass(body: string, ch: string): boolean {
  let negate = false
  let i = 0
  if (body[0] === "!" || body[0] === "^") { negate = true; i = 1 }
  let hit = false
  for (; i < body.length; i += 1) {
    if (body[i + 1] === "-" && i + 2 < body.length) { if (ch >= body[i]! && ch <= body[i + 2]!) hit = true; i += 2 }
    else if (body[i] === ch) hit = true
  }
  return negate ? !hit : hit
}

/** One path segment against one pattern segment (`*`, `?`, `[..]`, literals); greedy with one backtrack point per star. */
export function matchSegment(pattern: string, text: string): boolean {
  let p = 0
  let t = 0
  let starP = -1
  let starT = 0
  while (t < text.length) {
    const pc = pattern[p]
    if (pc === "*") { starP = p; starT = t; p += 1; continue }
    let advance = 0
    if (pc === "?") advance = 1
    else if (pc === "[") {
      const close = pattern.indexOf("]", p + 2)
      if (close > 0) { if (inClass(pattern.slice(p + 1, close), text[t]!)) { p = close + 1; t += 1; continue } }
      else if (text[t] === "[") advance = 1
    } else if (pc === "\\" && p + 1 < pattern.length) { if (pattern[p + 1] === text[t]) { p += 2; t += 1; continue } }
    else if (pc !== undefined && pc === text[t]) advance = 1
    if (advance) { p += 1; t += 1; continue }
    if (starP >= 0) { p = starP + 1; starT += 1; t = starT; continue }
    return false
  }
  while (pattern[p] === "*") p += 1
  return p === pattern.length
}

function segmentsOf(pattern: string): string[] {
  const out: string[] = []
  for (const raw of pattern.split("/")) {
    if (raw === "") continue
    if (raw === "**") { if (out[out.length - 1] !== "**") out.push("**"); continue }
    if (raw.includes("**")) {
      // `**.ts`, `a**`: a double star inside a segment reaches across folders like a segment of its own
      const collapsed = raw.replace(/\*{2,}/g, "*")
      if (raw.startsWith("**") && out[out.length - 1] !== "**") out.push("**")
      out.push(collapsed)
      if (raw.endsWith("**") && !raw.startsWith("**")) out.push("**")
      continue
    }
    out.push(raw)
  }
  return out
}

interface Compiled { segments: string[] }
const cache = new Map<string, Compiled[] | null>()

/** Validate and compile; null when the pattern is not acceptable (too long, unbalanced brace, too many alternatives). */
export function compileGlob(pattern: string): Compiled[] | null {
  const hit = cache.get(pattern)
  if (hit !== undefined) return hit
  let compiled: Compiled[] | null = null
  if (pattern.length <= MAX_GLOB_LENGTH && !/\0/.test(pattern)) {
    const clean = pattern.replace(/^\.\//, "").replace(/^\//, "")
    const braces = (clean.match(/\{/g) ?? []).length === (clean.match(/\}/g) ?? []).length
    const expanded = braces ? expandBraces(clean) : null
    if (expanded) compiled = expanded.map((p) => ({ segments: segmentsOf(p) }))
  }
  if (cache.size > 500) cache.clear()
  cache.set(pattern, compiled)
  return compiled
}

export const isValidGlob = (pattern: string): boolean => compileGlob(pattern) !== null

function matchSegments(pattern: string[], path: string[]): boolean {
  const width = path.length + 1
  const memo = new Int8Array((pattern.length + 1) * width) // 0 unknown, 1 yes, 2 no
  const go = (i: number, j: number): boolean => {
    const key = i * width + j
    if (memo[key]) return memo[key] === 1
    let result: boolean
    if (i === pattern.length) result = j === path.length
    else if (pattern[i] === "**") result = go(i + 1, j) || (j < path.length && go(i, j + 1))
    else result = j < path.length && matchSegment(pattern[i]!, path[j]!) && go(i + 1, j + 1)
    memo[key] = result ? 1 : 2
    return result
  }
  return go(0, 0)
}

export function matchGlob(pattern: string, path: string): boolean {
  const compiled = compileGlob(pattern)
  if (!compiled) return false
  const parts = path.split("/").filter(Boolean)
  return compiled.some((c) => matchSegments(c.segments, parts))
}

export function matchesAny(path: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => matchGlob(pattern, path))
}

/** Folders that never feed a fingerprint when their files are NOT tracked by git (a tracked file under them is a deliberate input). */
export const ALWAYS_IGNORED = [
  "**/node_modules/**", ".git/**", "**/.git/**", "**/dist/**", "**/.next/**", "**/__pycache__/**", "**/*.pyc", "**/*.log",
  "**/.turbo/**", "**/coverage/**", "**/.venv/**", "**/evidence/**", "**/test-results/**", "**/playwright-report/**",
]
/** Never an input, tracked or not. */
const NEVER = ["**/node_modules/**", ".git/**", "**/.git/**"]

export const isIgnored = (path: string): boolean => matchesAny(path, ALWAYS_IGNORED)
export const isNeverInput = (path: string): boolean => matchesAny(path, NEVER)
