/**
 * Structure feature, storage half: everything lives in the profile's key/value store (no tables), like the goal board.
 * The plan layer (not-yet-built intent and its approval), the code snapshots (derived data), the items agents
 * reported, the in-work claims and the per-project toggle. Every function takes the kv handle as the last parameter
 * so tests can pass an in-memory one.
 */
import { get as kvGet, getJson, remove, setJson, type KvSqlite } from "../db/kv"
import { BRANCH_SOURCE_PREFIX, isBranchSource } from "../../../shared/project-branches"
import {
  claimsStateSchema,
  codeSnapshotSchema,
  extraStepSchema,
  idOfKey,
  linkKey,
  logicSnapshotSchema,
  LOGIC_LIMITS,
  notesStateSchema,
  processesStateSchema,
  reportedStateSchema,
  resolveRef,
  slug,
  STRUCTURE_LIMITS,
  structurePlanSchema,
  keyOfNode,
  type ClaimsState,
  type CodeSnapshot,
  type ExtraStepInput,
  type FlowStep,
  type LogicSnapshot,
  type NotesState,
  type ProcessesState,
  type StoredProcess,
  type PlanLinkInput,
  type PlanNodeInput,
  type PlanUnitInput,
  type Unit,
  type ReportedState,
  type StoredPlanLink,
  type StoredPlanNode,
  type StructureKind,
  type StructurePlan,
} from "../../../shared/structure"

export const structureKeys = {
  mode: (projectId: string) => `structure.mode.v1:${projectId}`,
  plan: (projectId: string) => `structure.plan.v1:${projectId}`,
  code: (projectId: string, source: string) => `structure.code.v1:${projectId}:${source}`,
  codeIndex: (projectId: string) => `structure.codeindex.v1:${projectId}`,
  reported: (projectId: string) => `structure.reported.v1:${projectId}`,
  claims: (projectId: string) => `structure.claims.v1:${projectId}`,
  logic: (projectId: string, source: string) => `structure.logic.v1:${projectId}:${source}`,
  notes: (projectId: string) => `structure.notes.v1:${projectId}`,
  processes: (projectId: string) => `structure.processes.v1:${projectId}`,
}

/** Thrown when a plan operation would exceed a limit; the tool turns it into `{ok:false}`, tRPC into a TRPCError. */
export class StructureLimitError extends Error {
  readonly code = "LIMIT"
}

// ---- toggle ----
export function isStructureEnabled(projectId: string, sqlite?: KvSqlite): boolean {
  try {
    return getJson<{ enabled?: unknown }>(structureKeys.mode(projectId), sqlite)?.enabled === true
  } catch {
    return false
  }
}

export function setStructureEnabled(projectId: string, enabled: boolean, sqlite?: KvSqlite): boolean {
  setJson(structureKeys.mode(projectId), { enabled }, sqlite)
  return enabled
}

// ---- plan ----
export function loadPlan(projectId: string, sqlite?: KvSqlite): StructurePlan | null {
  try {
    const raw = getJson<unknown>(structureKeys.plan(projectId), sqlite)
    if (!raw) return null
    const parsed = structurePlanSchema.safeParse(raw)
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function savePlan(projectId: string, plan: StructurePlan, sqlite?: KvSqlite): void {
  setJson(structureKeys.plan(projectId), plan, sqlite)
}

export interface PlanOpResult {
  rev: number
  added: number
  updated: number
  removed: number
  warnings: string[]
  keys: Record<string, string>
  /** Services the call declared (added or changed); only present when it declared some. */
  units?: number
}

const emptyPlan = (now: number): StructurePlan => ({ v: 1, rev: 0, approvedRev: null, approvedAt: null, nodes: [], links: [], updatedAt: now })

const nodeLabel = (n: { kind: string; name: string; method?: string; path?: string }) =>
  n.kind === "endpoint" ? `${n.method ?? "GET"} ${n.path ?? "/"}` : n.name

/** The nodes of the main code snapshot, as `resolveRef` wants them. */
function codeNodeRefs(projectId: string, sqlite?: KvSqlite) {
  const main = loadSnapshot(projectId, "main", sqlite)
  return (main?.items ?? [])
    .filter((item) => item.kind !== "link")
    .map((item) => ({ key: item.key, kind: item.kind as StructureKind, name: item.name, method: item.method, path: item.path }))
}

export function applyPlanOps(
  projectId: string,
  ops: { nodes?: PlanNodeInput[]; links?: PlanLinkInput[]; units?: PlanUnitInput[]; remove?: string[]; mode: "propose" | "update" },
  sqlite?: KvSqlite,
  now: number = Date.now(),
): PlanOpResult {
  const loaded = loadPlan(projectId, sqlite)
  const plan: StructurePlan = loaded ? structuredClone(loaded) : emptyPlan(now)
  const rev = plan.rev + 1
  const warnings: string[] = []
  const keys: Record<string, string> = {}
  let added = 0
  let updated = 0
  let removed = 0
  let unitsTouched = 0
  const codeUnits = loadSnapshot(projectId, "main", sqlite)?.units ?? []

  // the services the draft declares (source "plan"); a detected service of the same key is not overridden here, the merge prefers it
  for (const input of ops.units ?? []) {
    const key = slug(input.key || input.name)
    if (!key) { warnings.push(`unit "${input.name}" dropped: it has no usable key`); continue }
    const next: Unit = {
      key, name: input.name.trim(), dir: (input.dir ?? "").trim().replace(/^\.\//, "").replace(/\/+$/, ""),
      runtime: input.runtime ?? "other", stacks: input.stacks ?? [], recognised: false, source: "plan",
      ...(input.ports?.length ? { ports: input.ports } : {}), ...(input.dependsOn?.length ? { dependsOn: input.dependsOn.map(slug).filter(Boolean) } : {}),
    }
    const list = (plan.units ??= [])
    const at = list.findIndex((u) => u.key === key)
    if (at < 0) { list.push(next); unitsTouched++ }
    else if (ops.mode === "propose") warnings.push(`propose: unit ${key} already exists; left untouched (use update_plan to change it)`)
    else if (JSON.stringify(list[at]) !== JSON.stringify(next)) { list[at] = next; unitsTouched++ }
  }
  const knownUnits = () => [...new Set([...(plan.units ?? []).map((u) => u.key), ...codeUnits.map((u) => u.key)])]

  // removals first, so an update may re-create a card
  for (const ref of ops.remove ?? []) {
    const refs = plan.nodes.map((n) => ({ key: n.key, kind: n.kind as StructureKind, name: n.name, method: n.method, path: n.path }))
    const key = plan.nodes.some((n) => n.key === ref) || plan.links.some((l) => l.key === ref) ? ref : resolveRef(ref, refs, knownUnits())
    if (!key) {
      warnings.push(`remove: no plan card matches "${ref}"`)
      continue
    }
    const linkBefore = plan.links.length
    if (key.startsWith("link:")) {
      plan.links = plan.links.filter((l) => l.key !== key)
      removed += linkBefore - plan.links.length
      continue
    }
    const nodeBefore = plan.nodes.length
    plan.nodes = plan.nodes.filter((n) => n.key !== key)
    if (plan.nodes.length === nodeBefore) {
      warnings.push(`remove: no plan card matches "${ref}"`)
      continue
    }
    plan.links = plan.links.filter((l) => l.from !== key && l.to !== key)
    removed += nodeBefore - plan.nodes.length
  }

  for (const input of ops.nodes ?? []) {
    const key = keyOfNode(input)
    const unit = input.unit ? slug(input.unit) || null : null
    if (unit && !knownUnits().includes(unit)) {
      // a card names a service nobody declared: keep a stub so the view has a service level for it
      ;(plan.units ??= []).push({ key: unit, name: input.unit!.trim(), dir: "", runtime: "other", stacks: [], recognised: false, source: "plan" })
      unitsTouched++
    }
    keys[nodeLabel(input)] = key
    const index = plan.nodes.findIndex((n) => n.key === key)
    const base: Omit<StoredPlanNode, "rev" | "createdAt" | "updatedAt"> = {
      key, kind: input.kind, name: input.name.trim(),
      ...(input.method ? { method: input.method } : {}),
      ...(input.path !== undefined ? { path: input.path } : {}),
      summary: (input.summary ?? "").trim(),
      ...(input.resource ? { resource: input.resource } : {}),
      ...(input.details ? { details: input.details } : {}),
      ...(input.boundTo ? { boundTo: input.boundTo } : {}),
      ...(unit ? { unit } : {}),
    }
    if (index < 0) {
      plan.nodes.push({ ...base, rev, createdAt: now, updatedAt: now })
      added++
    } else if (ops.mode === "propose") {
      warnings.push(`propose: card ${key} already exists; left untouched (use update_plan to change it)`)
    } else {
      const old = plan.nodes[index]!
      const next: StoredPlanNode = { ...base, rev: old.rev, createdAt: old.createdAt, updatedAt: old.updatedAt }
      if (JSON.stringify(next) !== JSON.stringify(old)) {
        plan.nodes[index] = { ...base, rev, createdAt: old.createdAt, updatedAt: now }
        updated++
      }
    }
  }
  if (plan.nodes.length > STRUCTURE_LIMITS.nodes) throw new StructureLimitError(`plan would have ${plan.nodes.length} cards (max ${STRUCTURE_LIMITS.nodes})`)

  if (ops.links?.length) {
    const refs = [
      ...plan.nodes.map((n) => ({ key: n.key, kind: n.kind as StructureKind, name: n.name, method: n.method, path: n.path })),
      ...codeNodeRefs(projectId, sqlite).filter((c) => !plan.nodes.some((n) => n.key === c.key)),
    ]
    for (const input of ops.links) {
      const from = resolveRef(input.from, refs, knownUnits())
      const to = resolveRef(input.to, refs, knownUnits())
      if (!from || !to) {
        warnings.push(`link ${input.from} ${input.relation} ${input.to} dropped: ${!from ? `"${input.from}"` : `"${input.to}"`} is unknown or ambiguous`)
        continue
      }
      const key = linkKey(from, input.relation, to)
      const index = plan.links.findIndex((l) => l.key === key)
      const summary = (input.summary ?? "").trim()
      if (index < 0) {
        plan.links.push({ key, from, to, relation: input.relation, summary, rev, createdAt: now })
        added++
      } else if (ops.mode === "propose") {
        warnings.push(`propose: link ${key} already exists; left untouched`)
      } else if (plan.links[index]!.summary !== summary) {
        plan.links[index] = { ...plan.links[index]!, summary, rev }
        updated++
      }
    }
  }
  if (plan.links.length > STRUCTURE_LIMITS.links) throw new StructureLimitError(`plan would have ${plan.links.length} links (max ${STRUCTURE_LIMITS.links})`)

  const changed = added + updated + removed + unitsTouched > 0
  const unitsInfo = ops.units?.length ? { units: unitsTouched } : {}
  if (!changed) return { rev: plan.rev, added, updated, removed, warnings, keys, ...unitsInfo }
  plan.rev = rev
  plan.updatedAt = now
  const planBytes = Buffer.byteLength(JSON.stringify(plan), "utf8")
  if (planBytes > STRUCTURE_LIMITS.planBytes) throw new StructureLimitError(`plan would be ${planBytes} bytes (max ${STRUCTURE_LIMITS.planBytes}): shorten summaries or split the plan by service`)
  savePlan(projectId, plan, sqlite)
  return { rev, added, updated, removed, warnings, keys, ...unitsInfo }
}

export function approvePlan(
  projectId: string,
  sqlite?: KvSqlite,
  now: number = Date.now(),
): { approvedRev: number; approvedAt: number; approvedCount: number } | null {
  const plan = loadPlan(projectId, sqlite)
  if (!plan) return null
  const before = plan.approvedRev
  const approvedCount = [...plan.nodes, ...plan.links].filter((c) => before === null || c.rev > before).length
  plan.approvedRev = plan.rev
  plan.approvedAt = now
  savePlan(projectId, plan, sqlite)
  return { approvedRev: plan.rev, approvedAt: now, approvedCount }
}

/** Takes the approval back: every card is «предложено» again. Nothing else changes (no code is touched either way). */
export function unapprovePlan(projectId: string, sqlite?: KvSqlite): { wasApproved: boolean } | null {
  const plan = loadPlan(projectId, sqlite)
  if (!plan) return null
  const wasApproved = plan.approvedRev !== null
  if (wasApproved) savePlan(projectId, { ...plan, approvedRev: null, approvedAt: null }, sqlite)
  return { wasApproved }
}

/** The owner's UI action: drop cards (and the links touching them) from the plan. `approvedRev` is not touched. */
export function discardPlanItems(projectId: string, keys: string[], sqlite?: KvSqlite): number {
  const plan = loadPlan(projectId, sqlite)
  if (!plan || keys.length === 0) return 0
  const drop = new Set(keys)
  const nodes = plan.nodes.filter((n) => !drop.has(n.key))
  const droppedNodes = new Set(plan.nodes.filter((n) => drop.has(n.key)).map((n) => n.key))
  const links = plan.links.filter((l) => !drop.has(l.key) && !droppedNodes.has(l.from) && !droppedNodes.has(l.to))
  const removed = plan.nodes.length - nodes.length + (plan.links.length - links.length)
  if (removed === 0) return 0
  savePlan(projectId, { ...plan, nodes, links }, sqlite)
  return removed
}

// ---- code snapshots ----
export function loadSnapshot(projectId: string, source: string, sqlite?: KvSqlite): CodeSnapshot | null {
  try {
    const raw = getJson<unknown>(structureKeys.code(projectId, source), sqlite)
    if (!raw) return null
    const parsed = codeSnapshotSchema.safeParse(raw)
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

function loadIndex(projectId: string, sqlite?: KvSqlite): string[] {
  const raw = getJson<unknown>(structureKeys.codeIndex(projectId), sqlite)
  return Array.isArray(raw) ? raw.filter((s): s is string => typeof s === "string") : []
}

const sizeOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8")

/** Drop the field lists of the lowest-priority (last) items until the snapshot fits the cap. */
function fitSnapshot(snapshot: CodeSnapshot): CodeSnapshot {
  if (sizeOf(snapshot) <= STRUCTURE_LIMITS.snapshotBytes) return snapshot
  const copy: CodeSnapshot = structuredClone(snapshot)
  copy.truncated = true
  copy.warnings = [...copy.warnings, "snapshot was too large: field lists of some items were dropped"].slice(-50)
  for (let i = copy.items.length - 1; i >= 0 && sizeOf(copy) > STRUCTURE_LIMITS.snapshotBytes; i--) {
    const d = copy.items[i]!.details
    if (!d) continue
    delete d.columns
    for (const input of d.inputs ?? []) delete input.fields
    for (const output of d.outputs ?? []) delete output.fields
  }
  while (copy.items.length > 0 && sizeOf(copy) > STRUCTURE_LIMITS.snapshotBytes) copy.items.pop()
  return copy
}

export function saveSnapshot(projectId: string, snapshot: CodeSnapshot, sqlite?: KvSqlite): void {
  setJson(structureKeys.code(projectId, snapshot.source), fitSnapshot(snapshot), sqlite)
  const index = loadIndex(projectId, sqlite)
  if (!index.includes(snapshot.source)) setJson(structureKeys.codeIndex(projectId), [...index, snapshot.source], sqlite)
}

function loadOverlaysAll(projectId: string, sqlite?: KvSqlite): CodeSnapshot[] {
  return loadIndex(projectId, sqlite)
    // a branch's own snapshot is read for that branch's view; it is not a chat's work in progress
    .filter((source) => source !== "main" && !isBranchSource(source))
    .flatMap((source) => {
      const snap = loadSnapshot(projectId, source, sqlite)
      return snap ? [snap] : []
    })
    .sort((a, b) => b.extractedAt - a.extractedAt || a.source.localeCompare(b.source))
}

/** Overlays that are young enough and among the newest `overlays`. */
export function listOverlays(projectId: string, now: number, sqlite?: KvSqlite): CodeSnapshot[] {
  return loadOverlaysAll(projectId, sqlite)
    .filter((s) => now - s.extractedAt <= STRUCTURE_LIMITS.overlayMaxAgeMs)
    .slice(0, STRUCTURE_LIMITS.overlays)
}

/** Remove overlays that are too old, beyond the newest `overlays`, or whose worktree directory is gone. */
export function pruneOverlays(projectId: string, now: number, exists: (root: string) => boolean, sqlite?: KvSqlite): number {
  const all = loadOverlaysAll(projectId, sqlite)
  const keep = new Set<string>()
  for (const s of all) {
    if (now - s.extractedAt > STRUCTURE_LIMITS.overlayMaxAgeMs) continue
    let ok = false
    try { ok = exists(s.root) } catch { ok = false }
    if (ok && keep.size < STRUCTURE_LIMITS.overlays) keep.add(s.source)
  }
  let dropped = 0
  for (const s of all) {
    if (keep.has(s.source)) continue
    remove(structureKeys.code(projectId, s.source), sqlite)
    remove(structureKeys.logic(projectId, s.source), sqlite)
    dropped++
  }
  // branch snapshots: kept while their folder exists, the newest few
  const branchKeep = new Set<string>()
  const branchSnaps = loadIndex(projectId, sqlite).filter(isBranchSource).flatMap((source) => { const snap = loadSnapshot(projectId, source, sqlite); return snap ? [snap] : [] }).sort((a, b) => b.extractedAt - a.extractedAt)
  for (const s of branchSnaps) {
    let ok = false
    try { ok = exists(s.root) } catch { ok = false }
    if (ok && branchKeep.size < STRUCTURE_LIMITS.branchSnapshots) branchKeep.add(s.source)
  }
  for (const s of branchSnaps) {
    if (branchKeep.has(s.source)) continue
    remove(structureKeys.code(projectId, s.source), sqlite)
    remove(structureKeys.logic(projectId, s.source), sqlite)
    dropped++
  }
  const index = loadIndex(projectId, sqlite).filter((source) => source === "main" || keep.has(source) || branchKeep.has(source))
  setJson(structureKeys.codeIndex(projectId), index, sqlite)
  return dropped
}

/** Forget a branch's snapshot (its worktree was removed). */
export function removeBranchSnapshot(projectId: string, branchId: string, sqlite?: KvSqlite): void {
  const source = `${BRANCH_SOURCE_PREFIX}${branchId}`
  remove(structureKeys.code(projectId, source), sqlite)
  remove(structureKeys.logic(projectId, source), sqlite)
  const index = loadIndex(projectId, sqlite)
  if (index.includes(source)) setJson(structureKeys.codeIndex(projectId), index.filter((s) => s !== source), sqlite)
}

// ---- reported items ----
export function loadReported(projectId: string, sqlite?: KvSqlite): ReportedState | null {
  try {
    const raw = getJson<unknown>(structureKeys.reported(projectId), sqlite)
    if (!raw) return null
    const parsed = reportedStateSchema.safeParse(raw)
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function saveReported(projectId: string, reported: ReportedState, sqlite?: KvSqlite): void {
  setJson(structureKeys.reported(projectId), reported, sqlite)
}

// ---- claims ----
export function loadClaims(projectId: string, sqlite?: KvSqlite): ClaimsState {
  try {
    const raw = getJson<unknown>(structureKeys.claims(projectId), sqlite)
    const parsed = raw ? claimsStateSchema.safeParse(raw) : null
    if (parsed?.success) return parsed.data
  } catch { /* fall through */ }
  return { v: 1, claims: [] }
}

export function claimKeys(projectId: string, chatId: string, keys: string[], note: string | undefined, now: number, sqlite?: KvSqlite): number {
  const state = loadClaims(projectId, sqlite)
  const live = state.claims.filter((c) => now - c.at < STRUCTURE_LIMITS.claimTtlMs)
  let count = 0
  for (const key of keys) {
    const index = live.findIndex((c) => c.key === key && c.chatId === chatId)
    const claim = { key, chatId, at: now, ...(note ? { note } : {}) }
    if (index < 0) live.push(claim)
    else live[index] = claim
    count++
  }
  setJson(structureKeys.claims(projectId), { v: 1, claims: live.slice(-500) } satisfies ClaimsState, sqlite)
  return count
}

export function releaseKeys(projectId: string, chatId: string, keys: string[] | "all", sqlite?: KvSqlite): number {
  const state = loadClaims(projectId, sqlite)
  const left = state.claims.filter((c) => !(c.chatId === chatId && (keys === "all" || keys.includes(c.key))))
  const released = state.claims.length - left.length
  if (released > 0) setJson(structureKeys.claims(projectId), { v: 1, claims: left } satisfies ClaimsState, sqlite)
  return released
}

/** Claims younger than the TTL whose chat is still working. */
export function activeClaims(projectId: string, now: number, isChatActive: (chatId: string) => boolean, sqlite?: KvSqlite): ClaimsState {
  const state = loadClaims(projectId, sqlite)
  return {
    v: 1,
    claims: state.claims.filter((c) => {
      if (now - c.at >= STRUCTURE_LIMITS.claimTtlMs) return false
      try { return isChatActive(c.chatId) } catch { return false }
    }),
  }
}



// ======================================================================================================
// Stage 2: logic snapshots, agent notes, processes
// ======================================================================================================

// ---- logic snapshot (derived data, same source keys as the code snapshot) ----
const LOGIC_CACHE_MAX = 4
const logicCache = new Map<string, { raw: string; value: LogicSnapshot | null }>()

/** Parsed and validated, with a one-entry-per-key cache: the 3 s poll must not re-parse megabytes every time. */
export function loadLogic(projectId: string, source: string, sqlite?: KvSqlite): LogicSnapshot | null {
  try {
    const key = structureKeys.logic(projectId, source)
    const raw = kvGet(key, sqlite)
    if (!raw) { logicCache.delete(key); return null }
    const hit = logicCache.get(key)
    if (hit && hit.raw === raw) { logicCache.delete(key); logicCache.set(key, hit); return hit.value }
    const parsed = logicSnapshotSchema.safeParse(JSON.parse(raw))
    const value = parsed.success ? parsed.data : null
    // the snapshot is megabytes: keep the newest few only (LRU), never clear-all-and-regrow
    logicCache.delete(key)
    logicCache.set(key, { raw, value })
    while (logicCache.size > LOGIC_CACHE_MAX) logicCache.delete(logicCache.keys().next().value as string)
    return value
  } catch {
    return null
  }
}

/** Drops nested call steps below `depth` (depth 0 = top level list) to shrink a flow. */
function pruneCalls(steps: FlowStep[], depth: number, maxDepth: number): FlowStep[] {
  return steps.map((s) => {
    if (s.kind === "call") return depth >= maxDepth ? { ...s, steps: [], truncated: true } : { ...s, steps: pruneCalls(s.steps, depth + 1, maxDepth) }
    if (s.kind === "tx") return { ...s, steps: pruneCalls(s.steps, depth, maxDepth) }
    if (s.kind === "branch") return { ...s, then: pruneCalls(s.then, depth, maxDepth), ...(s.else ? { else: pruneCalls(s.else, depth, maxDepth) } : {}) }
    return s
  })
}

/** Fits the snapshot under `flowsBytes`: call steps below depth 2 go first (last flows first), then whole flows. */
export function fitLogic(logic: LogicSnapshot): LogicSnapshot {
  let total = sizeOf(logic)
  if (total <= LOGIC_LIMITS.flowsBytes) return logic
  const copy: LogicSnapshot = { ...logic, flows: [...logic.flows], truncated: true, warnings: [...logic.warnings, "logic snapshot was too large: some flows were shortened or dropped"].slice(-50) }
  // sizes are tracked incrementally: serialising the whole snapshot per flow would be quadratic
  const sizes = copy.flows.map((f) => sizeOf(f) + 1)
  for (let i = copy.flows.length - 1; i >= 0 && total > LOGIC_LIMITS.flowsBytes; i--) {
    const pruned = { ...copy.flows[i]!, truncated: true, steps: pruneCalls(copy.flows[i]!.steps, 0, 2) }
    const size = sizeOf(pruned) + 1
    total += size - sizes[i]!
    sizes[i] = size
    copy.flows[i] = pruned
  }
  while (copy.flows.length > 0 && total > LOGIC_LIMITS.flowsBytes) {
    copy.flows.pop()
    total -= sizes.pop()!
  }
  return copy
}

export function saveLogic(projectId: string, logic: LogicSnapshot, sqlite?: KvSqlite): void {
  setJson(structureKeys.logic(projectId, logic.source), fitLogic(logic), sqlite)
}

// ---- notes (agent sentences per step, extra steps) ----
const emptyNotes = (now: number): NotesState => ({ v: 1, flows: {}, updatedAt: now })

export function loadNotes(projectId: string, sqlite?: KvSqlite): NotesState {
  try {
    const raw = getJson<unknown>(structureKeys.notes(projectId), sqlite)
    const parsed = raw ? notesStateSchema.safeParse(raw) : null
    if (parsed?.success) return parsed.data
  } catch { /* fall through */ }
  return emptyNotes(0)
}

export interface NotesOps {
  flowKey: string
  notes?: { stepId: string; text: string }[]
  extra?: ExtraStepInput[]
  /** Step ids or extra step ids to forget. */
  remove?: string[]
}

export interface NotesResult { notes: number; extra: number; removed: number }

/** The id of an agent-added step: stable for the same content, so repeating a call replaces instead of duplicating. */
export const extraStepId = (flowKey: string, e: { after: string | null; kind: string; text: string }) => idOfKey(`${flowKey}|extra|${e.after ?? ""}|${e.kind}|${e.text}`)

export function applyNotes(projectId: string, ops: NotesOps, now: number, sqlite?: KvSqlite): NotesResult {
  const state = structuredClone(loadNotes(projectId, sqlite))
  const flow = state.flows[ops.flowKey] ?? { notes: {}, extra: [] }
  let notes = 0
  let extra = 0
  let removed = 0
  for (const id of ops.remove ?? []) {
    if (id in flow.notes) { delete flow.notes[id]; removed++ }
    const before = flow.extra.length
    flow.extra = flow.extra.filter((e) => e.id !== id)
    removed += before - flow.extra.length
  }
  for (const n of ops.notes ?? []) {
    flow.notes[n.stepId] = { text: n.text.trim(), at: now }
    notes++
  }
  for (const e of ops.extra ?? []) {
    const parsed = extraStepSchema.safeParse({ id: extraStepId(ops.flowKey, e), ...e, text: e.text.trim() })
    if (!parsed.success) continue
    const index = flow.extra.findIndex((x) => x.id === parsed.data.id)
    if (index < 0) flow.extra.push(parsed.data)
    else flow.extra[index] = parsed.data
    extra++
  }
  if (flow.extra.length > 60) throw new StructureLimitError(`flow "${ops.flowKey}" would have ${flow.extra.length} extra steps (max 60)`)
  if (Object.keys(flow.notes).length === 0 && flow.extra.length === 0) delete state.flows[ops.flowKey]
  else state.flows[ops.flowKey] = flow
  const all = Object.values(state.flows)
  const noteTotal = all.reduce((sum, f) => sum + Object.keys(f.notes).length, 0)
  const extraTotal = all.reduce((sum, f) => sum + f.extra.length, 0)
  if (noteTotal > LOGIC_LIMITS.notes) throw new StructureLimitError(`notes would number ${noteTotal} (max ${LOGIC_LIMITS.notes})`)
  if (extraTotal > LOGIC_LIMITS.extraSteps) throw new StructureLimitError(`extra steps would number ${extraTotal} (max ${LOGIC_LIMITS.extraSteps})`)
  state.updatedAt = now
  setJson(structureKeys.notes(projectId), state, sqlite)
  return { notes, extra, removed }
}

// ---- processes ----
export function loadProcesses(projectId: string, sqlite?: KvSqlite): ProcessesState {
  try {
    const raw = getJson<unknown>(structureKeys.processes(projectId), sqlite)
    const parsed = raw ? processesStateSchema.safeParse(raw) : null
    if (parsed?.success) return parsed.data
  } catch { /* fall through */ }
  return { v: 1, processes: [], updatedAt: 0 }
}

function saveProcesses(projectId: string, state: ProcessesState, sqlite?: KvSqlite): void {
  if (state.processes.length > LOGIC_LIMITS.processes) throw new StructureLimitError(`there would be ${state.processes.length} processes (max ${LOGIC_LIMITS.processes})`)
  setJson(structureKeys.processes(projectId), state, sqlite)
}

export interface ProcessUpsert {
  id: string
  name: string
  summary?: string
  /** Already resolved endpoint references (canonical keys). */
  endpoints: { ref: string; label?: string }[]
}

/**
 * The agent's upsert. An owner-created process keeps its name (only summary and endpoints change); `ownerName` and
 * `hidden` always survive an agent update.
 */
export function upsertProcess(projectId: string, input: ProcessUpsert, source: "ai" | "owner", now: number, sqlite?: KvSqlite): { created: boolean; process: StoredProcess } {
  const state = structuredClone(loadProcesses(projectId, sqlite))
  const index = state.processes.findIndex((p) => p.id === input.id)
  const old = index >= 0 ? state.processes[index]! : null
  const next: StoredProcess = {
    id: input.id, name: old && old.source === "owner" && source === "ai" ? old.name : input.name,
    summary: (input.summary ?? old?.summary ?? "").trim(), source: old ? (old.source === "owner" ? "owner" : source) : source,
    endpoints: input.endpoints.slice(0, LOGIC_LIMITS.processEndpoints),
    ...(old?.ownerName ? { ownerName: old.ownerName } : {}), ...(old?.hidden ? { hidden: true } : {}),
    rev: (old?.rev ?? 0) + 1, updatedAt: now,
  }
  if (index >= 0) state.processes[index] = next
  else state.processes.push(next)
  state.updatedAt = now
  saveProcesses(projectId, state, sqlite)
  return { created: !old, process: next }
}

/** Agent removal: an owner-sourced process cannot be removed by an agent (returns "owner"). */
export function removeProcess(projectId: string, id: string, by: "agent" | "owner", now: number, sqlite?: KvSqlite): "removed" | "missing" | "owner" {
  const state = structuredClone(loadProcesses(projectId, sqlite))
  const old = state.processes.find((p) => p.id === id)
  if (!old) return "missing"
  if (by === "agent" && (old.source === "owner" || old.ownerName)) return "owner"
  state.processes = state.processes.filter((p) => p.id !== id)
  state.updatedAt = now
  saveProcesses(projectId, state, sqlite)
  return "removed"
}

/**
 * The owner edits a process (rename sets `ownerName`, hide sets `hidden`). An auto process has no stored row: the
 * caller passes it as `seed` and it is promoted into a stored `owner` process first. False when neither exists.
 */
export function ownerEditProcess(
  projectId: string, id: string, patch: { ownerName?: string; hidden?: boolean }, seed: { name: string; summary: string; endpoints: { ref: string; label?: string }[] } | null, now: number, sqlite?: KvSqlite,
): boolean {
  const state = structuredClone(loadProcesses(projectId, sqlite))
  let index = state.processes.findIndex((p) => p.id === id)
  if (index < 0) {
    if (!seed) return false
    state.processes.push({ id, name: seed.name.slice(0, 80), summary: seed.summary.slice(0, 240), source: "owner", endpoints: seed.endpoints.slice(0, LOGIC_LIMITS.processEndpoints), rev: 1, updatedAt: now })
    index = state.processes.length - 1
  }
  const old = state.processes[index]!
  state.processes[index] = {
    ...old,
    ...(patch.ownerName !== undefined ? { ownerName: patch.ownerName.trim().slice(0, 80) } : {}),
    ...(patch.hidden !== undefined ? { hidden: patch.hidden || undefined } : {}),
    rev: old.rev + 1, updatedAt: now,
  }
  if (state.processes[index]!.hidden === undefined) delete (state.processes[index] as { hidden?: boolean }).hidden
  state.updatedAt = now
  saveProcesses(projectId, state, sqlite)
  return true
}

export type { StoredPlanLink }
