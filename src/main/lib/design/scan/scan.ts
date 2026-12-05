/**
 * The scan driver: runs every extractor over one working copy, matches routes to the design's screens, binds calls, computes the drift
 * and returns the persisted contract (src/shared/design-scan.ts) plus the in-memory facts. Read-only; never runs project code.
 */
import { createHash } from "node:crypto"
import {
  DESIGN_SCAN_LIMITS, DESIGN_SCAN_VERSION, designScanSchema, SCAN_STACKS, scanCoverageSchema, scanRawValueSchema, scanRouteSchema, scanTokenSchema,
  scanComponentSchema, scanBindingSchema, type DesignScan, type ScanRoute, type ScanStack,
} from "../../../../shared/design-scan"
import type { DesignModel } from "../../../../shared/design"
import { createScanContext } from "./context"
import { computeDrift } from "./drift"
import { extractComponents } from "./components"
import type { EndpointFact, ScanFacts } from "./facts"
import { bindCalls } from "./bindings"
import { fingerprintOf, listScanFiles } from "./files"
import { buildImportGraph } from "./graph"
import { matchRoutesToScreens } from "./match"
import { scanRawValues } from "./raw"
import { extractNextRoutes } from "./routes-next"
import { extractReactRouterRoutes } from "./routes-rr"
import { detectStates } from "./states"
import { extractTokens } from "./tokens"
import { SCAN_DEFAULT_BUDGET, type ScanBudget, type TS } from "./types"

export interface DesignScanInput {
  root: string
  branch: string | null
  model: DesignModel
  endpoints: readonly EndpointFact[]
  /** False when the server structure has no code snapshot (request-gone is then never reported). */
  endpointsKnown: boolean
  /** Hash of the design files the drift was computed against (see `designHashOf`). */
  designHash: string
  now?: () => number
  budget?: Partial<ScanBudget>
  excludeDirs?: readonly string[]
  /** Injected TypeScript (tests). */
  ts?: TS
}

export interface DesignScanRun {
  scan: DesignScan
  facts: ScanFacts
}

const sha = (text: string) => createHash("sha1").update(text).digest("hex")

/** Bump when an extractor changes what it finds: stored scans made by an older engine are then not reused. */
export const SCAN_ENGINE_VERSION = 2

/** Same value = nothing the scan reads has changed: the files, the design and the server's requests. */
export function compositeFingerprint(filesFingerprint: string, designHash: string, endpoints: readonly EndpointFact[], endpointsKnown: boolean): string {
  const eps = endpoints.map((e) => `${e.key}|${e.inCode ? 1 : 0}|${e.approved ? 1 : 0}`).sort().join("\n")
  return sha(`${SCAN_ENGINE_VERSION}\u001f${filesFingerprint}\u001f${designHash}\u001f${eps}\u001f${endpointsKnown ? 1 : 0}`).slice(0, 24)
}

/** The fingerprint a scan made right now would carry, without reading files (a listing and a stat per file). */
export async function currentFingerprint(input: Pick<DesignScanInput, "root" | "designHash" | "endpoints" | "endpointsKnown" | "budget" | "excludeDirs" | "now">): Promise<string> {
  const now = input.now ?? Date.now
  const started = now()
  const budget = { ...SCAN_DEFAULT_BUDGET, ...input.budget }
  const listing = await listScanFiles(input.root, budget, () => now() - started >= budget.budgetMs, input.excludeDirs)
  return compositeFingerprint(fingerprintOf(listing.files), input.designHash, input.endpoints, input.endpointsKnown)
}

export const designHashOf = (files: readonly { path: string; content: string }[]): string =>
  sha([...files].sort((a, b) => (a.path < b.path ? -1 : 1)).map((f) => `${f.path}\n${f.content}`).join("\u001e")).slice(0, 24)

const clip = <T>(list: readonly T[], max: number): T[] => list.slice(0, max)

/** Keep only the items a schema accepts: one malformed path must not lose the whole scan. */
function accepted<T>(items: readonly unknown[], parse: (v: unknown) => { success: boolean; data?: T }): { ok: T[]; dropped: number } {
  const ok: T[] = []
  let dropped = 0
  for (const it of items) {
    const r = parse(it)
    if (r.success) ok.push(r.data as T)
    else dropped++
  }
  return { ok, dropped }
}

export async function runDesignScan(input: DesignScanInput): Promise<DesignScanRun> {
  const now = input.now ?? Date.now
  const started = now()
  const L = DESIGN_SCAN_LIMITS
  const model = input.model
  const ctx = await createScanContext(input.root, {
    budget: input.budget, manifestApps: model.manifest?.apps, now: input.now, ts: input.ts, excludeDirs: input.excludeDirs,
  })
  const graph = buildImportGraph(ctx)
  const guard = <T>(label: string, fallback: T, fn: () => T): T => {
    try { return fn() } catch (error) { ctx.warn(`${label} failed: ${error instanceof Error ? error.message : String(error)}`); ctx.coverage.truncated = true; return fallback }
  }

  const next = guard("Next routes", { routes: [] as ScanRoute[], ignored: { parallel: 0, intercepting: 0, layouts: 0, handlers: 0 } }, () => extractNextRoutes(ctx))
  const rr = guard("react-router routes", { routes: [] as ScanRoute[], ignored: undefined as { handlers: number; redirects: number } | undefined }, () => extractReactRouterRoutes(ctx))
  const ignored = { ...next.ignored, handlers: next.ignored.handlers + (rr.ignored?.handlers ?? 0) }
  let routes = [...next.routes, ...rr.routes].sort((a, b) => (a.app < b.app ? -1 : a.app > b.app ? 1 : a.route < b.route ? -1 : a.route > b.route ? 1 : a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
  if (routes.length > L.routes) { routes = routes.slice(0, L.routes); ctx.coverage.truncated = true; ctx.warn(`More than ${L.routes} routes: only the first ${L.routes} are kept`) }

  const matched = matchRoutesToScreens(routes, model.screens)
  routes = routes.map((r) => (matched.has(r.id) ? { ...r, screenKey: matched.get(r.id)! } : r))

  const tokens = guard("tokens", [], () => extractTokens(ctx).tokens)
  const components = guard("components", [], () => extractComponents(ctx, graph).components)
  const raw = guard("raw values", [], () => scanRawValues(ctx).raw)
  const endpoints = [...input.endpoints]
  const bound = guard("bindings", { bindings: [], calls: [], totals: { total: 0, matched: 0, unmatched: 0 }, files: new Map<string, string[]>() }, () => bindCalls(ctx, graph, routes, endpoints))
  routes = routes.map((r) => {
    const files = bound.files.get(r.id)
    return files?.length ? { ...r, files: clip(files, L.routeFiles) } : r
  })
  const states = guard("states", {} as ScanFacts["states"], () => detectStates(ctx, graph, routes))

  const stacks = SCAN_STACKS.filter((s) => ctx.apps.some((a) => a.stacks.includes(s))).slice(0, L.stacks) as ScanStack[]
  const drift = computeDrift({
    model, routes, tokens, raw, bindings: bound.bindings, states, endpoints, endpointsKnown: input.endpointsKnown, scannedApps: ctx.apps.map((a) => a.id),
  })
  if (drift.truncated) { ctx.coverage.truncated = true; ctx.warn(`More than ${L.drift} drift items: the least severe were cut`) }

  const rawValues = [...raw].sort((a, b) => b.colors + b.sizes + b.spacing - (a.colors + a.sizes + a.spacing) || (a.file < b.file ? -1 : 1))
  const facts: ScanFacts = {
    stacks, routes, tokens, components, raw, bindings: bound.bindings, calls: bound.calls, states,
    coverage: scanCoverageSchema.parse({
      filesScanned: ctx.coverage.filesScanned, filesSkipped: ctx.coverage.filesSkipped, truncated: ctx.coverage.truncated, reasons: clip(ctx.coverage.reasons, L.reasons),
      ignored, calls: bound.totals, fingerprint: compositeFingerprint(ctx.fingerprint, input.designHash, endpoints, input.endpointsKnown), durationMs: Math.max(0, now() - started),
    }),
  }

  let dropped = 0
  const take = <T,>(list: readonly unknown[], schema: { safeParse: (v: unknown) => { success: boolean; data?: unknown } }, max: number): T[] => {
    const r = accepted<T>(list, (v) => schema.safeParse(v) as { success: boolean; data?: T })
    dropped += r.dropped
    return clip(r.ok, max)
  }
  const scan: DesignScan = {
    version: DESIGN_SCAN_VERSION, scannedAt: now(), branch: input.branch ? input.branch.slice(0, L.name) : null, stacks,
    routes: take(routes, scanRouteSchema, L.routes),
    tokens: take(tokens, scanTokenSchema, L.tokens),
    components: take(components, scanComponentSchema, L.components),
    rawValues: take(rawValues.map((r) => ({ file: r.file, colors: r.colors, sizes: r.sizes, spacing: r.spacing })), scanRawValueSchema, L.rawValues),
    bindings: take(bound.bindings, scanBindingSchema, L.bindings),
    drift: drift.drift,
    coverage: facts.coverage,
  }
  if (rawValues.length > L.rawValues) { scan.coverage = { ...facts.coverage, truncated: true, reasons: clip([...facts.coverage.reasons, `${rawValues.length - L.rawValues} files with literal values were left out of the list (the most affected are kept)`], L.reasons) } }
  if (dropped > 0) { scan.coverage = { ...(scan.coverage ?? facts.coverage), reasons: clip([...(scan.coverage ?? facts.coverage).reasons, `${dropped} item${dropped === 1 ? "" : "s"} did not fit the scan format and were left out`], L.reasons) } }
  const parsed = designScanSchema.safeParse(scan)
  if (!parsed.success) throw new Error(`The scan does not fit its format: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`)
  return { scan: parsed.data, facts }
}
