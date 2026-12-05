/**
 * Plan + code -> the view the tab shows. Pure: no I/O, no kv, no clock (the caller passes `now`).
 * Code is the truth for everything implemented; the plan only holds not-yet-built intent.
 */
import {
  baseKey,
  endpointSuffixMatch,
  idOfKey,
  linkKey,
  resourceLabels,
  STRUCTURE_LIMITS,
  STRUCTURE_STATUSES,
  tableKey,
  unitNodeKey,
  unitOfKey,
  type ClaimsState,
  type CodeItem,
  type CodeSnapshot,
  type AiGroupsInfo,
  type DiffEntry,
  type Field,
  type GroupsState,
  type LinkRelation,
  type ReportedState,
  type StoredPlanNode,
  type StructureDetails,
  type StructureItemView,
  type StructureKind,
  type StructurePlan,
  type StructureStatus,
  type StructureView,
  type Unit,
  type UnitView,
} from "../../../shared/structure"
import { aiGroupsInfo, groupMatcher, pickGroupSet } from "./groups"

export interface MergeInput {
  plan: StructurePlan | null
  main: CodeSnapshot | null
  overlays: CodeSnapshot[]
  reported: ReportedState | null
  claims: ClaimsState | null
  /** The agent's logical groups; when a set exists for a unit it replaces the URL grouping there. */
  groups?: GroupsState | null
  now: number
}

const KIND_ORDER: Record<StructureKind, number> = { endpoint: 0, table: 1, service: 2, queue: 3, link: 4 }

// ---- matching ----
/**
 * plan key -> code key. Order: boundTo, equal key, the same plain key in a compatible unit (a plan card without a unit
 * binds to the one code item of that name; two different units never bind), unique endpoint suffix match. Each card/item at most once.
 * A card without a unit that finds the same item in several units binds to the one in the PRIMARY unit (`opts.primaryUnit`).
 */
export function matchPlanToCode(planNodes: readonly StoredPlanNode[], codeItems: readonly CodeItem[], opts: { primaryUnit?: string | null } = {}): Map<string, string> {
  const primary = opts.primaryUnit ?? null
  const result = new Map<string, string>()
  const codeKeys = new Set(codeItems.filter((c) => c.kind !== "link").map((c) => c.key))
  const usedCode = new Set<string>()
  const take = (plan: string, code: string) => { result.set(plan, code); usedCode.add(code) }
  for (const node of planNodes) {
    if (node.boundTo && codeKeys.has(node.boundTo) && !usedCode.has(node.boundTo)) take(node.key, node.boundTo)
  }
  for (const node of planNodes) {
    if (!result.has(node.key) && codeKeys.has(node.key) && !usedCode.has(node.key)) take(node.key, node.key)
  }
  for (const node of planNodes) {
    if (result.has(node.key)) continue
    const plain = baseKey(node.key)
    const unit = unitOfKey(node.key)
    const same = [...codeKeys].filter((k) => !usedCode.has(k) && baseKey(k) === plain && (!unit || !unitOfKey(k) || unit === unitOfKey(k)))
    if (same.length === 1) take(node.key, same[0]!)
    else if (same.length > 1 && !unit) {
      // a card that names no unit meets the same thing in several units: it means the primary one
      const inPrimary = primary ? same.filter((k) => unitOfKey(k) === primary) : []
      if (inPrimary.length === 1) take(node.key, inPrimary[0]!)
    }
  }
  for (const node of planNodes) {
    if (result.has(node.key) || node.kind !== "endpoint") continue
    const candidates = [...codeKeys].filter((k) => !usedCode.has(k) && endpointSuffixMatch(node.key, k))
    if (candidates.length === 1) take(node.key, candidates[0]!)
    else if (candidates.length > 1 && !unitOfKey(node.key) && primary) {
      const inPrimary = candidates.filter((k) => unitOfKey(k) === primary)
      if (inPrimary.length === 1) take(node.key, inPrimary[0]!)
    }
  }
  return result
}

/**
 * The unit a card without a unit means: the one of source «root», else the one with the most items (then the first by
 * folder). Null for a project of fewer than two units: there is nothing to prefer.
 */
export function primaryUnitOf(units: readonly Unit[] | undefined, items: readonly CodeItem[]): string | null {
  if (!units || units.length < 2) return null
  const root = units.find((u) => u.source === "root")
  if (root) return root.key
  const counts = new Map<string, number>()
  for (const item of items) {
    if (item.kind === "link") continue
    const unit = item.unit ?? unitOfKey(item.key)
    if (unit) counts.set(unit, (counts.get(unit) ?? 0) + 1)
  }
  const ranked = [...units].sort((a, b) => (counts.get(b.key) ?? 0) - (counts.get(a.key) ?? 0) || (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0))
  return ranked[0]?.key ?? null
}

// ---- diff ----
const normName = (s: string) => s.toLowerCase().replace(/[_-]/g, "")

function family(type: string): "text" | "int" | "bool" | "time" | "json" | "unknown" {
  const t = type.toLowerCase().replace(/[^a-z]/g, "")
  if (["string", "text", "varchar", "char", "uuid", "enum", "citext"].includes(t)) return "text"
  if (["integer", "int", "bigint", "smallint", "serial", "bigserial", "number", "float", "real", "double", "numeric", "decimal"].includes(t)) return "int"
  if (["boolean", "bool"].includes(t)) return "bool"
  if (["timestamp", "timestamptz", "date", "datetime", "time"].includes(t)) return "time"
  if (["json", "jsonb", "object", "array"].includes(t)) return "json"
  return "unknown"
}

function compareFields(prefix: string, plan: readonly Field[] | undefined, code: readonly Field[] | undefined, opts: { planInexact?: boolean; codeInexact?: boolean }): DiffEntry[] {
  if (!plan || plan.length === 0) return []
  const out: DiffEntry[] = []
  const codeByName = new Map((code ?? []).map((f) => [normName(f.name), f]))
  const planNames = new Set(plan.map((f) => normName(f.name)))
  for (const field of plan) {
    const found = codeByName.get(normName(field.name))
    if (!found) {
      if (!opts.planInexact && !opts.codeInexact) out.push({ field: `${prefix}${field.name}`, kind: "missing_in_code", plan: field.type })
      continue
    }
    const a = family(field.type)
    const b = family(found.type)
    if (a !== "unknown" && b !== "unknown" && a !== b) out.push({ field: `${prefix}${field.name}`, kind: "type_mismatch", plan: field.type, code: found.type })
  }
  for (const field of code ?? []) {
    if (!planNames.has(normName(field.name))) out.push({ field: `${prefix}${field.name}`, kind: "extra_in_code", code: field.type })
  }
  return out
}

/** Compares only what the plan specified. A code field the plan did not list is informational (`extra_in_code`). */
export function compareDetails(kind: StructureKind, plan: StructureDetails | undefined, code: StructureDetails | undefined): DiffEntry[] {
  if (!plan) return []
  const out: DiffEntry[] = []
  if (kind === "endpoint") {
    for (const input of plan.inputs ?? []) {
      if (!input.fields?.length) continue
      const codeInput = (code?.inputs ?? []).find((i) => i.in === input.in)
      out.push(...compareFields(`${input.in}.`, input.fields, codeInput?.fields, { planInexact: input.inexact, codeInexact: codeInput?.inexact }))
    }
    if (plan.outputs?.length && code?.outputs) {
      const have = new Set(code.outputs.map((o) => o.status))
      for (const output of plan.outputs) if (!have.has(output.status)) out.push({ field: `status ${output.status}`, kind: "missing_in_code", plan: String(output.status) })
    }
  } else if (kind === "table") {
    out.push(...compareFields("", plan.columns, code?.columns, {}))
  }
  return out
}

// ---- resources ----
const leadingStatic = (path: string): string[] => {
  const out: string[] = []
  for (const seg of path.split("/").filter(Boolean)) {
    if (/^[{:<[]/.test(seg)) break
    out.push(seg.toLowerCase())
  }
  return out
}
const VERSION_LIKE = /^(?:v\d+|api)$/
const SPLIT_MIN_COUNT = 30
const SPLIT_MIN_SHARE = 0.4
const SPLIT_MAX_DEPTH = 3
const SPLIT_MIN_GROUP = 3

/**
 * Splits a group that swallows the backend: when one first-segment group holds more than 40% of all endpoints and more
 * than 30, it is grouped by its next segment instead (again for a still-dominant sub-group, down to 3 levels). A
 * version-like segment (`v1`, `api`) inside a split is stepped over. Sub-groups under 3 endpoints stay with their parent.
 * Returns the group key (`api/admin`) for every distinct static-segment path that was split; other paths keep their first segment.
 */
function splitDominant(paths: string[][]): Map<string, string> {
  const total = paths.length
  const out = new Map<string, string>()
  // returns the group key of each row (index-aligned)
  const place = (rows: string[][], base: string[], depth: number): string[] => {
    const baseKey = base.join("/")
    const keys = rows.map(() => baseKey)
    const buckets = new Map<string, number[]>()
    rows.forEach((segs, i) => {
      const seg = segs[base.length]
      if (seg === undefined) return
      const list = buckets.get(seg) ?? []
      list.push(i)
      buckets.set(seg, list)
    })
    for (const [seg, idxs] of buckets) {
      const next = [...base, seg]
      const nextKey = next.join("/")
      const dominant = depth < SPLIT_MAX_DEPTH && idxs.length > SPLIT_MIN_COUNT && idxs.length > SPLIT_MIN_SHARE * total
      const step = base.length > 0 && VERSION_LIKE.test(seg) && next.length < SPLIT_MAX_DEPTH + 2 && idxs.some((i) => rows[i]!.length > next.length)
      if (!dominant && !step) { for (const i of idxs) keys[i] = nextKey; continue }
      const sub = place(idxs.map((i) => rows[i]!), next, step && !dominant ? depth : depth + 1)
      const counts = new Map<string, number>()
      for (const k of sub) counts.set(k, (counts.get(k) ?? 0) + 1)
      idxs.forEach((rowIdx, j) => { keys[rowIdx] = sub[j] !== nextKey && (counts.get(sub[j]!) ?? 0) < SPLIT_MIN_GROUP ? nextKey : sub[j]! })
    }
    return keys
  }
  // top level: every first segment is a group; only dominant ones are split (depth 1 = the first split)
  const first = new Map<string, number[]>()
  paths.forEach((segs, i) => { const l = first.get(segs[0]!) ?? []; l.push(i); first.set(segs[0]!, l) })
  for (const [seg, idxs] of first) {
    const dominant = idxs.length > SPLIT_MIN_COUNT && idxs.length > SPLIT_MIN_SHARE * total
    if (!dominant) continue
    const rows = idxs.map((i) => paths[i]!)
    const keys = place(rows, [seg], 1)
    const counts = new Map<string, number>()
    for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1)
    rows.forEach((segs, j) => out.set(segs.join("/"), keys[j] !== seg && (counts.get(keys[j]!) ?? 0) < SPLIT_MIN_GROUP ? seg : keys[j]!))
  }
  return out
}
const lastSeg = (key: string) => key.split("/").pop() ?? key
const singular = (s: string) => (s.endsWith("ies") ? `${s.slice(0, -3)}y` : s.endsWith("s") ? s.slice(0, -1) : s)

export function assignResources(
  items: { key: string; kind: StructureKind; name: string; path?: string; method?: string; resource?: string | null; from?: string }[],
): Map<string, string | null> {
  const out = new Map<string, string | null>()
  const endpoints = items.filter((i) => i.kind === "endpoint" && i.path)
  // The deployment prefix: leading static segments shared by every endpoint that has at least two of them.
  const deep = endpoints.map((e) => leadingStatic(e.path!)).filter((s) => s.length >= 2)
  let prefix: string[] = []
  if (deep.length > 0) {
    prefix = deep[0]!.slice(0, Math.min(...deep.map((s) => s.length)) - 1)
    for (const segs of deep) {
      let n = 0
      while (n < prefix.length && prefix[n] === segs[n]) n++
      prefix = prefix.slice(0, n)
    }
  }
  const stripOf = (lead: string[]) => (prefix.length > 0 && prefix.every((p, i) => lead[i] === p) ? prefix.length : 0)
  // Static segments of a path after the deployment prefix; the first one is the resource, deeper ones may split a dominant group.
  const resourceSegs = (path: string): string[] => leadingStatic(path).slice(stripOf(leadingStatic(path)))
  const pathGroups = splitDominant(
    endpoints.map((e) => resourceSegs(e.path!)).filter((s) => s.length > 0),
  )
  const endpointResource = (path: string): string | null => {
    const segs = resourceSegs(path)
    return segs.length === 0 ? null : (pathGroups.get(segs.join("/")) ?? segs[0]!)
  }
  const resources = new Set<string>()
  for (const item of items) {
    if (item.kind !== "endpoint" || !item.path) continue
    const r = endpointResource(item.path)
    if (r) resources.add(r)
  }
  const sorted = [...resources].sort((a, b) => b.length - a.length || a.localeCompare(b))
  const tableResource = (name: string): string => {
    const n = tableKey(name).slice("table:".length)
    for (const r of sorted) {
      const rn = lastSeg(r).replace(/[^a-z0-9]/g, "")
      if (n === rn || n === `${rn}s` || n === `${singular(rn)}s`) return r
    }
    for (const r of sorted) {
      const s = singular(lastSeg(r).replace(/[^a-z0-9]/g, ""))
      if (s.length >= 3 && n.startsWith(s)) return r
    }
    return n
  }
  for (const item of items) {
    if (item.kind === "link") continue
    if (item.resource) out.set(item.key, item.resource)
    else if (item.kind === "endpoint") out.set(item.key, item.path ? endpointResource(item.path) : null)
    else if (item.kind === "table") out.set(item.key, tableResource(item.name))
    else out.set(item.key, null)
  }
  for (const item of items) {
    if (item.kind !== "link") continue
    out.set(item.key, item.resource ?? (item.from ? out.get(item.from) ?? null : null))
  }
  return out
}

// ---- merge ----
function mergeDetails(plan: StructureDetails | undefined, code: StructureDetails | undefined): StructureDetails {
  const out: Record<string, unknown> = { ...(plan ?? {}) }
  for (const [k, v] of Object.entries(code ?? {})) if (v !== undefined) out[k] = v
  return out as StructureDetails
}

const labelOf = (i: { kind: string; name: string; method?: string; path?: string }) => (i.kind === "endpoint" ? `${i.method ?? ""} ${i.path ?? ""}`.trim() : i.name)

export function mergeStructure(input: MergeInput): Omit<StructureView, "enabled"> {
  const { plan, main, overlays, reported, now } = input
  const claimKeysSet = new Set((input.claims?.claims ?? []).filter((c) => now - c.at < STRUCTURE_LIMITS.claimTtlMs).map((c) => c.key))

  // code layer: extractor items win over reported ones with the same key
  const code = new Map<string, { item: CodeItem; likely: boolean }>()
  for (const item of main?.items ?? []) code.set(item.key, { item, likely: item.confidence === "likely" })
  for (const item of reported?.items ?? []) if (!code.has(item.key)) code.set(item.key, { item, likely: true })

  const planNodes = plan?.nodes ?? []
  const codeNodeItems = [...code.values()].map((c) => c.item).filter((i) => i.kind !== "link")
  const primaryUnit = primaryUnitOf(main?.units, codeNodeItems)
  const matches = matchPlanToCode(planNodes, codeNodeItems, { primaryUnit })
  const matchedCode = new Set(matches.values())

  // overlays turn plan-only cards into in_work (never live/found)
  const overlayTouched = new Set<string>()
  const planOnlyNodes = planNodes.filter((n) => !matches.has(n.key))
  for (const overlay of overlays) {
    for (const [planKey] of matchPlanToCode(planOnlyNodes, overlay.items.filter((i) => i.kind !== "link"), { primaryUnit: primaryUnitOf(overlay.units, overlay.items) })) overlayTouched.add(planKey)
  }

  const approvedRev = plan?.approvedRev ?? null
  const planState = (rev: number): "approved" | "proposed" => (approvedRev !== null && rev <= approvedRev ? "approved" : "proposed")

  const views: StructureItemView[] = []
  const alias = new Map<string, string>() // plan key -> view key
  const nodeViewKeys = new Set<string>()
  const explicitResource = new Map<string, string>()

  const claimed = (...keys: string[]) => keys.some((k) => claimKeysSet.has(k))

  for (const node of planNodes) {
    const codeKey = matches.get(node.key)
    const entry = codeKey ? code.get(codeKey) : undefined
    const key = codeKey ?? node.key
    alias.set(node.key, key)
    nodeViewKeys.add(key)
    if (node.resource) explicitResource.set(key, node.resource)
    const unit = node.unit ?? entry?.item.unit ?? unitOfKey(key)
    const diff = entry ? compareDetails(node.kind, node.details, entry.item.details) : []
    let status: StructureStatus
    if (!entry) status = claimed(node.key) || overlayTouched.has(node.key) ? "in_work" : "draft"
    else if (claimed(key, node.key)) status = "in_work"
    else status = diff.some((d) => d.kind !== "extra_in_code") ? "diverged" : "live"
    views.push({
      id: idOfKey(key), key, kind: node.kind, status, name: entry?.item.name ?? node.name,
      method: entry?.item.method ?? node.method,
      path: entry ? entry.item.path ?? node.path : node.path,
      summary: entry?.item.summary || node.summary || "",
      resource: null, planned: true, inCode: !!entry, likely: entry?.likely ?? false,
      planState: planState(node.rev),
      evidence: entry?.item.evidence ?? [], diff,
      details: mergeDetails(node.details, entry?.item.details),
      editable: false,
      ...(unit ? { unit } : {}),
    })
  }
  // With no plan at all, what the code holds is simply the working backend («Работает»); only a project that has a plan
  // marks code outside it as «Найдено в коде» (attention: the code and the plan disagree).
  const codeOnlyStatus: StructureStatus = plan && plan.nodes.length > 0 ? "found" : "live"
  for (const { item, likely } of code.values()) {
    if (item.kind === "link" || matchedCode.has(item.key)) continue
    nodeViewKeys.add(item.key)
    const unit = item.unit ?? unitOfKey(item.key)
    views.push({
      ...(unit ? { unit } : {}),
      id: idOfKey(item.key), key: item.key, kind: item.kind, status: claimed(item.key) ? "in_work" : codeOnlyStatus, name: item.name,
      method: item.method, path: item.path, summary: item.summary ?? "",
      resource: null, planned: false, inCode: true, likely, planState: null,
      evidence: item.evidence, diff: [], details: item.details ?? {}, editable: false,
    })
  }

  // the project's own services: detected ones, declared by the plan, and any unit an item names
  const unitList = collectUnits(main?.units, plan?.units, views)
  const unitByKey = new Map(unitList.map((u) => [u.key, u]))
  for (const u of unitList) nodeViewKeys.add(unitNodeKey(u.key))

  // links
  const byKey = new Map(views.map((v) => [v.key, v]))
  const unitOfNode = (key: string): string | null => unitOfKey(key) ?? byKey.get(key)?.unit ?? null
  const linkEnds = (from: string, to: string, relation: LinkRelation) => {
    const f = alias.get(from) ?? from
    const t = alias.get(to) ?? to
    return { f, t, key: linkKey(f, relation, t) }
  }
  const linkViews = new Map<string, { view: StructureItemView; from: string; to: string }>()
  const mkLinkName = (f: string, relation: string, t: string) => {
    const a = byKey.get(f)
    const b = byKey.get(t)
    const nameOf = (key: string) => (unitOfKey(key) && key.startsWith("unit:") ? unitByKey.get(unitOfKey(key)!)?.name ?? key : key)
    return `${a ? labelOf(a) : nameOf(f)} ${relation} ${b ? labelOf(b) : nameOf(t)}`.slice(0, STRUCTURE_LIMITS.name)
  }
  for (const link of plan?.links ?? []) {
    const { f, t, key } = linkEnds(link.from, link.to, link.relation)
    const touched = claimed(f, t, link.from, link.to) || overlayTouched.has(link.from) || overlayTouched.has(link.to)
    linkViews.set(key, {
      from: f, to: t,
      view: {
        id: idOfKey(key), key, kind: "link", status: touched ? "in_work" : "draft", name: mkLinkName(f, link.relation, t),
        summary: link.summary, resource: null, planned: true, inCode: false, likely: false, planState: planState(link.rev),
        evidence: [], diff: [], details: { from: f, to: t, relation: link.relation }, editable: false,
      },
    })
  }
  for (const { item, likely } of code.values()) {
    if (item.kind !== "link") continue
    const d = item.details
    if (!d?.from || !d.to || !d.relation) continue
    const { f, t, key } = linkEnds(d.from, d.to, d.relation)
    const existing = linkViews.get(key)
    if (existing) {
      existing.view.status = "live"
      existing.view.inCode = true
      existing.view.likely = likely
      existing.view.evidence = item.evidence
      existing.view.details = { ...existing.view.details, ...(d.confidence !== undefined ? { confidence: d.confidence } : {}) }
    } else {
      linkViews.set(key, {
        from: f, to: t,
        view: {
          id: idOfKey(key), key, kind: "link", status: codeOnlyStatus, name: mkLinkName(f, d.relation, t), summary: item.summary ?? "",
          resource: null, planned: false, inCode: true, likely, planState: null, evidence: item.evidence, diff: [],
          details: { ...d, from: f, to: t }, editable: false,
        },
      })
    }
  }
  for (const { view, from, to } of linkViews.values()) {
    if (!nodeViewKeys.has(from) || !nodeViewKeys.has(to)) view.dangling = true
  }

  // the unit of a link is the unit of its "from" end
  for (const { view, from } of linkViews.values()) {
    const unit = unitOfNode(from)
    if (unit) view.unit = unit
  }

  // resources: the deployment prefix is computed per unit (each backend has its own prefix)
  type ResourceItem = Parameters<typeof assignResources>[0][number]
  const groups = new Map<string | null, ResourceItem[]>()
  const groupAdd = (unit: string | null | undefined, item: ResourceItem) => {
    const list = groups.get(unit ?? null) ?? []
    list.push(item)
    groups.set(unit ?? null, list)
  }
  for (const v of views) groupAdd(v.unit, { key: v.key, kind: v.kind, name: v.name, path: v.path, method: v.method, resource: explicitResource.get(v.key) ?? null })
  for (const { view, from } of linkViews.values()) groupAdd(view.unit, { key: view.key, kind: "link", name: view.name, from })
  const resourceMap = new Map<string, string | null>()
  const aiGrouped = new Set<string>()
  for (const [unit, list] of groups) {
    const resolved = assignResources(list)
    // An agent's groups replace the URL grouping of this unit; what no group takes stays without a resource («Прочее»)
    const set = pickGroupSet(input.groups, unit, unitList.length)
    if (set) {
      const match = groupMatcher(set)
      for (const it of list) if (it.kind !== "link") resolved.set(it.key, match(it))
      for (const it of list) if (it.kind === "link") resolved.set(it.key, it.from ? resolved.get(it.from) ?? null : null)
      for (const it of list) if (resolved.get(it.key)) aiGrouped.add(it.key)
    }
    for (const [k, r] of resolved) resourceMap.set(k, r)
  }
  const all = [...views, ...[...linkViews.values()].map((l) => l.view)]
  for (const v of all) {
    v.resource = resourceMap.get(v.key) ?? null
    if (aiGrouped.has(v.key)) v.groupAi = true
  }

  all.sort((a, b) => {
    if (a.resource !== b.resource) {
      if (a.resource === null) return 1
      if (b.resource === null) return -1
      return a.resource < b.resource ? -1 : 1
    }
    if (a.kind !== b.kind) return KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
    const an = a.path ?? a.name
    const bn = b.path ?? b.name
    if (an !== bn) return an < bn ? -1 : 1
    if ((a.method ?? "") !== (b.method ?? "")) return (a.method ?? "") < (b.method ?? "") ? -1 : 1
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0
  })

  const counts = Object.fromEntries(STRUCTURE_STATUSES.map((s) => [s, 0])) as Record<StructureStatus, number>
  const resourceCounts = new Map<string, number>()
  for (const v of all) {
    counts[v.status]++
    if (v.resource) resourceCounts.set(v.resource, (resourceCounts.get(v.resource) ?? 0) + 1)
  }
  const labels = resourceLabels(resourceCounts.keys())
  // cards = nodes; the links ride along with the approval
  const pendingCount = plan ? plan.nodes.filter((c) => plan.approvedRev === null || c.rev > plan.approvedRev).length : 0
  return {
    plan: { exists: plan !== null, rev: plan?.rev ?? 0, approvedRev: plan?.approvedRev ?? null, approvedAt: plan?.approvedAt ?? null, pendingCount },
    code: {
      hasSnapshot: main !== null,
      extractedAt: main?.extractedAt ?? null,
      stale: main === null || now - main.extractedAt > STRUCTURE_LIMITS.staleMs,
      stacks: main?.stacks ?? [],
      exact: main !== null && !main.warnings.some((w) => /extractor unavailable/i.test(w)),
      truncated: main?.truncated ?? false,
      warnings: main?.warnings ?? [],
    },
    counts,
    ...(aiGroupsInfo(input.groups) ? { aiGroups: aiGroupsInfo(input.groups) as AiGroupsInfo } : {}),
    resources: [...resourceCounts].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([key, count]) => ({ key, label: labels.get(key) ?? key, count })),
    items: all,
    ...(unitList.length > 0 ? { units: buildUnitViews(unitList, all) } : {}),
    ...(unitList.length > 1 && main?.copies?.length ? { copies: main.copies } : {}),
  }
}

const KEY_RE = /^[a-z0-9][a-z0-9-]*$/
/** Detected units first, then the ones the plan declared, then stubs for units that items name but nobody declared. Root first, then by dir. */
function collectUnits(detected: readonly Unit[] | undefined, planned: readonly Unit[] | undefined, views: readonly StructureItemView[]): Unit[] {
  const out = new Map<string, Unit>()
  for (const u of detected ?? []) out.set(u.key, u)
  for (const u of planned ?? []) if (!out.has(u.key)) out.set(u.key, u)
  for (const v of views) {
    if (v.unit && KEY_RE.test(v.unit) && !out.has(v.unit)) out.set(v.unit, { key: v.unit, name: v.unit, dir: "", runtime: "other", stacks: [], recognised: false, source: "plan" })
  }
  return [...out.values()].sort((a, b) => {
    if ((a.source === "root") !== (b.source === "root")) return a.source === "root" ? -1 : 1
    if (a.dir !== b.dir) return a.dir === "" ? 1 : b.dir === "" ? -1 : a.dir < b.dir ? -1 : 1
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0
  })
}

/** Counts and the links between units, from the merged items (code and plan alike). */
function buildUnitViews(units: readonly Unit[], items: readonly StructureItemView[]): UnitView[] {
  const byKey = new Map(items.map((i) => [i.key, i]))
  const unitOf = (key: string): string | null => unitOfKey(key) ?? byKey.get(key)?.unit ?? null
  const likelyOf = (v: StructureItemView) => v.likely || (v.details.confidence !== undefined && v.details.confidence < 1)
  const counts = new Map(units.map((u) => [u.key, { endpoints: 0, tables: 0, queues: new Set<string>(), external: new Set<string>() }]))
  for (const v of items) {
    const c = v.unit ? counts.get(v.unit) : undefined
    if (!c) continue
    if (v.kind === "endpoint") c.endpoints++
    else if (v.kind === "table") c.tables++
  }
  type Agg = { to: string; relation: LinkRelation; count: number; likely: boolean }
  const agg = new Map<string, Map<string, Agg>>()
  const bump = (from: string, to: string, relation: LinkRelation, likely: boolean) => {
    const m = agg.get(from) ?? new Map<string, Agg>()
    const k = `${to}|${relation}`
    const hit = m.get(k)
    if (hit) { hit.count++; hit.likely &&= likely } else m.set(k, { to, relation, count: 1, likely })
    agg.set(from, m)
  }
  const publishers = new Map<string, Map<string, boolean>>() // queue -> unit -> likely
  const consumers = new Map<string, Map<string, boolean>>()
  const note = (map: Map<string, Map<string, boolean>>, queue: string, unit: string, likely: boolean) => {
    const m = map.get(queue) ?? new Map<string, boolean>()
    m.set(unit, (m.get(unit) ?? true) && likely)
    map.set(queue, m)
  }
  for (const v of items) {
    if (v.kind !== "link") continue
    const { from, to, relation } = v.details
    if (!from || !to || !relation) continue
    const fu = unitOf(from)
    if (!fu) continue
    const c = counts.get(fu)
    const target = byKey.get(to)
    if (c && (relation === "publishes" || relation === "consumes") && target?.kind === "queue") c.queues.add(to)
    if (c && relation === "calls" && target?.kind === "service") c.external.add(to)
    if (relation === "publishes" && target?.kind === "queue") note(publishers, to, fu, likelyOf(v))
    if (relation === "consumes" && target?.kind === "queue") note(consumers, to, fu, likelyOf(v))
    const tu = unitOf(to)
    if (tu && tu !== fu) bump(fu, tu, relation, likelyOf(v))
  }
  for (const [queue, pubs] of publishers) {
    for (const [p, pl] of pubs) for (const [c, cl] of consumers.get(queue) ?? []) if (p !== c) bump(p, c, "publishes", pl || cl)
  }
  return units.map((u) => {
    const c = counts.get(u.key)!
    const links = [...(agg.get(u.key)?.values() ?? [])].sort((a, b) => (a.to < b.to ? -1 : a.to > b.to ? 1 : a.relation < b.relation ? -1 : 1))
    return { ...u, counts: { endpoints: c.endpoints, tables: c.tables, queues: c.queues.size, external: c.external.size }, links }
  })
}
