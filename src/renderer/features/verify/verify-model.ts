/** Pure helpers of the «Проверки» view: age text keys, filters, grouping, the yaml snippet of an ad-hoc command. */

export type VerifyRowStatus = "pass" | "fail" | "flaky" | "stale" | "running" | "timeout" | "never"

export interface VerifyRowView {
  id: string
  adhoc: boolean
  defined: boolean
  command: string
  status: VerifyRowStatus
  lastRunAt: number | null
  durationMs: number | null
  runId: string | null
  evidence: string | null
  hits: number
  savedMs: number
  flaky7d: number
  branch: string
  owner: string
  inputCount: number
  history: Array<{ runId: string; status: string; at: number; durationMs: number; branch: string; owner: string }>
  reasonHint: string | null
}

/**
 * Status dot: told apart by shape and tint, not tint alone. never = a hollow ring, stale = solid grey, running pulses in the
 * primary colour; fail and timeout use the vivid red family (bg-destructive is a dim maroon on the dark surface).
 */
export const STATUS_DOT: Record<VerifyRowStatus, string> = {
  pass: "bg-emerald-500",
  fail: "bg-red-500",
  timeout: "bg-red-500",
  flaky: "bg-amber-500",
  stale: "bg-muted-foreground/70",
  running: "bg-primary",
  never: "border border-muted-foreground/60 bg-transparent",
}

export type AgoKey = { key: "now" | "min" | "hour" | "day"; n: number }

export function agoOf(at: number | null, now: number): AgoKey | null {
  if (at === null) return null
  const minutes = Math.max(0, Math.round((now - at) / 60_000))
  if (minutes < 1) return { key: "now", n: 0 }
  if (minutes < 90) return { key: "min", n: minutes }
  const hours = Math.round(minutes / 60)
  if (hours < 36) return { key: "hour", n: hours }
  return { key: "day", n: Math.round(hours / 24) }
}

export type DurationKey = { key: "ms" | "s" | "min"; n: number }

/** A duration as a key and a number: the view words it through i18n («20 с», "20s"). */
export function durationOf(ms: number | null): DurationKey | null {
  if (ms === null) return null
  if (ms < 1000) return { key: "ms", n: ms }
  const s = Math.round(ms / 1000)
  if (s < 90) return { key: "s", n: s }
  return { key: "min", n: Math.round(s / 60) }
}

export function tokensText(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1000) return `${Math.round(n / 1000)}k`
  return String(n)
}

export interface Filters { status: VerifyRowStatus | "all"; branch: string; owner: string | null }

export function filterRows<T extends Pick<VerifyRowView, "status" | "branch" | "owner">>(rows: T[], filters: Filters): T[] {
  return rows.filter((row) =>
    (filters.status === "all" || row.status === filters.status || (filters.status === "fail" && row.status === "timeout")) &&
    (!filters.branch || row.branch === filters.branch || row.branch === "") &&
    (!filters.owner || row.owner === filters.owner))
}

/** Defined checks first (already ordered by status), one-off commands apart. */
export function splitRows<T extends Pick<VerifyRowView, "adhoc">>(rows: T[]): { checks: T[]; adhoc: T[] } {
  return { checks: rows.filter((row) => !row.adhoc), adhoc: rows.filter((row) => row.adhoc) }
}

/** What «В checks.yaml» copies: the command as a check to complete (inputs are the part only the owner of the project knows). */
export function yamlSnippet(row: Pick<VerifyRowView, "id" | "command">): string {
  const id = row.id.replace(/^adhoc:/, "check-")
  const command = /[:#'"]/.test(row.command) ? JSON.stringify(row.command) : row.command
  return `  - id: ${id}\n    command: ${command}\n    inputs: ["**"]   # narrow to what this check reads\n`
}

export function counts(rows: Array<Pick<VerifyRowView, "status" | "adhoc">>): { ok: number; total: number } {
  const own = rows.filter((row) => !row.adhoc)
  return { ok: own.filter((row) => row.status === "pass").length, total: own.length }
}

/** How many own (defined) checks failed or timed out. */
export function failedCount(rows: Array<Pick<VerifyRowView, "status" | "adhoc">>): number {
  return rows.filter((row) => !row.adhoc && (row.status === "fail" || row.status === "timeout")).length
}

/** The saved-time line says nothing before anything was saved. */
export const hasSavings = (stats: { savedMs: number; hitRatePct: number }): boolean => stats.savedMs > 0 || stats.hitRatePct > 0

/** The statuses the rows actually have: a status filter with one choice is hidden. */
export function presentStatuses(rows: Array<Pick<VerifyRowView, "status">>): VerifyRowStatus[] {
  return [...new Set(rows.map((row) => row.status))]
}

/** A history entry shows its branch only when it differs from the row's. */
export const branchShown = (entryBranch: string, rowBranch: string): string => (entryBranch && entryBranch !== rowBranch ? entryBranch : "")
