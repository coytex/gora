/**
 * The status bar under the window's panels: what it shows and how it reads.
 * Pure data and formatting, shared by the server (`system.status`) and the
 * renderer (features/status-bar); every visible string comes from the
 * language packs through the caller's translator.
 */
import { intlLocale, type Locale, type Translate } from "./i18n"
import { clampPercent, creditsUsedPercent, isWindowCurrent, type LimitFamily, type LimitNote, type LimitsOverview, type LimitWindow, type ProviderLimits } from "./usage-limits"

// ---------------------------------------------------------------- system.status

/** One cheap answer for the right side of the bar. Counts and names only, no secrets. */
export interface SystemStatus {
  /** Epoch ms of the answer. */
  at: number
  /** The runtime process (the headless server, or the desktop's own process on a local profile). */
  memory: { heapUsed: number; heapLimit: number; rss: number }
  /** Seconds since the process started. */
  uptimeSec: number
  /** Active (accepted or running) runs; `subagents` of them are helpers of another run. */
  runs: { active: number; subagents: number }
  /** Alive terminal sessions. */
  terminals: number
  /** MCP servers from the last discovery (never probed for the bar); null before the first one. */
  mcp: { connected: string[]; total: number; checkedAt: number } | null
  /** Settings → Серверы; null for a caller that may not see them. */
  servers: { total: number; reachable: number; names: string[] } | null
  /**
   * The runtime's pid budget (the container's cgroup counts threads too: at the limit nothing can fork) and what the
   * agent-process janitor saw. `pids` is null without a cgroup file (a Mac). Absent from an older server.
   */
  processes?: {
    pids: { current: number; max: number | null; share: number | null } | null
    agent: { groups: number; devServers: number; threads: number }
    lastEviction: { at: number; reason: string; port: number | null; cmd: string } | null
  }
}

/** Share of the pid budget above which the item turns amber (the janitor starts evicting at 80 %). */
export const PIDS_WARN_SHARE = 0.65
export const PIDS_CRITICAL_SHARE = 0.8

export function pidsTone(pids: { share: number | null } | null | undefined): StatusTone {
  if (!pids || pids.share === null) return "neutral"
  return pids.share >= PIDS_CRITICAL_SHARE ? "critical" : pids.share >= PIDS_WARN_SHARE ? "warning" : "neutral"
}

/** Share of V8's heap limit above which the memory item turns amber (the heap watchdog warns at the same share). */
export const MEMORY_WARN_SHARE = 0.75

export type StatusTone = "neutral" | "warning" | "critical"

export function memoryTone(memory: Pick<SystemStatus["memory"], "heapUsed" | "heapLimit">): StatusTone {
  if (!(memory.heapLimit > 0)) return "neutral"
  return memory.heapUsed / memory.heapLimit > MEMORY_WARN_SHARE ? "warning" : "neutral"
}

const MB = 1024 * 1024
const GB = 1024 * MB

/** «1,2 ГБ», «850 МБ»: one decimal for gigabytes, whole megabytes. */
export function formatMemory(bytes: number, options: { t: Translate; locale: Locale }): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0
  if (safe >= GB) {
    const value = new Intl.NumberFormat(intlLocale(options.locale), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(safe / GB)
    return options.t("shell.statusBar.units.gb", { value })
  }
  return options.t("shell.statusBar.units.mb", { value: String(Math.round(safe / MB)) })
}

// ---------------------------------------------------------------- limits

/** Amber from 80 %, red at 100 % (or while the provider refuses requests). Everything below is neutral. */
export function statusLimitTone(percent: number | null | undefined): StatusTone {
  if (percent == null) return "neutral"
  if (percent >= 100) return "critical"
  if (percent >= 80) return "warning"
  return "neutral"
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** «48м», «2ч 48м», «4д 6ч», «<1м»: the two largest units, short. */
export function formatCompactDuration(ms: number, t: Translate): string {
  if (ms < MINUTE) return t("shell.statusBar.duration.lessThanMinute")
  const days = Math.floor(ms / DAY)
  const hours = Math.floor((ms % DAY) / HOUR)
  const minutes = Math.floor((ms % HOUR) / MINUTE)
  if (days > 0) return hours > 0 ? t("shell.statusBar.duration.daysHours", { days, hours }) : t("shell.statusBar.duration.days", { days })
  if (hours > 0) return minutes > 0 ? t("shell.statusBar.duration.hoursMinutes", { hours, minutes }) : t("shell.statusBar.duration.hours", { hours })
  return t("shell.statusBar.duration.minutes", { minutes })
}

/** What stands in place of a percent the provider did not report. */
export const UNKNOWN_PERCENT = "—"

/** One window of a provider as the bar prints it: «42% 2ч 48м». */
export interface StatusLimitSegment {
  /** The window's id, or "credits" / "blocked". */
  id: string
  /** 0..100; null when only the reset time is known. */
  percent: number | null
  resetsAt: number | null
  tone: StatusTone
}

export interface StatusLimitItem {
  key: string
  family: LimitFamily
  label: string
  /** The short window first, then the long one. */
  segments: StatusLimitSegment[]
  /** The most constraining window, for the mini bar; null when no percent is known. */
  barPercent: number | null
  tone: StatusTone
  /** The provider refuses requests right now. */
  blocked: boolean
  /** The windows are known but none carries a percent. */
  percentUnknown: boolean
  note: LimitNote | null
}

const percentOf = (window: LimitWindow): number | null => (window.exhausted ? 100 : window.usedPercent == null ? null : clampPercent(window.usedPercent))

/** The provider-wide window of a group: an unscoped one before a model bucket, then the tightest, then the one resetting first. */
function pick(windows: LimitWindow[]): LimitWindow | null {
  let best: LimitWindow | null = null
  for (const window of windows) {
    if (!best) { best = window; continue }
    const scoped = Number(Boolean(window.scope)) - Number(Boolean(best.scope))
    if (scoped !== 0) { if (scoped < 0) best = window; continue }
    const a = percentOf(window) ?? -1
    const b = percentOf(best) ?? -1
    if (a > b || (a === b && (window.resetsAt ?? Infinity) < (best.resetsAt ?? Infinity))) best = window
  }
  return best
}

const segmentOf = (window: LimitWindow): StatusLimitSegment => {
  const percent = percentOf(window)
  return { id: window.id, percent, resetsAt: window.resetsAt, tone: statusLimitTone(percent) }
}

/**
 * The bar's entry for one provider, or null when it has nothing to show (a
 * local model, no window, no credit cap). The short window (hours, a day)
 * comes first, the long one (week, month) second.
 */
export function statusLimitItem(limits: ProviderLimits, now: number): StatusLimitItem | null {
  if (limits.family === "local") return null
  const windows = limits.windows.filter((window) => isWindowCurrent(window, now) && (percentOf(window) != null || window.resetsAt != null))
  const short = pick(windows.filter((window) => window.kind === "session" || window.kind === "day"))
  const long = pick(windows.filter((window) => window.kind === "week" || window.kind === "month"))
  let chosen = [short, long].filter((window): window is LimitWindow => window != null)
  if (chosen.length === 0) chosen = windows.slice(0, 2)
  const segments = chosen.map(segmentOf)
  const credit = creditsUsedPercent(limits.credits)
  if (segments.length === 0 && credit != null) segments.push({ id: "credits", percent: credit, resetsAt: null, tone: statusLimitTone(credit) })
  const blocked = limits.blockedUntil != null && (limits.blockedUntil === 0 || limits.blockedUntil > now)
  if (segments.length === 0 && blocked) segments.push({ id: "blocked", percent: 100, resetsAt: limits.blockedUntil || null, tone: "critical" })
  if (segments.length === 0) return null
  const known = segments.map((segment) => segment.percent).filter((percent): percent is number => percent != null)
  const barPercent = blocked ? 100 : known.length ? Math.max(...known) : null
  return {
    key: limits.key,
    family: limits.family,
    label: limits.label,
    segments,
    barPercent,
    tone: blocked ? "critical" : statusLimitTone(barPercent),
    blocked,
    percentUnknown: known.length === 0,
    note: limits.note,
  }
}

/** Every provider with something to show, in the service's order. A Claude account that no provider runs on is left out. */
export function statusLimitItems(overview: LimitsOverview | null | undefined, now: number): StatusLimitItem[] {
  if (!overview) return []
  const items: StatusLimitItem[] = []
  for (const limits of overview.providers) {
    if (limits.family === "claude" && limits.providerIds.length === 0) continue
    const item = statusLimitItem(limits, now)
    if (item) items.push(item)
  }
  return items
}

/** «42% 2ч 48м»; «— 2ч 48м» when the percent is unknown; «42%» without a reset time. */
export function formatStatusSegment(segment: Pick<StatusLimitSegment, "percent" | "resetsAt">, now: number, t: Translate): string {
  const percent = segment.percent == null ? UNKNOWN_PERCENT : `${Math.round(segment.percent)}%`
  if (segment.resetsAt == null || segment.resetsAt <= now) return percent
  return `${percent} ${formatCompactDuration(segment.resetsAt - now, t)}`
}

/** «42% 2ч 48м · 59% 4д 6ч». */
export function formatStatusLimits(item: Pick<StatusLimitItem, "segments">, now: number, t: Translate): string {
  return item.segments.map((segment) => formatStatusSegment(segment, now, t)).join(" · ")
}
