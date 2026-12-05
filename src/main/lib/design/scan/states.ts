/**
 * State hints: does the code of a screen show a loading, empty or error state? Plain-text heuristics over the route file, the files it
 * imports within two hops (same app) and, for the Next app router, the loading.* / error.* convention files up the directory chain.
 * Only a hint (the consumer marks the drift item `probable`). Read-only, never throws.
 *
 * Consumers only read entries that exist: a route with confidence "low" is omitted from the result, which means "unknown", not "no state".
 */
import { DESIGN_SCAN_LIMITS } from "../../../../shared/design-scan"
import type { ScanRoute } from "../../../../shared/design-scan"
import type { StateEvidence, StateHints, StateName } from "./facts"
import { reachable, type ImportGraph } from "./graph"
import type { ScanContext } from "./types"

const MAX_TEXT = 200_000
const MAX_HOPS = 2
/** Hard cap on files read for one route (the walk is already bounded by hops). */
const MAX_FILES_PER_ROUTE = 40

/*
 * Pattern table (run on comment-stripped text, strings kept because UI text counts). Anchors keep a bare word in a type name or an
 * import from counting.
 *
 * loading
 *   isLoading|isPending|isFetching     identifier, word-bounded
 *   loading ? / loading && / if (loading / loading={   a variable or prop in a condition (not <img loading="lazy">)
 *   <Loading* <Spinner* <Skeleton* <Suspense          components
 *   fallback=   aria-busy              Suspense fallback, busy region
 *   status === "loading"|"pending"
 *   text "Loading" right after > or a quote
 * empty
 *   .length === 0 / == 0               emptiness test
 *   !x.length                          negated length (not !==)
 *   .length > 0 ?                      ternary on non-empty
 *   isEmpty  emptyText  EmptyState  <Empty*
 *   text "No <word> yet|found", "Nothing to show"
 * error
 *   isError|hasError
 *   error && / error ?                 not preceded by . or a word char, `?.` and `??` excluded
 *   {error} in JSX                     not a destructuring or an import
 *   error.message  <ErrorBoundary  ErrorState  onError
 *   catch (  .catch(  status === "error"  text "went wrong"
 */
const PATTERNS: Record<StateName, RegExp[]> = {
  loading: [
    /\b(?:isLoading|isPending|isFetching)\b/,
    /(?<![\w$.])loading\s*(?:&&|\?(?![.?]))/,
    /\bif\s*\(\s*!?\s*loading\b/,
    /\bloading=\{/,
    /<(?:Loading|Spinner|Skeleton)\w*|<Suspense\b/,
    /\bfallback=/,
    /\baria-busy\b/,
    /\bstatus\s*===?\s*["'`](?:loading|pending)["'`]/,
    /(?:>|["'`])\s*Loading\b/,
  ],
  empty: [
    /\.length\s*===?\s*0(?![\d.])/,
    /!\s*[\w$.?\]\[]+\.length\b/,
    /\.length\s*>\s*0\s*\?/,
    /\bisEmpty\b|\bemptyText\b|\bEmptyState\b|<Empty\w*/,
    /\bNo\s+[\w-]+(?:\s+[\w-]+)?\s+(?:yet|found)\b|\bNothing to show\b/,
  ],
  error: [
    /\b(?:isError|hasError)\b/,
    /(?<![\w$.])error\s*(?:&&|\?(?![.?]))/,
    /(?<!(?:const|let|var|import|type)\s+)(?<![(,]\s*)\{\s*error\s*\}/,
    /(?<![\w$])error\.message\b/,
    /<ErrorBoundary\b|\bErrorState\b|\bonError\b/,
    /\bcatch\s*\(|\.catch\s*\(/,
    /\bstatus\s*===?\s*["'`]error["'`]/,
    /\bwent wrong\b/,
  ],
}
const STATES: StateName[] = ["loading", "empty", "error"]

/** Blanks comments (keeps newlines so line numbers hold) and leaves string contents in place. '/" strings end at a newline so a stray apostrophe in JSX text cannot swallow the file. */
export function stripComments(src: string): string {
  const text = src.length > MAX_TEXT ? src.slice(0, MAX_TEXT) : src
  let out = ""
  let i = 0
  const n = text.length
  while (i < n) {
    const c = text[i]!
    const d = text[i + 1]
    if (c === "/" && d === "/") {
      while (i < n && text[i] !== "\n") { out += " "; i++ }
    } else if (c === "/" && d === "*") {
      out += "  "
      i += 2
      while (i < n && !(text[i] === "*" && text[i + 1] === "/")) { out += text[i] === "\n" ? "\n" : " "; i++ }
      if (i < n) { out += "  "; i += 2 }
    } else if (c === '"' || c === "'" || c === "`") {
      out += c
      i++
      while (i < n) {
        const e = text[i]!
        if (e === "\\" && i + 1 < n) { out += e + text[i + 1]; i += 2; continue }
        if (e === "\n" && c !== "`") break
        out += e
        i++
        if (e === c) break
      }
    } else {
      out += c
      i++
    }
  }
  return out
}

function lineAt(text: string, index: number): number {
  let line = 1
  for (let i = text.indexOf("\n"); i !== -1 && i < index; i = text.indexOf("\n", i + 1)) line++
  return line
}

/** The earliest hit per state in one text. */
function scanText(text: string): Partial<Record<StateName, number>> {
  const clean = stripComments(text)
  const hits: Partial<Record<StateName, number>> = {}
  for (const state of STATES) {
    let best = -1
    for (const re of PATTERNS[state]) {
      const m = re.exec(clean)
      if (m && (best === -1 || m.index < best)) best = m.index
    }
    if (best !== -1) hits[state] = lineAt(clean, best)
  }
  return hits
}

const none = (): StateHints => ({ loading: { found: false }, empty: { found: false }, error: { found: false } })

const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "")
const CONVENTION = { loading: /^loading\.(?:tsx|ts|jsx|js)$/, error: /^error\.(?:tsx|ts|jsx|js)$/ } as const

/** loading.* / error.* files in the route's directory and every ancestor up to the app dir (nearest first). */
function conventionFiles(ctx: ScanContext, route: ScanRoute): Partial<Record<"loading" | "error", string>> {
  const app = ctx.appOf(route.file)
  const appDir = app?.next.appDirs.filter((d) => route.file.startsWith(`${d}/`)).sort((a, b) => b.length - a.length)[0]
  if (appDir === undefined) return {}
  const byDir = new Map<string, string[]>()
  for (const f of ctx.files) {
    if (f.kind !== "source") continue
    const d = dirOf(f.path)
    if (d !== appDir && !d.startsWith(`${appDir}/`)) continue
    const list = byDir.get(d)
    if (list) list.push(f.path)
    else byDir.set(d, [f.path])
  }
  const found: Partial<Record<"loading" | "error", string>> = {}
  for (let dir = dirOf(route.file); ; dir = dirOf(dir)) {
    for (const file of byDir.get(dir) ?? []) {
      const base = file.slice(file.lastIndexOf("/") + 1)
      if (!found.loading && CONVENTION.loading.test(base)) found.loading = file
      if (!found.error && CONVENTION.error.test(base)) found.error = file
    }
    if (dir === appDir || dir === "") break
  }
  return found
}

export function detectStates(ctx: ScanContext, graph: ImportGraph, routes: readonly ScanRoute[]): Record<string, StateHints> {
  const out: Record<string, StateHints> = {}
  const cache = new Map<string, Partial<Record<StateName, number>>>()
  const hitsOf = (file: string): Partial<Record<StateName, number>> => {
    const cached = cache.get(file)
    if (cached) return cached
    let hits: Partial<Record<StateName, number>> = {}
    try {
      const text = ctx.text(file)
      if (text !== undefined) hits = scanText(text)
    } catch (e) {
      ctx.warn(`State hints: could not read ${file}`)
    }
    cache.set(file, hits)
    return hits
  }

  let handled = 0
  for (const route of routes) {
    if (route.confidence === "low") continue
    if (handled >= DESIGN_SCAN_LIMITS.routes) {
      ctx.coverage.truncated = true
      ctx.warn(`State hints stopped after ${DESIGN_SCAN_LIMITS.routes} routes`)
      break
    }
    if (ctx.expired()) {
      ctx.coverage.truncated = true
      ctx.warn("The time budget ran out while looking for loading, empty and error states")
      break
    }
    handled++
    try {
      const hints = none()
      const app = ctx.appOf(route.file)
      if (route.kind === "next-app") {
        const conv = conventionFiles(ctx, route)
        if (conv.loading) hints.loading = { found: true, file: conv.loading, line: 1 }
        if (conv.error) hints.error = { found: true, file: conv.error, line: 1 }
      }
      const depth = reachable(graph, route.file, MAX_HOPS, MAX_FILES_PER_ROUTE)
      const files = [...depth].filter(([f, d]) => d === 0 || (ctx.appOf(f) === app && !/(^|\/)node_modules\//.test(f)))
        .sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1)).map(([f]) => f)
      if (!files.includes(route.file)) files.unshift(route.file)
      for (const file of files) {
        if (STATES.every((s) => hints[s].found)) break
        const hits = hitsOf(file)
        for (const s of STATES) {
          const line = hits[s]
          if (!hints[s].found && line !== undefined) hints[s] = { found: true, file, line } satisfies StateEvidence
        }
      }
      out[route.id] = hints
    } catch {
      ctx.warn(`State hints: skipped ${route.file}`)
    }
  }
  return out
}
