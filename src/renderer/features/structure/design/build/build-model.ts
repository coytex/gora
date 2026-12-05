/**
 * The model of the «Вёрстка» view, pure: no React, no tRPC. The rows join the overview of `design.get` (name, route, check counts)
 * with its `pipeline` (build status, task, shots, notes); the pictures of a screen are grouped by window × theme × state; the
 * buttons' states follow from the status, the pictures and the role; the dry-run plan of «Собрать недостающее» is turned into
 * what the dialog lists. The server decides every fact (status, acceptance, what can be built): this file only arranges them.
 */
import { SCREEN_STATES } from "../../../../../shared/design"
import { belongsTo } from "../../../../../shared/design-checks"
import type { DesignFinding, DesignOverviewScreen } from "../../../../../shared/design-findings"
import {
  SCREEN_BUILD_STATUSES, SHOT_THEMES,
  type AcceptanceState, type BuildPlanView, type PipelineScreenView, type PipelineView, type PlannedBuildTask, type ScreenBuildStatus,
  type ScreenNote, type ShotTheme, type ShotViewport,
} from "../../../../../shared/design-pipeline"

// ---- rows ----
export interface BuildRow {
  key: string
  name: string
  route: string
  app: string
  status: ScreenBuildStatus
  acceptance: AcceptanceState
  acceptedAt?: number
  task?: { id: string; status: string }
  shots: number
  thumbnail?: string
  notes: ScreenNote[]
  notesTotal: number
  blocking: number
  warnings: number
  claimedBy?: string
}

/** A screen the pipeline has no verdict for yet reads «planned» without code and «built» with it, until the next poll. */
export function buildRows(overview: readonly DesignOverviewScreen[], pipeline: Pick<PipelineView, "screens"> | undefined): BuildRow[] {
  const byKey = new Map((pipeline?.screens ?? []).map((p) => [p.key, p] as const))
  return overview.map((s) => {
    const p: PipelineScreenView | undefined = byKey.get(s.key)
    return {
      key: s.key, name: s.name, route: s.route, app: s.app,
      status: p?.status ?? (s.built ? "built" : "planned"),
      acceptance: p?.acceptance ?? "none",
      ...(p?.acceptedAt ? { acceptedAt: p.acceptedAt } : {}),
      ...(p?.task ? { task: p.task } : {}),
      shots: p?.shots ?? 0,
      ...(p?.thumbnail ? { thumbnail: p.thumbnail } : {}),
      notes: p?.notes ?? [], notesTotal: p?.notesTotal ?? 0,
      blocking: s.blocking, warnings: s.warnings,
      ...(s.claimedBy ? { claimedBy: s.claimedBy } : {}),
    }
  })
}

/** The rows of each status, in the order they came in. */
export function groupByStatus(rows: readonly BuildRow[]): Record<ScreenBuildStatus, BuildRow[]> {
  const out = Object.fromEntries(SCREEN_BUILD_STATUSES.map((s) => [s, [] as BuildRow[]])) as Record<ScreenBuildStatus, BuildRow[]>
  for (const row of rows) out[row.status].push(row)
  return out
}

export type BuildFilter = "all" | ScreenBuildStatus
/** The chips over the grid: «all» first, then the statuses that have screens, in the order of the pipeline. */
export function filterOptions(rows: readonly BuildRow[]): { id: BuildFilter; count: number }[] {
  const grouped = groupByStatus(rows)
  return [{ id: "all", count: rows.length }, ...SCREEN_BUILD_STATUSES.filter((s) => grouped[s].length > 0).map((s) => ({ id: s as BuildFilter, count: grouped[s].length }))]
}
export const visibleRows = (rows: readonly BuildRow[], filter: BuildFilter): BuildRow[] => (filter === "all" ? [...rows] : rows.filter((r) => r.status === filter))


// ---- pictures ----
export interface ShotItem { id: string; state: string; viewport: ShotViewport; theme: ShotTheme; url: string; bytes: number; mime: string; at: number }

const stateRank = (state: string): number => {
  const i = (SCREEN_STATES as readonly string[]).indexOf(state)
  return i === -1 ? SCREEN_STATES.length : i
}
const byState = (a: ShotItem, b: ShotItem) => stateRank(a.state) - stateRank(b.state) || (a.state < b.state ? -1 : a.state > b.state ? 1 : 0)

/** Windows as the owner reads them: phone, tablet, laptop (the data calls the last one `desktop`). */
export const VIEWPORT_ORDER: readonly ShotViewport[] = ["phone", "tablet", "desktop"]

export interface ShotThemeGroup { theme: ShotTheme; shots: ShotItem[] }
export interface ShotViewportGroup { viewport: ShotViewport; count: number; themes: ShotThemeGroup[] }

/** window → theme → states (the ready state first, then the rest of the five, then custom ones). Empty groups are not listed. */
export function groupShots(shots: readonly ShotItem[]): ShotViewportGroup[] {
  const out: ShotViewportGroup[] = []
  for (const viewport of VIEWPORT_ORDER) {
    const own = shots.filter((s) => s.viewport === viewport)
    if (own.length === 0) continue
    out.push({
      viewport, count: own.length,
      themes: SHOT_THEMES.map((theme) => ({ theme, shots: own.filter((s) => s.theme === theme).sort(byState) })).filter((g) => g.shots.length > 0),
    })
  }
  return out
}

export interface ShotChoice { viewport: ShotViewport; theme: ShotTheme; state: string }
export const choiceOf = (s: Pick<ShotItem, "viewport" | "theme" | "state">): ShotChoice => ({ viewport: s.viewport, theme: s.theme, state: s.state })

/**
 * The picture a choice stands for. A choice that has no picture falls to the nearest one: the same window and state in the other
 * theme, then the same window, then anything: the viewer never shows an empty frame while the screen has pictures.
 */
export function resolveShot(shots: readonly ShotItem[], want: ShotChoice, priority?: keyof ShotChoice): ShotItem | null {
  // what the owner just switched outweighs the rest: pressing «Тёмная» shows a dark picture even when this state has none in that theme
  const weight = { viewport: 4, state: 2, theme: 1, ...(priority ? { [priority]: 8 } : {}) }
  const rank = (s: ShotItem) => (s.viewport === want.viewport ? 0 : weight.viewport) + (s.state === want.state ? 0 : weight.state) + (s.theme === want.theme ? 0 : weight.theme)
  return [...shots].sort((a, b) => rank(a) - rank(b) || stateRank(a.state) - stateRank(b.state) || b.at - a.at)[0] ?? null
}

export interface ViewerOptions { viewports: ShotViewport[]; themes: ShotTheme[]; states: string[] }
/** What the viewer's switches offer for a choice: the windows the screen has, the themes of this window, the states of this window and theme. */
export function viewerOptions(shots: readonly ShotItem[], current: ShotChoice): ViewerOptions {
  const inWindow = shots.filter((s) => s.viewport === current.viewport)
  const inTheme = inWindow.filter((s) => s.theme === current.theme)
  return {
    viewports: VIEWPORT_ORDER.filter((v) => shots.some((s) => s.viewport === v)),
    themes: SHOT_THEMES.filter((t) => inWindow.some((s) => s.theme === t)),
    states: [...new Set(inTheme.sort(byState).map((s) => s.state))],
  }
}

/** Every picture in the order the viewer's arrows walk: window, theme, state. */
export function walkOrder(shots: readonly ShotItem[]): ShotItem[] {
  return groupShots(shots).flatMap((g) => g.themes.flatMap((t) => t.shots))
}
export function neighbourShot(shots: readonly ShotItem[], currentId: string, step: 1 | -1): ShotItem | null {
  const order = walkOrder(shots)
  const at = order.findIndex((s) => s.id === currentId)
  if (at === -1 || order.length < 2) return null
  return order[(at + step + order.length) % order.length] ?? null
}

/** The pictures the card's strip shows for one window and theme: a thumbnail per state, and how many more there are. */
export function stripShots(group: ShotViewportGroup | undefined, theme: ShotTheme, limit: number): { shown: ShotItem[]; more: number; theme: ShotTheme } {
  if (!group) return { shown: [], more: 0, theme }
  const own = group.themes.find((g) => g.theme === theme) ?? group.themes[0]
  const shots = own?.shots ?? []
  return { shown: shots.slice(0, limit), more: Math.max(0, shots.length - limit), theme: own?.theme ?? theme }
}

// ---- checks ----
export interface RuleCount { rule: string; severity: "block" | "warn" | "hint"; count: number }
export interface ChecksSummary {
  blocking: number
  warn: number
  /** The failing rules of this screen, blocking first, most violations first. */
  rules: RuleCount[]
  /** The listing of findings was cut (the overview keeps the first N): the counts are exact, the rules may be fewer. */
  partial: boolean
}
const SEVERITY_RANK = { block: 0, warn: 1, hint: 2 } as const

export function checksSummary(row: Pick<BuildRow, "key" | "blocking" | "warnings">, findings: readonly DesignFinding[], total?: { block: number; warn: number; hint: number }, cap?: number): ChecksSummary {
  const own = findings.filter((f) => belongsTo(f.where, row.key) && f.severity !== "hint")
  const rules = new Map<string, RuleCount>()
  for (const f of own) {
    const id = `${f.rule}|${f.severity}`
    const entry = rules.get(id)
    if (entry) entry.count++
    else rules.set(id, { rule: f.rule, severity: f.severity, count: 1 })
  }
  const listed = own.filter((f) => f.severity === "block").length
  const listedWarn = own.filter((f) => f.severity === "warn").length
  const cut = cap !== undefined && total !== undefined && total.block + total.warn + total.hint > cap
  return {
    blocking: row.blocking, warn: row.warnings,
    rules: [...rules.values()].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || b.count - a.count || (a.rule < b.rule ? -1 : 1)),
    partial: cut && (listed < row.blocking || listedWarn < row.warnings),
  }
}

// ---- buttons ----
export type AcceptBlock = "not-owner" | "in-progress" | "drifted" | "planned"
export interface AcceptButton {
  /** Which button the card offers: accept, take the acceptance back, or neither. */
  action: "accept" | "unaccept" | "none"
  enabled: boolean
  /** Why it is off, as a key the view translates. */
  reason?: AcceptBlock
  /** The screen has no picture: accepting it needs the owner's explicit «without pictures». */
  needsAck: boolean
}

export function acceptButton(input: { owner: boolean; status: ScreenBuildStatus; shots: number }): AcceptButton {
  const needsAck = input.shots === 0
  if (input.status === "accepted") return { action: "unaccept", enabled: input.owner, ...(input.owner ? {} : { reason: "not-owner" as const }), needsAck }
  if (input.status === "built") return { action: "accept", enabled: input.owner, ...(input.owner ? {} : { reason: "not-owner" as const }), needsAck }
  const reason: AcceptBlock = input.status === "in_progress" ? "in-progress" : input.status === "drifted" ? "drifted" : "planned"
  return { action: "accept", enabled: false, reason, needsAck }
}

export interface BuildMissingButton { enabled: boolean; reason?: "not-owner" | "nothing" | "busy" }
/** «Собрать недостающее» is the owner's; it has something to do while an approved screen has no code (the server's `buildable`). */
export function buildMissingButton(input: { owner: boolean; buildable: number; busy: boolean }): BuildMissingButton {
  if (!input.owner) return { enabled: false, reason: "not-owner" }
  if (input.busy) return { enabled: false, reason: "busy" }
  if (input.buildable === 0) return { enabled: true, reason: "nothing" }
  return { enabled: true }
}

// ---- the dry-run plan ----
export interface PlanTaskLine {
  key: string
  kind: PlannedBuildTask["kind"]
  title: string
  screen?: string
  section?: string
  /** Titles of the tasks it waits for (a key that is not in the plan reads as its key). */
  waitsFor: string[]
  /** Set once created: the task's id. */
  taskId?: string
  created?: boolean
  error?: string
}
export interface PlanView {
  blocked?: BuildPlanView["blocked"]
  warnings: string[]
  /** The base task first, then the server tasks, then the screens: the order they will be built. */
  tasks: PlanTaskLine[]
  skipped: BuildPlanView["skipped"]
  /** Skipped screens grouped by the server's reason code. */
  skippedByCode: { code: BuildPlanView["skipped"][number]["code"]; items: BuildPlanView["skipped"] }[]
  deferred: number
  counts: BuildPlanView["counts"]
  /** Something can be created: not blocked and at least one task. */
  canCreate: boolean
}

const KIND_ORDER: Record<PlannedBuildTask["kind"], number> = { base: 0, server: 1, screen: 2 }

export function planView(plan: BuildPlanView): PlanView {
  const titleOf = new Map(plan.tasks.map((t) => [t.key, t.title] as const))
  const tasks = [...plan.tasks].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]).map((t): PlanTaskLine => ({
    key: t.key, kind: t.kind, title: t.title,
    ...(t.screen ? { screen: t.screen } : {}), ...(t.section ? { section: t.section } : {}),
    waitsFor: t.dependsOn.map((k) => titleOf.get(k) ?? k),
    ...(t.taskId ? { taskId: t.taskId } : {}), ...(t.created !== undefined ? { created: t.created } : {}), ...(t.error ? { error: t.error } : {}),
  }))
  const codes: BuildPlanView["skipped"][number]["code"][] = []
  for (const s of plan.skipped) if (!codes.includes(s.code)) codes.push(s.code)
  return {
    ...(plan.blocked ? { blocked: plan.blocked } : {}),
    warnings: plan.warnings, tasks, skipped: plan.skipped,
    skippedByCode: codes.map((code) => ({ code, items: plan.skipped.filter((s) => s.code === code) })),
    deferred: plan.deferred, counts: plan.counts,
    canCreate: !plan.blocked && tasks.length > 0,
  }
}

/** The screen's name from its key (`screen:web/orders.list` → `orders.list`) for a place that has no row. */
export const shortScreenName = (key: string): string => key.replace(/^screen:[^/]*\//, "").replace(/^screen:/, "")

/** A task that is being worked on (the server's RUNNING_TASK_STATUSES): a card then shows the link to its chat. */
export const isRunning = (status: string): boolean => status === "running" || status === "needs_input" || status === "stalled"
