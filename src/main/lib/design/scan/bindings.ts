/**
 * Call bindings: which client calls a screen reaches through the import graph, and which files belong to a screen alone.
 * Calls come from the structure extractor's client parser (fetch, axios, ky, $fetch, Hono RPC) matched to the server structure by
 * path shape. A call that matches no unique endpoint is counted as unmatched, never guessed.
 */
import { dirname, posix } from "node:path"
import { DESIGN_SCAN_LIMITS, scanId, type ScanBinding, type ScanRoute } from "../../../../shared/design-scan"
import type { CodeItem } from "../../../../shared/structure"
import { extractClients, type PackageJson } from "../../structure/extract/clients"
import type { ExtractCtx } from "../../structure/extract/types"
import { toPosix } from "../../structure/extract/walk"
import type { CallFact, EndpointFact } from "./facts"
import { reachable, type ImportGraph } from "./graph"
import { routeScreenKey } from "./keys"
import type { ScanContext } from "./types"

const MAX_DEPTH = 6
const MAX_REACH = 400
const NEXT_SIBLINGS = /^(loading|error|template)\.(tsx|ts|jsx|js|mjs|cjs)$/

export interface BindResult {
  bindings: ScanBinding[]
  calls: Array<CallFact & { screen: string }>
  totals: { total: number; matched: number; unmatched: number }
  /** Route id -> the files that belong to that screen alone. */
  files: Map<string, string[]>
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

function packageJsonsOf(ctx: ScanContext): PackageJson[] {
  const out: PackageJson[] = []
  for (const f of ctx.files) {
    if (f.kind !== "package") continue
    const text = ctx.text(f.path)
    if (text === undefined) continue
    try {
      const json = JSON.parse(text) as unknown
      if (json && typeof json === "object" && !Array.isArray(json)) out.push({ dir: toPosix(dirname(f.abs)), json: json as Record<string, unknown> })
    } catch { /* invalid package.json: ignored */ }
  }
  return out
}

function endpointItem(e: EndpointFact): CodeItem {
  return {
    kind: "endpoint", key: e.key, name: `${e.method} ${e.path}`, method: e.method, path: e.path,
    evidence: [{ file: "", line: 1 }], confidence: "exact", origin: "extractor",
  } as CodeItem
}

/** Every client call the parser finds, as call facts keyed by file (root-relative). */
function findCalls(ctx: ScanContext, endpoints: EndpointFact[]): Map<string, CallFact[]> {
  const byFile = new Map<string, CallFact[]>()
  if (!ctx.ts || !ctx.ast || !ctx.project) return byFile
  const ectx: ExtractCtx = {
    ts: ctx.ts, root: ctx.root, warn: ctx.warn, ast: ctx.ast, project: ctx.project,
    handlers: new Map(), tables: [], expired: ctx.expired, packageJsons: packageJsonsOf(ctx),
  }
  try {
    const found = extractClients(ectx, endpoints.map(endpointItem), ectx.packageJsons, [])
    for (const c of found.clientCalls) {
      const ev = c.evidence[0]
      if (!ev) continue
      const list = byFile.get(ev.file) ?? []
      list.push({ file: ev.file, line: ev.line, method: c.method, callKey: `endpoint:${c.method} ${c.pathShape}`, endpoint: c.endpoint })
      byFile.set(ev.file, list)
    }
  } catch (e) {
    ctx.warn(`Client calls could not be read: ${e instanceof Error ? e.message : String(e)}`)
  }
  return byFile
}

/**
 * Keeps a fair share of bindings per screen when over the cap, so late screens do not lose all of theirs
 * (an empty screen later reads as `binding-without-call`). Input is sorted by screen, file, line.
 */
function capFairly<T extends { screen: string; own: boolean; call: CallFact }>(pairs: T[], cap: number): T[] {
  const groups = new Map<string, T[]>()
  for (const p of pairs) { const g = groups.get(p.screen); if (g) g.push(p); else groups.set(p.screen, [p]) }
  const lists = [...groups.values()].map((g) =>
    // own-file calls first, then shared-file calls; stable inside each by file and line
    [...g].sort((a, b) => Number(b.own) - Number(a.own) || byText(a.call.file, b.call.file) || a.call.line - b.call.line))
  const perScreen = Math.max(5, Math.floor(cap / lists.length))
  let limits = lists.map((l) => Math.min(l.length, perScreen))
  let total = limits.reduce((n, x) => n + x, 0)
  if (total > cap) {
    // trim the biggest screens first: the largest level whose sum fits, then hand out the remainder in screen order
    let level = perScreen
    while (level > 0 && lists.reduce((n, l) => n + Math.min(l.length, level), 0) > cap) level--
    limits = lists.map((l) => Math.min(l.length, level))
    total = limits.reduce((n, x) => n + x, 0)
    for (let i = 0; i < lists.length && total < cap; i++) {
      if (limits[i] < Math.min(lists[i].length, perScreen)) { limits[i]++; total++ }
    }
  }
  const kept = new Set<T>()
  lists.forEach((l, i) => { for (const p of l.slice(0, limits[i])) kept.add(p) })
  return pairs.filter((p) => kept.has(p))
}

export function bindCalls(
  ctx: ScanContext, graph: ImportGraph, routes: ScanRoute[], endpoints: EndpointFact[],
  options?: { maxBindings?: number },
): BindResult {
  const maxBindings = options?.maxBindings ?? DESIGN_SCAN_LIMITS.bindings
  const callsByFile = findCalls(ctx, endpoints)
  const eligible = routes.filter((r) => r.confidence !== "low")
  const fileKind = new Map(ctx.files.map((f) => [f.path, f.kind] as const))

  // Ownership counts the routes that are real screens. A low-confidence route points at the router file, which imports every page:
  // counting its reach would make every file "shared" and leave no screen with files of its own.
  const reach = new Map<string, Map<string, number>>()
  const owners = new Map<string, number>()
  let reachCut = false
  for (const r of eligible) {
    if (ctx.expired()) { reachCut = true; ctx.coverage.truncated = true; ctx.warn("The time budget ran out while following imports from screens"); break }
    const depth = reachable(graph, r.file, MAX_DEPTH, MAX_REACH)
    if (depth.size >= MAX_REACH) { ctx.coverage.truncated = true; ctx.warn(`A screen reaches more than ${MAX_REACH} files: only the nearest were followed`) }
    reach.set(r.id, depth)
    for (const f of depth.keys()) owners.set(f, (owners.get(f) ?? 0) + 1)
  }

  const pairs: Array<{ screen: string; call: CallFact; own: boolean; binding: ScanBinding }> = []
  const sites = new Map<string, CallFact>()
  for (const r of eligible) {
    const depth = reach.get(r.id)
    if (!depth) continue
    const screen = r.screenKey ?? routeScreenKey(r.app, r.route)
    const seen = new Set<string>()
    for (const file of depth.keys()) {
      for (const call of callsByFile.get(file) ?? []) {
        const endpoint = call.endpoint ?? call.callKey
        const id = scanId("binding", screen, endpoint, call.file, call.line)
        if (seen.has(id)) continue
        seen.add(id)
        sites.set(`${call.file}:${call.line}`, call)
        pairs.push({
          screen, call, own: file === r.file || (owners.get(file) ?? 0) === 1,
          binding: { id, screen, endpoint, file: call.file, line: call.line, matched: call.endpoint ? 1 : 0, unmatched: call.endpoint ? 0 : 1 },
        })
      }
    }
  }
  pairs.sort((a, b) => byText(a.screen, b.screen) || byText(a.call.file, b.call.file) || a.call.line - b.call.line || byText(a.binding.endpoint, b.binding.endpoint))
  let kept = pairs
  if (pairs.length > maxBindings) {
    kept = capFairly(pairs, maxBindings)
    ctx.coverage.truncated = true
    ctx.warn(`More than ${maxBindings} call bindings: ${pairs.length - kept.length} were left out, a fair share per screen was kept`)
  }

  // totals count distinct call sites reached by any screen, before the cap; bindings and calls are what survived it
  let matched = 0
  for (const c of sites.values()) if (c.endpoint) matched++

  // files that belong to one screen alone: its own file, the Next siblings, then what no other screen reaches
  const files = new Map<string, string[]>()
  for (const r of eligible) {
    // a cut reach loop gives partial ownership, which must not claim files: route file only
    if (reachCut) { files.set(r.id, [r.file]); continue }
    const depth = reach.get(r.id)
    if (!depth) continue
    const list: string[] = [r.file]
    const add = (f: string) => { if (!list.includes(f)) list.push(f) }
    if (r.kind === "next-app") {
      const dir = posix.dirname(r.file)
      const siblings = ctx.files.filter((f) => f.kind === "source" && posix.dirname(f.path) === dir && NEXT_SIBLINGS.test(posix.basename(f.path)))
      for (const s of siblings) add(s.path)
    }
    const own = [...depth].filter(([f]) => {
      const kind = fileKind.get(f)
      return (kind === "source" || kind === "style") && (owners.get(f) ?? 0) === 1
    }).sort((a, b) => a[1] - b[1] || byText(a[0], b[0]))
    for (const [f] of own) add(f)
    if (list.length > DESIGN_SCAN_LIMITS.routeFiles) { ctx.coverage.truncated = true; ctx.warn(`A screen owns more than ${DESIGN_SCAN_LIMITS.routeFiles} files: only the nearest are listed`) }
    files.set(r.id, list.slice(0, DESIGN_SCAN_LIMITS.routeFiles))
  }

  return {
    bindings: kept.map((p) => p.binding),
    calls: kept.map((p) => ({ ...p.call, screen: p.screen })),
    totals: { total: sites.size, matched, unmatched: sites.size - matched },
    files,
  }
}
