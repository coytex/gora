/** The merged view of a project's structure: loads the layers from the kv store and merges them. */
import type { KvSqlite } from "../db/kv"
import {
  STRUCTURE_STATUSES, ownerStatus,
  type CodeSnapshot, type FlowView, type MapModelWire, type ProcessView, type StructureStatus, type StructureView,
} from "../../../shared/structure"
import goldenFlows from "./__fixtures__/logic-golden/flows.json"
import goldenMap from "./__fixtures__/logic-golden/map.json"
import goldenProcesses from "./__fixtures__/logic-golden/processes.json"
import { tm } from "../i18n"
import { TERMINAL_TASK_STATUSES } from "../project-orchestrator/types"
import { getTaskByChat } from "../project-orchestrator/repository"
import { activeClaims, isStructureEnabled, listOverlays, loadLogic, loadNotes, loadPlan, loadProcesses, loadReported, loadSnapshot } from "./kv-store"
import { loadGroups } from "./groups"
import { mergeStructure } from "./merge"
import { branchSource } from "../../../shared/project-branches"
import { branchStamp, memoized, structureStamp } from "./view-cache"
import { attachLogicSummary, buildFlowView, buildMapModel, buildProcessViews } from "./merge-logic"

export interface ViewDeps {
  sqlite?: KvSqlite
  isChatActive?: (chatId: string) => boolean
}

/**
 * What the «Составить набросок» request asks the agent for: "plan" drafts a structure before code exists (propose_plan);
 * "describe" reports the backend that is already in the code but that the extractor could not read (report_code_items).
 * Existing code is not a plan.
 */
export type DraftMode = "plan" | "describe"
export function draftModeOf(snapshot: Pick<CodeSnapshot, "filesScanned" | "stacks" | "items" | "seen" | "units"> | null): DraftMode {
  if (!snapshot) return "plan"
  const hasCode = snapshot.filesScanned > 0 || (snapshot.seen?.length ?? 0) > 0 || (snapshot.units?.length ?? 0) > 0
  return hasCode && (snapshot.stacks.length === 0 || snapshot.items.length === 0) ? "describe" : "plan"
}

export function emptyStructureView(enabled: boolean): StructureView {
  const counts = Object.fromEntries(STRUCTURE_STATUSES.map((s) => [s, 0])) as Record<StructureStatus, number>
  return {
    enabled,
    plan: { exists: false, rev: 0, approvedRev: null, approvedAt: null, pendingCount: 0 },
    code: { hasSnapshot: false, extractedAt: null, stale: true, stacks: [], exact: false, truncated: false, warnings: [] },
    counts, resources: [], items: [],
    logic: { hasLogic: false, flows: 0, apps: 0, processes: 0, autoProcesses: false },
  }
}

/** A chat with no task (the orchestrator itself) counts as inactive: its claims live only until the TTL. */
export function defaultIsChatActive(chatId: string): boolean {
  try {
    const task = getTaskByChat(chatId)
    return !!task && !TERMINAL_TASK_STATUSES.includes(task.status)
  } catch {
    return false
  }
}

/** Memoized by `structureStamp` unless the caller pins `now` (tests, tools that want an exact clock). */
export function buildStructureView(projectId: string, now?: number, deps: ViewDeps = {}, branch?: string | null): StructureView {
  const source = branchSource(branch)
  if (now !== undefined) return computeStructureView(projectId, now, deps, source)
  return memoizedFor("view", projectId, sourceArg(source), deps, (t) => computeStructureView(projectId, t, deps, source), source)
}

/** The memo argument of a source: the main snapshot keeps the plain (empty) one. */
const sourceArg = (source: string) => (source === "main" ? "" : source)

/** The stamp covers the stored layers, the locale, the clock bucket and the claims that are active right now. */
function memoizedFor<T>(kind: string, projectId: string, arg: string, deps: ViewDeps, compute: (now: number) => T, source = "main"): T {
  const { sqlite } = deps
  const now = Date.now()
  const stampOf = () => {
    const claims = activeClaims(projectId, now, deps.isChatActive ?? defaultIsChatActive, sqlite).claims.map((c) => `${c.chatId}:${c.key}:${c.at}`).join(",")
    return structureStamp(projectId, now, source === "main" ? claims : `${claims}|${branchStamp(projectId, source, sqlite)}`, sqlite)
  }
  return memoized(kind, projectId, arg, sqlite, stampOf, () => compute(now))
}

function computeStructureView(projectId: string, now: number, deps: ViewDeps, source = "main"): StructureView {
  const { sqlite } = deps
  if (!isStructureEnabled(projectId, sqlite)) return emptyStructureView(false)
  // a branch is read on its own: its code and logic, the project's plan; what chats are changing and what agents reported belong to the main checkout
  const onBranch = source !== "main"
  const merged = mergeStructure({
    plan: loadPlan(projectId, sqlite),
    main: loadSnapshot(projectId, source, sqlite),
    overlays: onBranch ? [] : listOverlays(projectId, now, sqlite),
    reported: onBranch ? null : loadReported(projectId, sqlite),
    claims: onBranch ? null : activeClaims(projectId, now, deps.isChatActive ?? defaultIsChatActive, sqlite),
    groups: loadGroups(projectId, sqlite),
    now,
  })
  const withLogic = attachLogicSummary(merged, loadLogic(projectId, source, sqlite), loadNotes(projectId, sqlite), loadProcesses(projectId, sqlite))
  return { enabled: true, ...withLogic }
}

// ---- stage 2 queries: each goes through the project gate (isStructureEnabled) like `buildStructureView` ----
const underTest = () => process.env.NODE_ENV === "test" && process.env.STRUCTURE_LOGIC_NO_FIXTURE !== "1"
/** Fixture answers (the golden shop data) only under NODE_ENV=test and only while no snapshot exists. */
const fixtureFallback = (projectId: string, sqlite?: KvSqlite) => underTest() && loadLogic(projectId, "main", sqlite) === null

export function emptyFlowView(key: string): FlowView {
  return {
    key, endpointStatus: "found", ownerStatus: ownerStatus("found"), steps: [], outcomes: [],
    stats: { steps: 0, exits: 0, external: 0, tablesRead: 0, tablesWritten: 0, described: 0 },
    hasCode: false, truncated: false, inexact: false, extractedAt: null, stale: true, orphanedNotes: 0,
  }
}

export function buildFlowViewFor(projectId: string, key: string, now?: number, deps: ViewDeps = {}, branch?: string | null): FlowView {
  const source = branchSource(branch)
  if (now !== undefined) return computeFlowView(projectId, key, now, deps, false, source)
  return memoizedFor("flow", projectId, `${sourceArg(source)}|${key}`, deps, (t) => computeFlowView(projectId, key, t, deps, true, source), source)
}

function computeFlowView(projectId: string, key: string, now: number, deps: ViewDeps, shared = false, source = "main"): FlowView {
  const { sqlite } = deps
  if (!isStructureEnabled(projectId, sqlite)) return emptyFlowView(key)
  if (source === "main" && fixtureFallback(projectId, sqlite)) {
    const golden = (goldenFlows as unknown as Record<string, FlowView>)[key]
    if (golden) return golden
  }
  const view = buildStructureView(projectId, shared ? undefined : now, deps, source)
  return buildFlowView(view, loadLogic(projectId, source, sqlite), loadNotes(projectId, sqlite), key, now)
}

export function buildMapFor(projectId: string, deps: ViewDeps = {}, now?: number, branch?: string | null): MapModelWire {
  const source = branchSource(branch)
  if (now !== undefined) return computeMap(projectId, deps, now, false, source)
  return memoizedFor("map", projectId, sourceArg(source), deps, (t) => computeMap(projectId, deps, t, true, source), source)
}

function computeMap(projectId: string, deps: ViewDeps, now: number, shared = false, source = "main"): MapModelWire {
  const { sqlite } = deps
  const empty: MapModelWire = { nodes: [], edges: [], apps: [], unmatchedClientCalls: 0, truncated: false }
  if (!isStructureEnabled(projectId, sqlite)) return empty
  if (source === "main" && fixtureFallback(projectId, sqlite)) return goldenMap as unknown as MapModelWire
  return buildMapModel(buildStructureView(projectId, shared ? undefined : now, deps, source), loadLogic(projectId, source, sqlite))
}

export function buildProcessesFor(projectId: string, includeHidden: boolean, now?: number, deps: ViewDeps = {}, branch?: string | null): ProcessView[] {
  const source = branchSource(branch)
  if (now !== undefined) return computeProcesses(projectId, includeHidden, now, deps, false, source)
  return memoizedFor("processes", projectId, `${sourceArg(source)}|${includeHidden}`, deps, (t) => computeProcesses(projectId, includeHidden, t, deps, true, source), source)
}

function computeProcesses(projectId: string, includeHidden: boolean, now: number, deps: ViewDeps, shared = false, source = "main"): ProcessView[] {
  const { sqlite } = deps
  if (!isStructureEnabled(projectId, sqlite)) return []
  if (source === "main" && fixtureFallback(projectId, sqlite)) return (goldenProcesses as unknown as ProcessView[]).filter((p) => includeHidden || !p.hidden)
  const view = buildStructureView(projectId, shared ? undefined : now, deps, source)
  const all = buildProcessViews({
    view, logic: loadLogic(projectId, source, sqlite), notes: loadNotes(projectId, sqlite), processes: loadProcesses(projectId, sqlite), now, t: tm,
  })
  return all.filter((p) => includeHidden || !p.hidden)
}
