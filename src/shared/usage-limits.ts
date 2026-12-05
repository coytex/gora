/**
 * Usage limits of the AI providers Gora runs on (subscription windows, API
 * credits) and Gora's own token estimate per provider. The server keeps the
 * latest known state (src/main/lib/usage-limits) and publishes it on
 * `limits:changed`; any client (desktop, phone) reads `limits.overview` and
 * renders it with src/shared/usage-limits-format.ts. Pure data, no secrets.
 */

export const LIMITS_CHANGED_CHANNEL = "limits:changed"
export const LIMITS_ALERT_CHANNEL = "limits:alert"

/** Warning thresholds, percent of a window. Each fires once per window period. */
export const LIMIT_THRESHOLDS = [80, 95] as const
export type LimitThreshold = (typeof LIMIT_THRESHOLDS)[number]

export type LimitWindowKind = "session" | "day" | "week" | "month" | "other"

/** Where the latest real data came from. */
export type LimitSource = "poll" | "run" | "error" | "rollout"

/** Why a provider shows no (fresh) numbers. */
export type LimitNote =
  /** The provider has not reported anything yet. */
  | "no-data"
  /** The provider (or this kind of credential) has no limits API. */
  | "unsupported"
  /** The CLI login token expired; data comes back after the next run refreshes it. */
  | "token-expired"
  /** The last poll failed. */
  | "error"
  /** The limits endpoint refuses to answer (429/403): windows show only what runs reported, without percents. */
  | "percent-unavailable"
  /** A local model: no limits. */
  | "local"

export interface LimitWindow {
  /** Stable id within the provider: "five_hour", "seven_day", "codex:primary", "limit_5h", ... */
  id: string
  kind: LimitWindowKind
  /** Window length in minutes, when known. */
  minutes: number | null
  /** 0..100; null when only the reset time is known. */
  usedPercent: number | null
  /** Epoch ms of the next reset. */
  resetsAt: number | null
  /** A narrower bucket the provider named ("Opus", "Sonnet", a Codex limit name). */
  scope?: string | null
  /** The provider refuses requests on this window until it resets. */
  exhausted?: boolean
}

export interface LimitCredits {
  unit: "usd" | "cny" | "credits"
  remaining: number | null
  limit: number | null
  used: number | null
  unlimited?: boolean
  /** "daily" | "weekly" | "monthly" when the cap resets. */
  resetPeriod?: string | null
}

/** Gora's own records (run usage metadata): what this provider consumed recently. */
export interface LimitEstimate {
  tokens5h: number
  tokensDay: number
  tokensWeek: number
  /** Provider-reported API-equivalent cost over 7 days (Claude reports it). */
  costUsdWeek: number | null
  runsWeek: number
}

export type LimitFamily =
  | "claude"
  | "codex"
  | "kimi"
  | "openrouter"
  | "moonshot"
  | "openai-compatible"
  | "local"
  | "cursor"
  | "opencode"
  | "qwen"

export interface ProviderLimits {
  /** Stable key: "claude:<accountId>", "codex", "kimi", "openrouter:custom", "openai:<id>", ... */
  key: string
  family: LimitFamily
  /** Provider or brand name as the owner named it (not translated). */
  label: string
  /** Account display name / email, when known. */
  account: string | null
  /** Subscription plan ("max", "plus", "free"), when known. */
  plan: string | null
  /** Chat provider ids these limits apply to ("claude-code", "codex", "openai:<id>"). */
  providerIds: string[]
  windows: LimitWindow[]
  credits: LimitCredits | null
  /** Epoch ms of the latest real data (not the estimate). */
  updatedAt: number | null
  source: LimitSource | null
  note: LimitNote | null
  /** A run failed on the limit: requests are refused until then (epoch ms, 0 when unknown). */
  blockedUntil: number | null
  estimate: LimitEstimate | null
}

export interface LimitsOverview {
  providers: ProviderLimits[]
  at: number
}

export interface LimitAlert {
  key: string
  label: string
  windowId: string
  windowKind: LimitWindowKind
  minutes: number | null
  scope: string | null
  threshold: LimitThreshold
  usedPercent: number
  resetsAt: number | null
  at: number
}

export type LimitTone = "ok" | "warning" | "critical"

/** Amber from 80 %, red from 95 %. */
export function limitTone(percent: number | null | undefined): LimitTone {
  if (percent == null) return "ok"
  if (percent >= 95) return "critical"
  if (percent >= 80) return "warning"
  return "ok"
}

export function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(100, Math.max(0, value))
}

/** Window kind from its length in minutes. */
export function windowKindFromMinutes(minutes: number | null | undefined): LimitWindowKind {
  if (!minutes || minutes <= 0) return "other"
  if (minutes <= 12 * 60) return "session"
  if (minutes <= 24 * 60) return "day"
  if (minutes <= 8 * 24 * 60) return "week"
  return "month"
}

/** A window whose reset time has passed reports nothing until the provider speaks again. */
export function isWindowCurrent(window: LimitWindow, now: number): boolean {
  return window.resetsAt == null || window.resetsAt > now
}

/** Credits as a used percent when a cap is known (API keys with a limit). */
export function creditsUsedPercent(credits: LimitCredits | null | undefined): number | null {
  if (!credits || credits.unlimited || !credits.limit || credits.limit <= 0) return null
  const used = credits.used ?? (credits.remaining != null ? credits.limit - credits.remaining : null)
  return used == null ? null : clampPercent((used / credits.limit) * 100)
}

export interface TightestLimit {
  usedPercent: number
  window: LimitWindow | null
  /** True when the provider currently refuses requests. */
  blocked: boolean
  resetsAt: number | null
}

/**
 * The window closest to its limit (what an agent hits first), or the credit
 * cap, or the block a failed run reported. Null when nothing is known.
 */
export function tightestLimit(limits: ProviderLimits, now: number): TightestLimit | null {
  if (limits.blockedUntil != null && (limits.blockedUntil === 0 || limits.blockedUntil > now)) {
    return { usedPercent: 100, window: null, blocked: true, resetsAt: limits.blockedUntil || null }
  }
  let best: TightestLimit | null = null
  for (const window of limits.windows) {
    if (!isWindowCurrent(window, now)) continue
    const percent = window.exhausted ? 100 : window.usedPercent
    if (percent == null) continue
    if (!best || percent > best.usedPercent) best = { usedPercent: percent, window, blocked: Boolean(window.exhausted), resetsAt: window.resetsAt }
  }
  const credit = creditsUsedPercent(limits.credits)
  if (credit != null && (!best || credit > best.usedPercent)) best = { usedPercent: credit, window: null, blocked: credit >= 100, resetsAt: null }
  return best
}

/** The limits entry a chat provider runs on. */
export function limitsForProvider(overview: LimitsOverview | null | undefined, providerId: string | null | undefined): ProviderLimits | null {
  if (!overview || !providerId) return null
  return overview.providers.find((entry) => entry.providerIds.includes(providerId)) ?? null
}

/** The period a window alert belongs to: the reset time, rounded so a jittering reset stays one period. */
export function windowPeriodKey(window: LimitWindow, now: number): string {
  if (window.resetsAt != null) return `r${Math.round(window.resetsAt / 600_000)}`
  const span = (window.minutes && window.minutes > 0 ? window.minutes : 24 * 60) * 60_000
  return `p${Math.floor(now / span)}`
}

export function alertKey(limitsKey: string, window: LimitWindow, threshold: LimitThreshold, now: number): string {
  return `${limitsKey}|${window.id}|${windowPeriodKey(window, now)}|${threshold}`
}

/**
 * Threshold crossings to announce: for each current window at or above a
 * threshold whose key is not in `fired`, one alert for the highest crossed
 * threshold; every crossed threshold's key is returned in `fire` so a lower
 * one is not announced later in the same period.
 */
export function detectThresholdCrossings(
  limits: ProviderLimits,
  fired: ReadonlySet<string>,
  now: number,
): { alerts: LimitAlert[]; fire: string[] } {
  const alerts: LimitAlert[] = []
  const fire: string[] = []
  for (const window of limits.windows) {
    if (!isWindowCurrent(window, now)) continue
    const percent = window.exhausted ? 100 : window.usedPercent
    if (percent == null) continue
    const crossed = LIMIT_THRESHOLDS.filter((threshold) => percent >= threshold)
    if (crossed.length === 0) continue
    const fresh = crossed.filter((threshold) => !fired.has(alertKey(limits.key, window, threshold, now)))
    if (fresh.length === 0) continue
    for (const threshold of crossed) fire.push(alertKey(limits.key, window, threshold, now))
    const top = fresh[fresh.length - 1]!
    // A lower threshold that fires after a higher one already did is not news.
    if (top !== crossed[crossed.length - 1]) continue
    alerts.push({
      key: limits.key,
      label: limits.label,
      windowId: window.id,
      windowKind: window.kind,
      minutes: window.minutes,
      scope: window.scope ?? null,
      threshold: top,
      usedPercent: Math.round(percent),
      resetsAt: window.resetsAt,
      at: now,
    })
  }
  return { alerts, fire }
}

/** Alert keys whose period ended more than a day ago (they can never fire again). */
export function isAlertKeyStale(key: string, now: number): boolean {
  const period = key.split("|")[2] ?? ""
  if (period.startsWith("r")) return Number(period.slice(1)) * 600_000 < now - 86_400_000
  return false
}
