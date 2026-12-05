/**
 * The project-level extraction: detects the project's own services (units) and, when there are two or more, runs the
 * extractor once per unit root, scopes the keys by unit and links the units to each other. One unit or none: exactly
 * the single extraction of before (plain keys, no `unit` on items).
 */
import {
  baseKey, endpointKey, endpointSuffixMatch, idOfKey, linkKey, LOGIC_LIMITS, pathShape, scopeKey, slug, STRUCTURE_LIMITS, unitNodeKey,
  type AppNode, type ClientCall, type CodeItem, type Flow, type FlowStep, type LinkRelation, type LogicSnapshot, type MapEdge, type MapNode, type Unit,
} from "../../../../shared/structure"
import { tm } from "../../i18n"
import { detectUnits, toUnit, type DetectedUnit, type Detection } from "../units"
import { extractStructure } from "./index"
import type { ExtractOptions, ExtractResult } from "./types"

type Translate = (key: string, params?: Record<string, string | number>) => string

export interface ProjectExtractOptions extends ExtractOptions {
  t?: Translate
  /** A precomputed detection (tests); by default the root is detected unless a custom `fs` is injected. */
  detection?: Detection | null
}

const NO_STACKS = "—"

/** Rewrites every endpoint/table key found anywhere in a value (flow keys, step tables, edges...). */
function scopeDeep<T>(value: T, unit: string): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return /^(endpoint|table):/.test(v) ? scopeKey(v, unit) : v
    if (Array.isArray(v)) return v.map(walk)
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, walk(x)]))
    return v
  }
  return walk(value) as T
}

function scopeItem(item: CodeItem, unit: string): CodeItem {
  const out = scopeDeep(item, unit)
  if (item.kind === "link" && out.details?.from && out.details.to && out.details.relation) {
    out.key = linkKey(out.details.from, out.details.relation, out.details.to)
  }
  // queues and outside services are project-wide
  return item.kind === "queue" || item.kind === "service" ? out : { ...out, unit }
}

// ---- cross-unit targets ----
const LOCAL = /^(localhost|127\.0\.0\.1|\[?::1\]?|0\.0\.0\.0|host\.docker\.internal)$/i
const hostPort = (url: string): { host: string; port: number | null } | null => {
  const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?(\[[^\]]+\]|[^/:?#]+)(?::(\d+))?/i.exec(url.trim())
  return m ? { host: m[1]!.toLowerCase(), port: m[2] ? Number(m[2]) : null } : null
}
const envSlug = (name: string) => slug(name.replace(/_/g, "-"))
const ENV_NAME = /^(.+?)_(?:BASE_)?(?:SERVICE_|INTERNAL_|API_)?(URL|HOST|API|ENDPOINT|URI)$/i

interface Target { unit: DetectedUnit; exact: boolean }

export function makeResolver(units: DetectedUnit[]) {
  const byKey = new Map(units.map((u) => [u.key, u]))
  const hostUnit = (host: string, port: number | null): Target | null => {
    if (LOCAL.test(host)) {
      const hit = port === null ? [] : units.filter((u) => u.ports?.includes(port))
      return hit.length === 1 ? { unit: hit[0]!, exact: false } : null
    }
    const h = host.split(".")[0]!
    const named = units.find((u) => u.composeService === h || u.key === slug(h))
    return named ? { unit: named, exact: true } : null
  }
  /** The unit an outgoing call from `from` reaches: by host, by localhost port, by the compose env value, by the env var name. */
  return function resolve(from: DetectedUnit, urlTemplate: string | undefined, name?: string, host?: string): Target | null {
    const tpl = (urlTemplate ?? "").trim()
    const direct = hostPort(tpl)
    if (direct) { const t = hostUnit(direct.host, direct.port); if (t) return t }
    const env = /^\{\$([A-Za-z_]\w*)\}/.exec(tpl)?.[1] ?? (name && /^[A-Z][A-Z0-9_]*$/.test(name) ? name : null)
    if (env) {
      const value = from.env[env]
      const vp = value ? hostPort(value) : null
      if (vp) { const t = hostUnit(vp.host, vp.port); if (t) return t }
      const m = ENV_NAME.exec(env)
      if (m) {
        const base = envSlug(m[1]!)
        const hit = byKey.get(base) ?? units.find((u) => u.key === `${base}-service` || u.key === `${base}-api` || u.key === base.replace(/-(service|api)$/, ""))
        if (hit) return { unit: hit, exact: false }
      }
    }
    if (host) { const hp = hostUnit(host, null); if (hp) return hp }
    return null
  }
}

const pathOfTemplate = (tpl: string | undefined): string | null => {
  if (!tpl) return null
  let rest = tpl.trim().replace(/^\{\$[A-Za-z_]\w*\}/, "").replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, "")
  rest = rest.split(/[?#]/)[0] ?? ""
  if (rest === "") return null
  if (!rest.startsWith("/")) rest = `/${rest}`
  return rest
}

function eachExternal(steps: readonly FlowStep[], fn: (s: Extract<FlowStep, { kind: "external" }>) => void): void {
  for (const s of steps) {
    if (s.kind === "external") fn(s)
    else if (s.kind === "call" || s.kind === "tx") eachExternal(s.steps, fn)
    else if (s.kind === "branch") { eachExternal(s.then, fn); if (s.else) eachExternal(s.else, fn) }
  }
}

interface UnitRun { unit: DetectedUnit; items: CodeItem[]; logic: LogicSnapshot }

const edgeId = (e: Pick<MapEdge, "from" | "to" | "relation">) => idOfKey(`${e.from}>${e.relation}>${e.to}`)

/** Links the units of one project to each other (HTTP, queues, shared databases) and drops the outside nodes that are really our own units. */
function linkUnits(runs: UnitRun[], detection: Detection): void {
  const units = runs.map((r) => r.unit)
  const resolve = makeResolver(units)
  const endpointsOf = (u: DetectedUnit) => runs.find((r) => r.unit === u)!.items.filter((i) => i.kind === "endpoint" && i.method && i.path)
  const matchEndpoint = (target: DetectedUnit, method: string, path: string | null): string | null => {
    if (!path) return null
    const eps = endpointsOf(target).filter((e) => e.method === method)
    const shape = pathShape(path)
    const exact = eps.filter((e) => pathShape(e.path!) === shape)
    if (exact.length === 1) return exact[0]!.key
    if (exact.length > 1) return null
    const probe = endpointKey(method, path)
    const loose = eps.filter((e) => endpointSuffixMatch(baseKey(probe), baseKey(e.key)) || endpointSuffixMatch(baseKey(e.key), baseKey(probe)))
    return loose.length === 1 ? loose[0]!.key : null
  }
  const labelOfKey = (run: UnitRun, key: string) => run.items.find((i) => i.key === key)?.name ?? key.replace(/^[a-z]+:/, "")

  for (const run of runs) {
    const u = run.unit
    const add: CodeItem[] = []
    const addLink = (from: string, to: string, relation: LinkRelation, label: string, ev: { file: string; line: number }, exact: boolean) => {
      const key = linkKey(from, relation, to)
      if (add.some((a) => a.key === key)) return
      add.push({
        key, kind: "link", name: label.slice(0, STRUCTURE_LIMITS.name), evidence: [ev], confidence: exact ? "exact" : "likely", origin: "extractor",
        details: { from, to, relation, ...(exact ? {} : { confidence: 0.6 }) }, unit: u.key,
      })
    }
    // HTTP, read from the flows: every outgoing call step with the url it was made to
    const resolvedServices = new Map<string, DetectedUnit>()
    const unresolvedServices = new Set<string>()
    const perOwner = new Map<string, Map<string, string[]>>() // endpoint key -> service key -> target keys
    for (const flow of run.logic.flows) {
      if (flow.entry.kind !== "endpoint") continue
      const owner = flow.entry.endpoint
      eachExternal(flow.steps, (s) => {
        const t = resolve(u, s.urlTemplate, undefined, undefined)
        if (!t || t.unit === u) { if (!t) unresolvedServices.add(s.service); return }
        resolvedServices.set(s.service, t.unit)
        const method = (s.httpMethod ?? "GET").toUpperCase()
        const ep = matchEndpoint(t.unit, method, pathOfTemplate(s.urlTemplate))
        const to = ep ?? unitNodeKey(t.unit.key)
        const targets = perOwner.get(owner) ?? new Map<string, string[]>()
        const list = targets.get(s.service) ?? []
        if (!list.includes(to)) list.push(to)
        targets.set(s.service, list)
        perOwner.set(owner, targets)
        const exact = t.exact && ep !== null
        addLink(owner, to, "calls", `${labelOfKey(run, owner)} calls ${ep ? labelOfKey(runs.find((r) => r.unit === t.unit)!, ep) : t.unit.name}`, s.evidence[0]!, exact)
      })
    }
    // a link to an outside service that is, by its name, one of our units (the flows did not tell)
    for (const item of run.items) {
      if (item.kind !== "service" || resolvedServices.has(item.key) || unresolvedServices.has(item.key)) continue
      const t = resolve(u, undefined, item.name, item.details?.host)
      if (t && t.unit !== u) resolvedServices.set(item.key, t.unit)
    }
    const internal = new Set(resolvedServices.keys())
    if (internal.size > 0) {
      for (const link of run.items) {
        if (link.kind !== "link" || !link.details?.to || !internal.has(link.details.to) || link.details.relation !== "calls") continue
        const from = link.details.from!
        if (!perOwner.get(from)?.has(link.details.to)) addLink(from, unitNodeKey(resolvedServices.get(link.details.to)!.key), "calls", `${labelOfKey(run, from)} calls ${resolvedServices.get(link.details.to)!.name}`, link.evidence[0]!, false)
      }
      run.items = run.items.filter((i) => !(i.kind === "service" && internal.has(i.key)) && !(i.kind === "link" && i.details?.to !== undefined && internal.has(i.details.to)))
      // the flows and the map point at the unit (or the matched endpoint) instead of an outside node
      const rewriteSteps = (steps: FlowStep[]): void => {
        for (const s of steps) {
          if (s.kind === "external" && resolvedServices.has(s.service)) (s as { service: string }).service = unitNodeKey(resolvedServices.get(s.service)!.key)
          else if (s.kind === "call" || s.kind === "tx") rewriteSteps(s.steps)
          else if (s.kind === "branch") { rewriteSteps(s.then); if (s.else) rewriteSteps(s.else) }
        }
      }
      for (const f of run.logic.flows) rewriteSteps(f.steps)
      const edges = new Map<string, MapEdge>()
      const put = (e: MapEdge) => {
        const k = `${e.from}>${e.relation}>${e.to}`
        const hit = edges.get(k)
        if (hit) hit.count += e.count
        else edges.set(k, { ...e, id: edgeId(e) })
      }
      for (const e of run.logic.edges) {
        if (!internal.has(e.to)) { put(e); continue }
        const targets = perOwner.get(e.from)?.get(e.to) ?? [unitNodeKey(resolvedServices.get(e.to)!.key)]
        for (const to of targets) put({ ...e, to })
      }
      run.logic = { ...run.logic, edges: [...edges.values()] }
    }
    // queues: a consumer flow of this unit
    for (const flow of run.logic.flows) {
      if (flow.entry.kind !== "consumer") continue
      const q = flow.entry.queue
      const ev = run.items.find((i) => i.key === q)?.evidence[0] ?? { file: u.manifestFile ?? "package.json", line: 1 }
      addLink(unitNodeKey(u.key), q, "consumes", `${u.name} consumes ${run.items.find((i) => i.key === q)?.name ?? q}`, ev, true)
    }
    run.items.push(...add)
  }

  // shared databases: the same compose DB service or the same DATABASE_URL-style var
  const evidenceOf = (u: DetectedUnit) => ({ file: detection.composeFile ?? u.manifestFile ?? "package.json", line: 1 })
  for (let i = 0; i < runs.length; i++) {
    for (let j = i + 1; j < runs.length; j++) {
      const a = runs[i]!.unit, b = runs[j]!.unit
      const service = a.dbServices.find((s) => b.dbServices.includes(s))
      const dbVar = a.dbVars.find((v) => b.dbVars.includes(v))
      if (!service && !dbVar) continue
      const [x, y] = a.key < b.key ? [runs[i]!, runs[j]!] : [runs[j]!, runs[i]!]
      const key = linkKey(unitNodeKey(x.unit.key), "references", unitNodeKey(y.unit.key))
      x.items.push({
        key, kind: "link", name: `${x.unit.name} shares ${service ?? dbVar} with ${y.unit.name}`.slice(0, STRUCTURE_LIMITS.name),
        evidence: [evidenceOf(x.unit)], confidence: "likely", origin: "extractor",
        details: { from: unitNodeKey(x.unit.key), to: unitNodeKey(y.unit.key), relation: "references", confidence: 0.5 }, unit: x.unit.key,
      })
    }
  }
}

/**
 * How the file budget is shared by the units: by size, not evenly. Every unit gets what it needs (its source files plus a margin)
 * when the total allows; past the total the budget is split in proportion to size, with a floor so a small service is still read.
 * Sizes are unknown (all zero): an even split, as before.
 */
export function shareBudget(sizes: readonly number[], total: number): { files: number[]; weights: number[] } {
  const n = Math.max(1, sizes.length)
  const sum = sizes.reduce((a, b) => a + b, 0)
  if (sum === 0) return { files: sizes.map(() => Math.max(500, Math.floor(total / n))), weights: sizes.map(() => 1 / n) }
  const FLOOR = 150
  const need = sizes.map((s) => Math.max(FLOOR, Math.ceil(s * 1.2) + 30))
  const files = need.reduce((a, b) => a + b, 0) <= total ? need : sizes.map((s) => Math.max(FLOOR, Math.floor((total * s) / sum)))
  const weightSum = files.reduce((a, b) => a + b, 0)
  return { files, weights: files.map((f) => f / weightSum) }
}

/**
 * How many items each unit keeps when the total is capped: a unit that needs less than its share leaves the rest to the others
 * (a small service next to a big one must not cut the big one while the total still fits), the big ones split what is left by weight.
 */
export function shareItems(counts: readonly number[], weights: readonly number[], total: number, floor = 200): number[] {
  const caps = counts.map(() => 0)
  let left = total
  let open = counts.map((_, i) => i)
  for (;;) {
    const sum = open.reduce((a, i) => a + weights[i]!, 0) || 1
    const fits = open.filter((i) => counts[i]! <= Math.max(floor, Math.floor((left * weights[i]!) / sum)))
    if (fits.length === 0) {
      for (const i of open) caps[i] = Math.max(floor, Math.floor((left * weights[i]!) / sum))
      return caps
    }
    for (const i of fits) { caps[i] = counts[i]!; left -= counts[i]! }
    open = open.filter((i) => !fits.includes(i))
    if (open.length === 0) return caps
  }
}

// ---- the multi-unit run ----
async function extractUnits(opts: ProjectExtractOptions, detection: Detection, t: Translate): Promise<ExtractResult> {
  const now = opts.now ?? Date.now
  const started = now()
  const { units } = detection
  const copies = [...(detection.worktrees ?? []), ...(detection.copies ?? []).map((c) => c.dir)]
  const n = units.length
  const budget = shareBudget(units.map((u) => u.size ?? 0), opts.maxFiles ?? 3000)
  const perFilesOf = (i: number) => budget.files[i]!
  const perMsOf = (i: number) => Math.max(3000, Math.floor((opts.budgetMs ?? 20_000) * budget.weights[i]!))
  const warnings: string[] = []
  const warn = (m: string) => { if (warnings.length < 50 && !warnings.includes(m)) warnings.push(m.slice(0, 300)) }
  let truncated = false
  let scanned = 0
  const runs: UnitRun[] = []
  const stackSet = new Set<string>()

  for (const [index, u] of units.entries()) {
    const perFiles = perFilesOf(index), perMs = perMsOf(index)
    let items: CodeItem[] = []
    let logic: LogicSnapshot = { v: 1, source: "extract", extractedAt: now(), flows: [], apps: [], clientCalls: [], modules: [], edges: [], truncated: false, warnings: [] }
    // the extractor reads TypeScript and Python units; the others are described by the plan or agent reports
    if (u.runtime === "node" || u.runtime === "python") {
      const others = [...units.filter((o) => o !== u && o.dir !== "").map((o) => o.dir), ...copies]
      const r = await extractStructure({
        ...opts, scopeDirs: u.dir ? [u.dir, ...(u.libs ?? detection.libraries)] : undefined, excludeDirs: others, primaryDir: u.dir || undefined,
        maxFiles: perFiles, budgetMs: perMs,
      })
      scanned += r.filesScanned
      truncated ||= r.truncated
      for (const w of r.warnings) warn(`${u.key}: ${w}`)
      for (const s of r.stacks) stackSet.add(s)
      items = r.items.map((i) => scopeItem(i, u.key))
      // a catch-all route the extractor could not open stays an endpoint: the service row says why
      const wildcard = (i: CodeItem) => i.kind === "endpoint" && /\{\.\.\.|\*$/.test(i.path ?? "")
      if (items.some(wildcard)) {
        u.dynamicRoutes = true
        items = items.map((i) => (wildcard(i) && !i.summary ? { ...i, summary: t("structure.units.dynamicRoutes") } : i))
      }
      // flows, steps and the map: keys scoped, the client apps come from the separate client pass
      logic = { ...scopeDeep(r.logic, u.key), apps: [], clientCalls: [] }
      logic = { ...logic, edges: logic.edges.filter((e) => !e.relation.startsWith("requests")).map((e) => ({ ...e, id: edgeId(e) })) }
      if (items.length > 0) u.recognised = true
    }
    runs.push({ unit: u, items, logic })
  }

  // the cap on items is shared after every unit was read: what a small service does not need goes to the big ones
  const caps = shareItems(runs.map((r) => r.items.length), budget.weights, STRUCTURE_LIMITS.items)
  runs.forEach((run, i) => {
    if (run.items.length <= caps[i]!) return
    truncated = true
    warn(`${run.unit.key}: Truncated: more than ${caps[i]} items`)
    run.items = run.items.slice(0, caps[i]!)
  })

  linkUnits(runs, detection)

  // the client apps: one pass over everything that is not a backend, matched to the endpoints of all units
  const apps: AppNode[] = []
  const clientCalls: ClientCall[] = []
  const requests: MapEdge[] = []
  try {
    const c = await extractStructure({
      ...opts, excludeDirs: [...units.filter((u) => u.dir !== "").map((u) => u.dir), ...copies], clientsOnly: true, maxFiles: Math.max(500, Math.floor((opts.maxFiles ?? 3000) / 2)), budgetMs: Math.max(4000, Math.floor((opts.budgetMs ?? 20_000) / 2)),
    })
    scanned += c.filesScanned
    truncated ||= c.truncated
    const eps = runs.flatMap((r) => r.items).filter((i) => i.kind === "endpoint" && i.method && i.path)
    const match = (method: string, shape: string): string | null => {
      const list = eps.filter((e) => e.method === method)
      const exact = list.filter((e) => pathShape(e.path!) === shape)
      if (exact.length === 1) return exact[0]!.key
      if (exact.length > 1) return null
      const probe = `endpoint:${method} ${shape}`
      const loose = list.filter((e) => endpointSuffixMatch(probe, baseKey(e.key)) || endpointSuffixMatch(baseKey(e.key), probe))
      return loose.length === 1 ? loose[0]!.key : null
    }
    apps.push(...c.logic.apps.slice(0, LOGIC_LIMITS.apps))
    for (const call of c.logic.clientCalls) {
      const endpoint = call.endpoint ?? match(call.method, call.pathShape)
      clientCalls.push({ ...call, endpoint })
      if (endpoint) {
        const e: MapEdge = { id: "", from: call.app, to: endpoint, relation: "requests", count: 1, evidence: call.evidence.slice(0, 1), confidence: "exact" }
        const hit = requests.find((r) => r.from === e.from && r.to === e.to)
        if (hit) hit.count++
        else requests.push({ ...e, id: edgeId(e) })
      }
    }
  } catch (error) {
    warn(`client apps not read: ${error instanceof Error ? error.message : String(error)}`)
  }

  // items: the first of a key wins (queues and outside services are shared by the units)
  const items = new Map<string, CodeItem>()
  for (const run of runs) for (const item of run.items) if (!items.has(item.key)) items.set(item.key, item)
  let all = [...items.values()]
  if (all.length > STRUCTURE_LIMITS.items) { all = all.slice(0, STRUCTURE_LIMITS.items); truncated = true; warn(`Truncated: more than ${STRUCTURE_LIMITS.items} items`) }

  for (const u of units) {
    if (!u.recognised) warn(t("structure.units.unrecognisedWarning", { unit: u.name, stacks: u.stacks.join(", ") || NO_STACKS }))
  }

  const modules = new Map<string, MapNode>()
  for (const r of runs) for (const m of r.logic.modules) if (!modules.has(m.key)) modules.set(m.key, m)
  const flows: Flow[] = []
  const seenFlow = new Set<string>()
  for (const r of runs) for (const f of r.logic.flows) if (!seenFlow.has(f.key)) { seenFlow.add(f.key); flows.push(f) }
  const edges = new Map<string, MapEdge>()
  for (const e of [...runs.flatMap((r) => r.logic.edges), ...requests]) if (!edges.has(`${e.from}>${e.relation}>${e.to}`) && edges.size < LOGIC_LIMITS.mapEdges) edges.set(`${e.from}>${e.relation}>${e.to}`, e)
  const logic: LogicSnapshot = {
    v: 1, source: "extract", extractedAt: now(), flows: flows.slice(0, STRUCTURE_LIMITS.items), apps,
    clientCalls: clientCalls.slice(0, LOGIC_LIMITS.clientCalls),
    modules: [...apps.map((a): MapNode => ({ key: a.key, kind: "app", label: a.name.slice(0, 160), group: a.dir.slice(0, 120) })), ...modules.values()].slice(0, LOGIC_LIMITS.mapNodes),
    edges: [...edges.values()], truncated: runs.some((r) => r.logic.truncated), warnings: [...new Set(runs.flatMap((r) => r.logic.warnings))].slice(0, 50),
  }
  return {
    items: all, stacks: [...stackSet], filesScanned: scanned, truncated, warnings, durationMs: now() - started, logic,
    units: units.map(toUnit), seenStacks: detection.seen, ...(detection.copies?.length ? { copies: detection.copies } : {}),
  }
}

/** What refresh runs: detect the units, then either the plain single extraction or the per-unit one. */
export async function extractProject(opts: ProjectExtractOptions): Promise<ExtractResult> {
  const t = opts.t ?? tm
  let detection: Detection | null = null
  if (opts.detection !== undefined) detection = opts.detection
  else if (!opts.fs) {
    try { detection = await detectUnits(opts.root) } catch { detection = null }
  }
  if (detection && detection.units.length >= 2) return extractUnits(opts, detection, t)
  // worktrees and second clones hold the same code again: the plain run does not read them either
  const copies = [...(detection?.worktrees ?? []), ...(detection?.copies ?? []).map((c) => c.dir)]
  const result = await extractStructure(copies.length ? { ...opts, excludeDirs: [...(opts.excludeDirs ?? []), ...copies] } : opts)
  if (detection) {
    result.seenStacks = detection.seen
    // files were read (or manifests name frameworks) but nothing was recognised: say so instead of an empty silence
    if (result.stacks.length === 0 && (result.filesScanned > 0 || detection.seen.length > 0) && result.warnings.length < 50) {
      result.warnings.push(detection.seen.length > 0 ? t("structure.units.noStack", { frameworks: detection.seen.join(", ") }) : t("structure.units.noStackUnknown"))
    }
  }
  return result
}
