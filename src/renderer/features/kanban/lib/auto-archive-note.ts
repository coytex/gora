/**
 * The quiet line on top of «Готово»: what the auto-archive just did («Автоархив убрал N чатов») or what it is about to do
 * («Ещё N завершённых уйдут в архив через …»). The news of the last day comes first.
 */
export interface AutoArchiveStatusView {
  days: number | null
  last: { at: number; count: number } | null
  upcoming: { count: number; at: number } | null
  /** Everything auto-archive has archived so far. */
  total?: number
}

export type AutoArchiveNote =
  | { kind: "archived"; count: number }
  | { kind: "total"; count: number }
  | { kind: "upcoming"; count: number; when: { unit: "soon" } | { unit: "hours" | "days"; n: number } }

const HOUR = 3_600_000
const DAY = 24 * HOUR
export const ARCHIVED_NEWS_MS = DAY

export function autoArchiveNote(status: AutoArchiveStatusView | null | undefined, now: number): AutoArchiveNote | null {
  if (!status || status.days === null) return null
  if (status.last && status.last.count > 0 && now - status.last.at < ARCHIVED_NEWS_MS) return { kind: "archived", count: status.last.count }
  if (!status.upcoming || status.upcoming.count <= 0) return status.total && status.total > 0 ? { kind: "total", count: status.total } : null
  const left = status.upcoming.at - now
  const when = left <= HOUR ? ({ unit: "soon" } as const) : left < 2 * DAY ? ({ unit: "hours", n: Math.ceil(left / HOUR) } as const) : ({ unit: "days", n: Math.ceil(left / DAY) } as const)
  return { kind: "upcoming", count: status.upcoming.count, when }
}
