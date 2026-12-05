/**
 * Stage 2 merge: code flows + agent notes + stored processes + the already merged `StructureView` -> what the Процессы
 * view, the flow panel and the map show. Pure: no I/O, no kv, no clock (the caller passes `now`), no i18n module
 * (the caller passes `t`). Statuses are read from the merged items, so plan alignment and claims stay in one place.
 */
import {
  endpointKey, endpointSuffixMatch, idOfKey, ownerStatus, parseKey, resolveRef, slug, STRUCTURE_LIMITS,
  type Actor, type AppNode, type Flow, type FlowStep, type FlowStepView, type FlowView, type LogicSnapshot, type MapModelWire,
  type NotesState, type OwnerStatus, type ProcessesState, type ProcessView, type SeqItem, type StoredProcess,
  type StructureItemView, type StructureStatus, type StructureView,
} from "../../../shared/structure"
import { autoProcesses } from "./extract/processes-auto"

export type Translate = (key: string, params?: Record<string, string | number>) => string

/** A translator that returns the key (tests that do not care about wording). */
export const keyTranslate: Translate = (key) => key

const EMPTY_NOTES: NotesState = { v: 1, flows: {}, updatedAt: 0 }

// ---- helpers ----
function eachStep(steps: readonly FlowStep[], fn: (s: FlowStep) => void): void {
  for (const s of steps) {
    fn(s)
    if (s.kind === "call" || s.kind === "tx") eachStep(s.steps, fn)
    else if (s.kind === "branch") { eachStep(s.then, fn); if (s.else) eachStep(s.else, fn) }
  }
}

const endpointItems = (view: Pick<StructureView, "items">) => view.items.filter((i) => i.kind === "endpoint")
const nodeRefs = (view: Pick<StructureView, "items">) =>
  view.items.filter((i) => i.kind !== "link").map((i) => ({ key: i.key, kind: i.kind, name: i.name, method: i.method, path: i.path }))

/** An agent-written endpoint reference to a view endpoint key; null when unknown or ambiguous. */
export function resolveEndpointRef(view: Pick<StructureView, "items">, ref: string): string | null {
  const direct = resolveRef(ref, nodeRefs(view).filter((n) => n.kind === "endpoint"))
  if (direct) return direct
  const probe = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\S+)$/i.exec(ref.trim())
  const norm = ref.startsWith("endpoint:") ? ref : probe ? endpointKey(probe[1]!, probe[2]!) : null
  if (!norm) return null
  const candidates = endpointItems(view).filter((i) => endpointSuffixMatch(norm, i.key) || endpointSuffixMatch(i.key, norm))
  return candidates.length === 1 ? candidates[0]!.key : null
}

// ---- flow view ----
const EXTRA_DEFAULTS = (text: string): Record<string, Record<string, unknown>> => ({
  input: { place: "body" },
  db: { op: "raw", tables: [] },
  call: { fn: text.slice(0, 60) || "call", file: "", line: 1, steps: [] },
  external: { service: "", client: "other", hostKnown: false },
  publish: { queue: "" },
  consume: { queue: "" },
  respond: { statuses: [] },
  throw: { exit: { status: null, errorKind: "unknown" } },
  note: { text },
})

export function flowStats(flow: Flow | null, described: number): FlowView["stats"] {
  const read = new Set<string>()
  const written = new Set<string>()
  let steps = 0
  let external = 0
  if (flow) {
    eachStep(flow.steps, (s) => {
      steps++
      if (s.kind === "external") external++
      if (s.kind === "db") {
        const reading = s.op === "select" || s.op === "query"
        for (const t of s.tables) (reading ? read : written).add(t)
        for (const j of s.joins ?? []) read.add(j)
      }
    })
  }
  return { steps, exits: flow?.outcomes.length ?? 0, external, tablesRead: read.size, tablesWritten: written.size, described }
}

export function buildFlowView(view: Pick<StructureView, "items">, logic: LogicSnapshot | null, notes: NotesState | null, key: string, now: number = Date.now()): FlowView {
  const resolved = resolveEndpointRef(view, key) ?? key
  const item = endpointItems(view).find((i) => i.key === resolved)
  const status: StructureStatus = item?.status ?? "found"
  const flow = logic?.flows.find((f) => f.key === resolved) ?? null
  const flowNotes = (notes ?? EMPTY_NOTES).flows[resolved]
  const noteOf = flowNotes?.notes ?? {}
  const seen = new Set<string>()
  let described = 0

  const toView = (s: FlowStep): FlowStepView => {
    seen.add(s.id)
    const note = noteOf[s.id]
    const v: Record<string, unknown> = { ...s }
    if (note) { v.note = { text: note.text, source: "ai" }; described++ }
    if (s.kind === "call" || s.kind === "tx") v.steps = s.steps.map(toView)
    else if (s.kind === "branch") { v.then = s.then.map(toView); if (s.else) v.else = s.else.map(toView) }
    return v as unknown as FlowStepView
  }
  const steps: FlowStepView[] = flow ? flow.steps.map(toView) : []

  // extra steps: spliced after their top-level step; a missing anchor goes last and counts as orphaned
  let orphaned = 0
  const topIds = new Set(steps.map((s) => s.id))
  for (const e of flowNotes?.extra ?? []) {
    const label = e.text.slice(0, 160)
    const extra = {
      id: e.id, kind: e.kind, label, evidence: e.evidence ?? [], confidence: "ai", ...(e.planned ? { planned: true } : {}),
      note: { text: e.text, source: "ai" }, ...EXTRA_DEFAULTS(e.text)[e.kind],
    } as unknown as FlowStepView
    seen.add(e.id)
    described++
    if (e.after === null) steps.unshift(extra)
    else if (topIds.has(e.after)) steps.splice(steps.findIndex((s) => s.id === e.after) + 1, 0, extra)
    else { steps.push(extra); orphaned++ }
    topIds.add(e.id)
  }
  const orphanedNotes = orphaned + Object.keys(noteOf).filter((id) => !seen.has(id)).length

  return {
    key: resolved, endpointStatus: status, ownerStatus: ownerStatus(status), steps, outcomes: flow?.outcomes ?? [],
    stats: flowStats(flow, described), hasCode: !!flow, truncated: flow?.truncated ?? false, inexact: flow?.inexact ?? false,
    extractedAt: logic?.extractedAt ?? null, stale: !logic || now - logic.extractedAt > STRUCTURE_LIMITS.staleMs, orphanedNotes,
  }
}

// ---- sequence ----
interface SeqState {
  t: Translate
  processId: string
  flowKey: string
  status: OwnerStatus
  actors: Map<string, Actor>
  n: number
  clientId: string
  nameOf: (key: string) => string
}

const actorOrder: Record<string, number> = { client: 0, api: 1, db: 2, external: 3, queue: 4, worker: 5 }

function hasKind(steps: readonly FlowStepView[], kinds: ReadonlySet<string>): boolean {
  return steps.some((s) => kinds.has(s.kind) || hasKind(s.steps ?? [], kinds) || hasKind(s.then ?? [], kinds) || hasKind(s.else ?? [], kinds))
}
const OUTGOING = new Set(["db", "external", "publish", "consume"])
const short = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

function seqSteps(steps: readonly FlowStepView[], st: SeqState, out: SeqItem[]): void {
  const id = () => idOfKey(`${st.processId}|${st.flowKey}|${st.n++}`)
  const msg = (s: FlowStepView | null, from: string, to: string, kind: Extract<SeqItem, { t: "msg" }>["kind"], label: string, extra: Partial<Extract<SeqItem, { t: "msg" }>> = {}): SeqItem => ({
    t: "msg", id: id(), from, to, kind, label: short(label), confidence: s?.confidence ?? "exact", status: s?.planned ? "planned" : st.status,
    ...(s?.note?.text ? { note: s.note.text } : {}), ...(s ? { ref: { flowKey: st.flowKey, stepId: s.id } } : {}),
    ...(s?.planned ? { dashed: true } : {}), ...extra,
  })
  const actor = (a: Actor) => { if (!st.actors.has(a.id)) st.actors.set(a.id, a) }
  const ret = (s: FlowStepView | null, from: string, to: string): SeqItem => msg(s, from, to, "return", "", { dashed: true })

  let i = 0
  while (i < steps.length) {
    const s = steps[i]!
    if (s.inLoop) {
      // a run of looped steps is one `loop` fragment
      const run: FlowStepView[] = []
      while (i < steps.length && steps[i]!.inLoop) run.push({ ...steps[i]!, inLoop: false } as FlowStepView), i++
      const inner: SeqItem[] = []
      seqSteps(run, st, inner)
      if (inner.length) out.push({ t: "frag", id: id(), kind: "loop", cond: st.t("structure.logic.seq.loop"), items: inner })
      continue
    }
    i++
    switch (s.kind) {
      case "middleware": {
        out.push(msg(s, "api", "api", "middleware", s.name))
        if (s.exits?.length) {
          const cond = s.exits.map((e) => e.status ?? e.code ?? e.message ?? "error").join(" / ")
          out.push({ t: "frag", id: id(), kind: "alt", cond: String(cond), items: [msg(s, "api", st.clientId, "return", String(s.exits[0]!.status ?? s.exits[0]!.code ?? "error"), { dashed: true })] })
        }
        break
      }
      case "input": out.push(msg(s, "api", "api", "input", st.t("structure.logic.seq.validate"))); break
      case "db": {
        actor({ id: "db", kind: "db", label: st.t("structure.logic.actor.db") })
        out.push(msg(s, "api", "db", "db", s.label), ret(s, "db", "api"))
        break
      }
      case "external": {
        const aid = `ext:${s.service}`
        actor({ id: aid, kind: "external", label: short(st.nameOf(s.service), 60), ref: s.service })
        out.push(msg(s, "api", aid, "external", s.label), ret(s, aid, "api"))
        break
      }
      case "publish": {
        const aid = `q:${s.queue}`
        actor({ id: aid, kind: "queue", label: short(st.nameOf(s.queue), 60), ref: s.queue })
        out.push(msg(s, "api", aid, "publish", s.label))
        break
      }
      case "consume": {
        const q = `q:${s.queue}`
        const w = `worker:${s.queue}`
        actor({ id: q, kind: "queue", label: short(st.nameOf(s.queue), 60), ref: s.queue })
        actor({ id: w, kind: "worker", label: short(st.nameOf(s.queue), 60), ref: s.queue })
        out.push(msg(s, q, w, "consume", s.label))
        break
      }
      case "call": {
        const kids = s.steps ?? []
        if (!hasKind(kids, OUTGOING) && s.note) out.push(msg(s, "api", "api", "call", s.fn))
        seqSteps(kids, st, out)
        break
      }
      case "tx": {
        const inner: SeqItem[] = []
        seqSteps(s.steps ?? [], st, inner)
        if (inner.length) out.push({ t: "frag", id: id(), kind: "tx", cond: st.t("structure.logic.seq.transaction"), items: inner })
        break
      }
      case "branch": {
        const inner: SeqItem[] = []
        seqSteps(s.then ?? [], st, inner)
        if (s.exit) {
          const label = String(s.exit.status ?? s.exit.code ?? s.exit.message ?? "error")
          inner.push(msg(s, "api", st.clientId, "return", label, { dashed: true }))
        }
        const alt: SeqItem[] = []
        if (s.else) seqSteps(s.else, st, alt)
        const cond = s.note?.text ?? s.cond
        if (inner.length || alt.length) out.push({ t: "frag", id: id(), kind: "alt", cond: short(cond, 80), items: inner, ...(alt.length ? { else: alt } : {}) })
        break
      }
      case "respond": out.push(msg(s, "api", st.clientId, "respond", s.statuses.join(" / ") || "—", { dashed: true })); break
      case "throw": out.push(msg(s, "api", st.clientId, "throw", String(s.exit.status ?? s.exit.code ?? "error"), { dashed: true })); break
      case "note": out.push(msg(s, "api", "api", "note", s.text)); break
    }
  }
}

function countMsgs(items: readonly SeqItem[], counts: Record<OwnerStatus, number>): number {
  let n = 0
  for (const it of items) {
    if (it.t === "msg") { if (it.kind !== "return") { n++; counts[it.status]++ } }
    else n += countMsgs(it.items, counts) + (it.else ? countMsgs(it.else, counts) : 0)
  }
  return n
}

const processStatus = (statuses: { status: StructureStatus; inCode: boolean }[]): StructureStatus => {
  if (statuses.length === 0 || statuses.every((s) => !s.inCode)) return "draft"
  if (statuses.some((s) => s.status === "diverged")) return "diverged"
  if (statuses.some((s) => s.status === "in_work") || statuses.some((s) => !s.inCode)) return "in_work"
  return statuses.some((s) => s.status === "found") ? "found" : "live"
}

function headline(counts: Record<OwnerStatus, number>, steps: number, t: Translate): string {
  if (steps === 0) return t("structure.logic.headline.empty")
  if (counts.attention > 0) return t("structure.logic.headline.attention", { count: counts.attention })
  if (counts.planned > 0 && counts.ok === 0) return t("structure.logic.headline.planned", { count: counts.planned })
  if (counts.planned > 0) return t("structure.logic.headline.mixed", { count: steps, planned: counts.planned })
  return t("structure.logic.headline.allOk", { count: steps })
}

export interface ProcessInputs {
  view: Pick<StructureView, "items">
  logic: LogicSnapshot | null
  notes: NotesState | null
  processes: ProcessesState | null
  now?: number
  t?: Translate
}

/** One process (stored or auto) as the swimlane model. */
function viewOfProcess(
  def: { id: string; name: string; summary: string; source: "ai" | "owner" | "auto"; hidden: boolean; endpoints: { ref: string; label?: string }[] },
  inp: ProcessInputs, byKey: Map<string, StructureItemView>, apps: AppNode[],
): ProcessView {
  const t = inp.t ?? keyTranslate
  const nameOf = (key: string) => byKey.get(key)?.name ?? key.replace(/^[a-z]+:/, "")
  const resolvedEndpoints: ProcessView["endpoints"] = []
  const state: SeqState = { t, processId: def.id, flowKey: "", status: "ok", actors: new Map(), n: 0, clientId: "client", nameOf }
  const items: SeqItem[] = []
  const used: { status: StructureStatus; inCode: boolean }[] = []

  // client lanes: one per app that calls any of the endpoints, else a single «Клиент»
  const resolvedKeys = def.endpoints.map((e) => resolveEndpointRef(inp.view, e.ref))
  const laneApps = new Map<string, AppNode>()
  for (const call of inp.logic?.clientCalls ?? []) {
    if (call.endpoint && resolvedKeys.includes(call.endpoint)) {
      const app = apps.find((a) => a.key === call.app)
      if (app && !laneApps.has(app.key)) laneApps.set(app.key, app)
    }
  }
  const lanes: Actor[] = laneApps.size === 0
    ? [{ id: "client", kind: "client", label: t("structure.logic.actor.client") }]
    : [...laneApps.values()].map((a) => ({ id: a.key, kind: "client" as const, label: short(a.name, 60), ref: a.key }))
  for (const l of lanes) state.actors.set(l.id, l)
  state.actors.set("api", { id: "api", kind: "api", label: t("structure.logic.actor.api") })

  def.endpoints.forEach((e, index) => {
    const key = resolvedKeys[index]
    const item = key ? byKey.get(key) : undefined
    if (!key || !item) {
      resolvedEndpoints.push({ key: e.ref, label: e.label ?? e.ref, status: "draft", resolved: false })
      return
    }
    const label = (e.label || item.summary || `${item.method ?? ""} ${item.path ?? ""}`.trim()).trim()
    resolvedEndpoints.push({ key, label, status: item.status, resolved: true })
    used.push({ status: item.status, inCode: item.inCode })
    const fv = buildFlowView(inp.view, inp.logic, inp.notes, key, inp.now)
    state.flowKey = key
    state.status = ownerStatus(item.status)
    const callingApp = (inp.logic?.clientCalls ?? []).find((c) => c.endpoint === key && laneApps.has(c.app))
    state.clientId = callingApp ? callingApp.app : lanes[0]!.id
    const id = idOfKey(`${def.id}|${key}|request`)
    items.push({ t: "msg", id, from: state.clientId, to: "api", kind: "request", label: short(label), confidence: "exact", status: state.status, ref: { flowKey: key, stepId: "" } })
    seqSteps(fv.steps, state, items)
    if (!fv.hasCode && !fv.steps.some((s) => s.kind === "respond")) {
      items.push({ t: "msg", id: idOfKey(`${def.id}|${key}|reply`), from: "api", to: state.clientId, kind: "return", label: "", confidence: "exact", status: state.status, dashed: true })
    }
  })

  const counts: Record<OwnerStatus, number> = { ok: 0, planned: 0, attention: 0 }
  const stepCount = countMsgs(items, counts)
  const status = processStatus(used)
  const actors = [...state.actors.values()].sort((a, b) => actorOrder[a.kind]! - actorOrder[b.kind]!)
  return {
    id: def.id, name: def.name, summary: def.summary, source: def.source, described: def.source !== "auto", status, ownerStatus: ownerStatus(status),
    hidden: def.hidden, stepCount, counts, headline: headline(counts, stepCount, t), actors, items, endpoints: resolvedEndpoints,
  }
}

export function storedToDef(p: StoredProcess) {
  return { id: p.id, name: p.ownerName || p.name, summary: p.summary, source: p.source, hidden: p.hidden === true, endpoints: p.endpoints }
}

/**
 * Stored processes first, then the auto ones: all of them when nothing is stored, otherwise only a «Не вошло в процессы»
 * bucket with the endpoints no stored process holds. Hidden ones are included, flagged.
 */
export function buildProcessViews(inp: ProcessInputs): ProcessView[] {
  const t = inp.t ?? keyTranslate
  const byKey = new Map(inp.view.items.map((i) => [i.key, i]))
  const apps = inp.logic?.apps ?? []
  const stored = inp.processes?.processes ?? []
  const out: ProcessView[] = stored.map((p) => viewOfProcess(storedToDef(p), inp, byKey, apps))
  const autos = autoProcesses(inp.view.items as StructureItemView[], t)
  if (stored.length === 0) {
    for (const a of autos) out.push(viewOfProcess({ id: a.id, name: a.name, summary: "", source: "auto", hidden: false, endpoints: a.endpoints.map((e) => ({ ref: e.key, label: e.label })) }, inp, byKey, apps))
    return out
  }
  const held = new Set<string>()
  for (const p of out) for (const e of p.endpoints) if (e.resolved) held.add(e.key)
  const rest = autos.flatMap((a) => a.endpoints).filter((e) => !held.has(e.key))
  if (rest.length > 0) {
    out.push(viewOfProcess({ id: "auto-rest", name: t("structure.logic.rest"), summary: "", source: "auto", hidden: false, endpoints: rest.map((e) => ({ ref: e.key, label: e.label })) }, inp, byKey, apps))
  }
  return out
}

/** The auto process with this id as a seed for an owner promotion (rename/hide of an auto process). */
export function autoSeed(view: Pick<StructureView, "items">, id: string, t: Translate = keyTranslate): { name: string; summary: string; endpoints: { ref: string; label?: string }[] } | null {
  const a = autoProcesses(view.items as StructureItemView[], t).find((p) => p.id === id)
  return a ? { name: a.name, summary: "", endpoints: a.endpoints.map((e) => ({ ref: e.key, label: e.label })) } : null
}

// ---- the map ----
export function buildMapModel(view: Pick<StructureView, "items" | "units">, logic: LogicSnapshot | null): MapModelWire {
  if (!logic) return { nodes: [], edges: [], apps: [], unmatchedClientCalls: 0, truncated: false }
  const byKey = new Map(view.items.map((i) => [i.key, i]))
  const nodes = new Map(logic.modules.map((m) => [m.key, m]))
  const touch = (key: string) => {
    if (nodes.has(key)) return
    const it = byKey.get(key)
    // a whole own service (unit) is shown as a service node named after it
    if (key.startsWith("unit:")) {
      const unit = (view.units ?? []).find((u) => `unit:${u.key}` === key)
      nodes.set(key, { key, kind: "service", label: short(unit?.name ?? key.slice(5), 160) })
      return
    }
    const rest = parseKey(key).rest
    const kind = key.startsWith("endpoint:") ? "endpoint" : key.startsWith("table:") ? "table" : key.startsWith("service:") ? "service" : key.startsWith("queue:") ? "queue" : null
    if (!kind) return
    nodes.set(key, {
      key, kind, label: short(kind === "endpoint" ? `${it?.method ?? rest.split(" ")[0]} ${it?.path ?? rest.split(" ").slice(1).join(" ")}` : it?.name ?? key.replace(/^[a-z]+:/, ""), 160),
      ...(it?.resource ? { group: it.resource.slice(0, 120) } : {}),
    })
  }
  for (const e of logic.edges) { touch(e.from); touch(e.to) }
  return {
    nodes: [...nodes.values()], edges: logic.edges, apps: logic.apps,
    unmatchedClientCalls: logic.clientCalls.filter((c) => c.endpoint === null).length, truncated: logic.truncated,
  }
}

// ---- the summary on the main view ----
export function attachLogicSummary(
  merged: Omit<StructureView, "enabled">, logic: LogicSnapshot | null, notes: NotesState | null, processes: ProcessesState | null,
): Omit<StructureView, "enabled"> {
  const flowByKey = new Map((logic?.flows ?? []).map((f) => [f.key, f]))
  const notesByFlow = (notes ?? EMPTY_NOTES).flows
  for (const item of merged.items) {
    if (item.kind !== "endpoint") continue
    const flow = flowByKey.get(item.key)
    if (!flow) continue
    let steps = 0
    let described = 0
    const flowNotes = notesByFlow[item.key]
    eachStep(flow.steps, (s) => { steps++; if (flowNotes?.notes[s.id]) described++ })
    described += flowNotes?.extra.length ?? 0
    item.flow = { steps, exits: flow.outcomes.length, described }
  }
  const stored = processes?.processes ?? []
  const autos = stored.length === 0 ? autoProcesses(merged.items).length : 0
  return {
    ...merged,
    logic: {
      hasLogic: logic !== null, flows: logic?.flows.length ?? 0, apps: logic?.apps.length ?? 0,
      processes: stored.length + autos, autoProcesses: stored.length === 0 && autos > 0,
    },
  }
}

export { slug }
