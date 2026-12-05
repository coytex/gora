/**
 * Parsers for what each provider reports about its limits, into the shapes of
 * src/shared/usage-limits.ts. Pure and tolerant: unknown or partial payloads
 * yield empty results, never throw. Sources:
 *  - Claude Code: the Agent SDK `rate_limit_event` (`rate_limit_info`), the
 *    CLI's `/api/oauth/usage` (what `/usage` shows) and the limit error text
 *    ("You've hit your weekly limit · resets 5pm (UTC)").
 *  - Codex: app-server `account/rateLimits/read` / `account/rateLimits/updated`
 *    (camelCase) and the rollout `token_count.rate_limits` (snake_case).
 *  - Kimi Code: `GET {base}/usages` (what `kimi` `/usage` shows).
 *  - OpenRouter: `GET /api/v1/key` and `/api/v1/credits`; Moonshot API keys:
 *    `GET /v1/users/me/balance`.
 */
import { clampPercent, windowKindFromMinutes, type LimitCredits, type LimitFamily, type LimitWindow, type LimitWindowKind } from "./usage-limits"

type Json = Record<string, unknown>
const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value)
const num = (value: unknown): number | null => {
  if (typeof value === "number") return Number.isFinite(value) ? value : null
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}
const str = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null)
/** Seconds or milliseconds since the epoch → ms. */
const epochMs = (value: unknown): number | null => {
  const n = num(value)
  if (n == null || n <= 0) return null
  return n < 100_000_000_000 ? Math.round(n * 1000) : Math.round(n)
}
const isoMs = (value: unknown): number | null => {
  if (typeof value !== "string" || !value) return epochMs(value)
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

// ── Claude Code ───────────────────────────────────────────────────────────

const CLAUDE_WINDOWS: Record<string, { kind: LimitWindowKind; minutes: number; scope?: string }> = {
  five_hour: { kind: "session", minutes: 300 },
  seven_day: { kind: "week", minutes: 10080 },
  seven_day_opus: { kind: "week", minutes: 10080, scope: "Opus" },
  seven_day_sonnet: { kind: "week", minutes: 10080, scope: "Sonnet" },
}

export interface ClaudeRateLimitUpdate {
  status: "allowed" | "allowed_warning" | "rejected" | null
  /** The window the event is about (the binding one), with what it told. */
  window: LimitWindow | null
  /**
   * Every window the event reports, the binding one included: newer CLIs send `unifiedWindows` with each window's real
   * utilization on every request, so the percents are measured, not guessed from warnings.
   */
  windows: LimitWindow[]
  /** Window ids the event gave a percent for (measured, or a passed threshold for the binding window). */
  measured: string[]
  /** Window ids the server called "allowed" without a utilization: a remembered used-up reading of them is over. */
  allowedUnmeasured: string[]
  /** Requests are refused until then (ms); null when allowed. */
  blockedUntil: number | null
  usingOverage: boolean
  /**
   * The event said "allowed" and gave no utilization: nothing is used up and nothing is worth a warning right now
   * (the CLI warns about high use only early in a window, so this does not mean the use is low).
   */
  belowWarning: boolean
}

/**
 * `rate_limit_info` of an SDK `rate_limit_event`: status, the binding window
 * (`rateLimitType`), its reset (unix seconds) and — only near a threshold —
 * `utilization` as a fraction. A warning may name only the threshold it
 * passed (`surpassedThreshold`): the window is at least that full.
 */
export function parseClaudeRateLimitEvent(info: unknown): ClaudeRateLimitUpdate | null {
  if (!isRecord(info)) return null
  const status = info.status === "allowed" || info.status === "allowed_warning" || info.status === "rejected" ? info.status : null
  if (!status) return null
  const type = str(info.rateLimitType)
  const unified = parseClaudeUnifiedWindows(info.unifiedWindows)
  const fromUnified = type ? unified.find((w) => w.id === type) : undefined
  const resetsAt = epochMs(info.resetsAt) ?? fromUnified?.resetsAt ?? null
  // Measured values first (top-level, then unifiedWindows); a passed threshold is only a lower bound.
  const measuredTop = num(info.utilization)
  const threshold = status === "allowed_warning" ? num(info.surpassedThreshold) : null
  const spec = type ? CLAUDE_WINDOWS[type] : undefined
  const window: LimitWindow | null = spec && type
    ? {
        id: type,
        kind: spec.kind,
        minutes: spec.minutes,
        scope: spec.scope ?? null,
        usedPercent: status === "rejected"
          ? 100
          : measuredTop != null ? percentOf(measuredTop) : fromUnified?.usedPercent ?? (threshold != null ? percentOf(threshold) : null),
        resetsAt,
        exhausted: status === "rejected" || fromUnified?.exhausted === true,
      }
    : null
  const windows = window ? [window, ...unified.filter((w) => w.id !== window.id)] : unified
  const measured = windows.filter((w) => w.usedPercent != null).map((w) => w.id)
  const belowWarning = status === "allowed" && window != null && window.usedPercent == null
  // Windows the server called "allowed" without a utilization: nothing there is used up now.
  const allowedUnmeasured = [
    ...(belowWarning && window ? [window.id] : []),
    ...unifiedAllowedUnmeasured(info.unifiedWindows).filter((id) => id !== window?.id),
  ]
  return {
    status,
    window,
    windows,
    measured,
    allowedUnmeasured,
    blockedUntil: status === "rejected" ? resetsAt ?? 0 : null,
    usingOverage: info.isUsingOverage === true,
    belowWarning,
  }
}

function unifiedAllowedUnmeasured(raw: unknown): string[] {
  if (!isRecord(raw)) return []
  return Object.entries(raw)
    .filter(([id, entry]) => CLAUDE_WINDOWS[id] && isRecord(entry) && entry.status === "allowed" && num(entry.utilization) == null)
    .map(([id]) => id)
}

/** A fraction (0..1, as the CLI sends it) or an already-scaled percent → percent. */
const percentOf = (value: number): number => clampPercent(value <= 1.5 ? value * 100 : value)

/**
 * `rate_limit_info.unifiedWindows`: `{ seven_day: { utilization: 0.2, resetsAt: <unix s>, status: "allowed" }, … }`.
 * Windows Gora does not know (an overage pool, a new model scope) are skipped.
 */
function parseClaudeUnifiedWindows(raw: unknown): LimitWindow[] {
  if (!isRecord(raw)) return []
  const out: LimitWindow[] = []
  for (const [id, entry] of Object.entries(raw)) {
    const spec = CLAUDE_WINDOWS[id]
    if (!spec || !isRecord(entry)) continue
    const utilization = num(entry.utilization)
    const rejected = entry.status === "rejected"
    out.push({
      id,
      kind: spec.kind,
      minutes: spec.minutes,
      scope: spec.scope ?? null,
      usedPercent: rejected ? 100 : utilization != null ? percentOf(utilization) : null,
      resetsAt: epochMs(entry.resetsAt),
      exhausted: rejected,
    })
  }
  return out
}

/** `/api/oauth/usage`: `{ five_hour: { utilization: 0..100, resets_at }, seven_day, seven_day_opus, seven_day_sonnet }`. */
export function parseClaudeOAuthUsage(payload: unknown): LimitWindow[] {
  if (!isRecord(payload)) return []
  const windows: LimitWindow[] = []
  for (const [id, spec] of Object.entries(CLAUDE_WINDOWS)) {
    const entry = payload[id]
    if (!isRecord(entry)) continue
    const utilization = num(entry.utilization)
    if (utilization == null) continue
    windows.push({ id, kind: spec.kind, minutes: spec.minutes, scope: spec.scope ?? null, usedPercent: clampPercent(utilization), resetsAt: isoMs(entry.resets_at), exhausted: utilization >= 100 })
  }
  return windows
}

// ── Codex ─────────────────────────────────────────────────────────────────

export interface CodexLimits {
  windows: LimitWindow[]
  credits: LimitCredits | null
  plan: string | null
  /** The backend said ordinary usage is blocked (a window at 100 % or `rateLimitReachedType`). */
  reached: boolean
}

const pick = (record: Json, camel: string, snake: string): unknown => (camel in record ? record[camel] : record[snake])

function codexWindow(limitId: string, limitName: string | null, slot: "primary" | "secondary", raw: unknown, reached: boolean): LimitWindow | null {
  if (!isRecord(raw)) return null
  const used = num(pick(raw, "usedPercent", "used_percent"))
  if (used == null) return null
  const minutes = num(pick(raw, "windowDurationMins", "window_minutes"))
  const percent = clampPercent(used)
  return {
    id: `${limitId}:${slot}`,
    kind: windowKindFromMinutes(minutes),
    minutes,
    scope: limitId === "codex" ? null : limitName ?? limitId,
    usedPercent: percent,
    resetsAt: epochMs(pick(raw, "resetsAt", "resets_at")),
    exhausted: percent >= 100 || (reached && percent >= 99),
  }
}

function codexSnapshot(snapshot: Json, fallbackId: string, out: CodexLimits): void {
  const limitId = str(pick(snapshot, "limitId", "limit_id")) ?? fallbackId
  const limitName = str(pick(snapshot, "limitName", "limit_name"))
  const reached = str(pick(snapshot, "rateLimitReachedType", "rate_limit_reached_type")) != null
  if (reached) out.reached = true
  for (const slot of ["primary", "secondary"] as const) {
    const window = codexWindow(limitId, limitName, slot, snapshot[slot], reached)
    if (window) {
      out.windows.push(window)
      if (window.exhausted) out.reached = true
    }
  }
  const plan = str(pick(snapshot, "planType", "plan_type"))
  if (plan && plan !== "unknown") out.plan = plan
  const credits = snapshot.credits
  if (isRecord(credits) && !out.credits) {
    const unlimited = credits.unlimited === true
    const has = pick(credits, "hasCredits", "has_credits") === true
    const balance = num(credits.balance)
    if (unlimited || has || (balance != null && balance > 0)) out.credits = { unit: "credits", remaining: unlimited ? null : balance, limit: null, used: null, unlimited }
  }
}

/**
 * `account/rateLimits/read` (`{ rateLimits, rateLimitsByLimitId }`), an
 * `account/rateLimits/updated` notification (`{ rateLimits }`), a bare
 * snapshot, or a rollout `rate_limits` object (snake_case).
 */
export function parseCodexRateLimits(payload: unknown): CodexLimits {
  const out: CodexLimits = { windows: [], credits: null, plan: null, reached: false }
  if (!isRecord(payload)) return out
  const byId = payload.rateLimitsByLimitId
  const snapshots: Array<[string, Json]> = []
  if (isRecord(byId)) for (const [id, value] of Object.entries(byId)) if (isRecord(value)) snapshots.push([id, value])
  if (snapshots.length === 0) {
    const single = isRecord(payload.rateLimits) ? payload.rateLimits : isRecord(payload.rate_limits) ? payload.rate_limits : payload
    snapshots.push(["codex", single])
  }
  for (const [id, snapshot] of snapshots) codexSnapshot(snapshot, id, out)
  if (payload.ordinaryUsageAllowed === false) out.reached = true
  return out
}

// ── Kimi Code ─────────────────────────────────────────────────────────────

const KIMI_WINDOWS: Array<[string, LimitWindowKind, number]> = [
  ["limit_5h", "session", 300],
  ["limit_7d", "week", 10080],
  ["limit_month_total", "month", 43200],
]

/** `GET {base}/usages`: `{ usages: { limit_5h: { used_ratio, reset_time } ... }, boosterWallet }`. */
export function parseKimiUsage(payload: unknown): { windows: LimitWindow[]; credits: LimitCredits | null } {
  if (!isRecord(payload)) return { windows: [], credits: null }
  const usages = isRecord(payload.usages) ? payload.usages : {}
  const windows: LimitWindow[] = []
  for (const [id, kind, minutes] of KIMI_WINDOWS) {
    const entry = usages[id]
    if (!isRecord(entry)) continue
    const ratio = num(entry.used_ratio)
    if (ratio == null) continue
    const percent = clampPercent(ratio * 100)
    windows.push({ id, kind, minutes, scope: null, usedPercent: percent, resetsAt: isoMs(entry.reset_time), exhausted: percent >= 100 })
  }
  let credits: LimitCredits | null = null
  const wallet = payload.boosterWallet
  if (isRecord(wallet) && isRecord(wallet.balance) && wallet.balance.type === "BOOSTER") {
    // Fixed point: 1e6 units per cent.
    const amount = num(wallet.balance.amount)
    const left = num(wallet.balance.amountLeft)
    if (amount != null && amount > 0) credits = { unit: "usd", limit: amount / 1e8, remaining: (left ?? 0) / 1e8, used: null }
  }
  return { windows, credits }
}

// ── API keys ──────────────────────────────────────────────────────────────

/** OpenRouter `GET /api/v1/key` (+ optional `/api/v1/credits` for the account balance). */
export function parseOpenRouterKey(keyPayload: unknown, creditsPayload?: unknown): LimitCredits | null {
  const key = isRecord(keyPayload) && isRecord(keyPayload.data) ? keyPayload.data : null
  const account = isRecord(creditsPayload) && isRecord(creditsPayload.data) ? creditsPayload.data : null
  if (!key && !account) return null
  const limit = key ? num(key.limit) : null
  const used = key ? num(key.usage) : null
  if (limit != null && limit > 0) {
    const remaining = num(key?.limit_remaining) ?? (used != null ? Math.max(0, limit - used) : null)
    return { unit: "usd", limit, used, remaining, resetPeriod: str(key?.limit_reset) }
  }
  if (account) {
    const total = num(account.total_credits)
    const spent = num(account.total_usage)
    if (total != null) return { unit: "usd", limit: total, used: spent, remaining: spent != null ? Math.max(0, total - spent) : null }
  }
  return key ? { unit: "usd", limit: null, used, remaining: null, unlimited: key.is_free_tier !== true } : null
}

/** Moonshot `GET /v1/users/me/balance`: `{ data: { available_balance, ... } }` (CNY on .cn, USD on .ai). */
export function parseMoonshotBalance(payload: unknown, baseUrl: string): LimitCredits | null {
  const data = isRecord(payload) && isRecord(payload.data) ? payload.data : null
  const available = data ? num(data.available_balance) : null
  if (available == null) return null
  return { unit: /moonshot\.cn/i.test(baseUrl) ? "cny" : "usd", remaining: available, limit: null, used: null }
}

// ── Limit errors ──────────────────────────────────────────────────────────

export interface LimitErrorInfo {
  /** "usage": a plan window is used up; "credits": the balance ran out. */
  kind: "usage" | "credits"
  family: LimitFamily | null
  windowKind: LimitWindowKind | null
  /** Epoch ms when requests are accepted again; null when the text did not say. */
  resetsAt: number | null
  /** The model family the limit is scoped to (Claude weekly Opus / Sonnet): only that model is stopped. */
  scope?: "opus" | "sonnet"
}

export interface LimitErrorOptions {
  now: number
  /** IANA zone of times printed without one (Codex prints server-local time). */
  localTimeZone?: string
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]

function zoneParts(epoch: number, timeZone: string): { y: number; m: number; d: number; h: number; min: number; s: number } | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(new Date(epoch))
    const get = (type: string) => Number(parts.find((part) => part.type === type)?.value)
    return { y: get("year"), m: get("month") - 1, d: get("day"), h: get("hour") % 24, min: get("minute"), s: get("second") }
  } catch {
    return null
  }
}

function zoneOffset(epoch: number, timeZone: string): number {
  const p = zoneParts(epoch, timeZone)
  if (!p) return 0
  return Date.UTC(p.y, p.m, p.d, p.h, p.min, p.s) - Math.floor(epoch / 1000) * 1000
}

/** Wall-clock time in an IANA zone → epoch ms. */
export function zonedTimeToEpoch(y: number, m: number, d: number, h: number, min: number, timeZone: string): number {
  const guess = Date.UTC(y, m, d, h, min)
  const first = guess - zoneOffset(guess, timeZone)
  return guess - zoneOffset(first, timeZone)
}

function validZone(zone: string | null | undefined, fallback: string): string {
  if (!zone) return fallback
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone })
    return zone
  } catch {
    return fallback
  }
}

/** "5pm", "3:40pm", "Nov 9, 5pm", "Nov 9, 2027, 3:40pm", "3:40 PM", "Nov 9th, 2026 3:40 PM" in a zone → the next such moment. */
export function parseResetClock(text: string, now: number, timeZone: string): number | null {
  const match = text.trim().match(/^(?:([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(?:(\d{4}),?\s+)?(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?/i)
  if (!match) return null
  let hour = Number(match[4]) % 12
  if (match[6]!.toLowerCase() === "p") hour += 12
  const minute = match[5] ? Number(match[5]) : 0
  const today = zoneParts(now, timeZone)
  if (!today) return null
  if (match[1]) {
    const month = MONTHS.indexOf(match[1].toLowerCase())
    if (month < 0) return null
    const day = Number(match[2])
    let year = match[3] ? Number(match[3]) : today.y
    let at = zonedTimeToEpoch(year, month, day, hour, minute, timeZone)
    if (!match[3] && at < now - 86_400_000) at = zonedTimeToEpoch(++year, month, day, hour, minute, timeZone)
    return at
  }
  let at = zonedTimeToEpoch(today.y, today.m, today.d, hour, minute, timeZone)
  if (at <= now) at = zonedTimeToEpoch(today.y, today.m, today.d + 1, hour, minute, timeZone)
  return at
}

/** "2 days 3 hours", "5h 20m", "~4 hours" → ms. */
function parseDuration(text: string): number | null {
  let total = 0
  let found = false
  for (const [, amount, unit] of text.matchAll(/(\d+(?:\.\d+)?)\s*(d(?:ays?)?|h(?:ours?|rs?)?|m(?:in(?:ute)?s?)?)\b/gi)) {
    const value = Number(amount)
    const u = unit!.toLowerCase()
    total += value * (u.startsWith("d") ? 86_400_000 : u.startsWith("h") ? 3_600_000 : 60_000)
    found = true
  }
  return found ? total : null
}

/**
 * Recognises a provider's "limit reached" error and when it lifts. Plain
 * per-minute rate limiting (HTTP 429 without a quota) is not a usage limit
 * and returns null.
 */
export function parseLimitError(text: string | null | undefined, options: LimitErrorOptions): LimitErrorInfo | null {
  if (!text) return null
  // A failure the server already parsed carries its answer as a tag: the reset was read where the provider printed its clock time.
  const tagged = text.match(LIMIT_TAG)
  if (tagged) {
    return { kind: tagged[1] as "usage" | "credits", family: (tagged[3] || null) as LimitFamily | null, windowKind: null, resetsAt: Number(tagged[2]) || null }
  }
  const line = text.replace(/\s+/g, " ").trim()
  const localZone = validZone(options.localTimeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, "UTC")

  // Claude Code: "Claude AI usage limit reached|1794085200" (older CLIs).
  const legacy = line.match(/Claude AI usage limit reached\|(\d{9,13})/i)
  if (legacy) return { kind: "usage", family: "claude", windowKind: null, resetsAt: epochMs(legacy[1]) }

  // Claude Code: "You've hit your weekly limit · resets 5pm (UTC)", "You're out of extra usage · resets …".
  const claude = line.match(/You(?:['’]ve| have) hit your (session|weekly|opus|sonnet|fast)?\s*limit(?:\s*[·•-]\s*resets\s+(.+))?/i)
    ?? line.match(/You(?:['’]re| are) out of extra usage()(?:\s*[·•-]\s*resets\s+(.+))?/i)
  if (claude) {
    const which = (claude[1] ?? "").toLowerCase()
    const reset = claude[2] ? claude[2].trim() : ""
    const zone = validZone(reset.match(/\(([^)]+)\)/)?.[1], localZone)
    return {
      kind: /extra usage/i.test(line) ? "credits" : "usage",
      family: "claude",
      windowKind: which === "session" ? "session" : which ? "week" : null,
      resetsAt: reset ? parseResetClock(reset, options.now, zone) : null,
      ...(which === "opus" || which === "sonnet" ? { scope: which } : {}),
    }
  }

  // Codex: "You've hit your usage limit. … or try again at 3:40 PM." / "… try again in 2 days 3 hours."
  if (/hit your usage limit|usage_limit_reached|usageLimitExceeded/i.test(line)) {
    const at = line.match(/try again at (.+?)(?:\.\s|\.$|$)/i)?.[1]
    const inText = line.match(/try again in (.+?)(?:\.\s|\.$|$)/i)?.[1]
    const duration = inText ? parseDuration(inText) : null
    return {
      kind: "usage",
      family: "codex",
      windowKind: null,
      resetsAt: at ? parseResetClock(at, options.now, localZone) : duration != null ? options.now + duration : null,
    }
  }

  // Balance exhausted (OpenRouter 402, Moonshot / OpenAI quota).
  if (/insufficient (credits|balance|quota)|insufficient_quota|exceeded your current quota|exceeded_current_quota|out of credits|\b402\b.*(credit|payment)|payment required/i.test(line)) {
    return { kind: "credits", family: null, windowKind: null, resetsAt: null }
  }

  // Other plan quotas ("quota exceeded, resets in 3h", Kimi "usage limit").
  if (/(usage|quota) (limit )?(reached|exceeded)|reached your (?:[\w-]+ )?(usage|quota)|APIProviderQuotaExhaustedError/i.test(line)) {
    const inText = line.match(/(?:resets?|try again) in (.+?)(?:[.,;]|$)/i)?.[1]
    const duration = inText ? parseDuration(inText) : null
    // No reset time in the text: a monthly quota stays used up for days and a 5-hour one for hours, so a conservative block
    // (re-tried after a day / 5 hours) keeps the fallback from sending every turn into a failed run.
    const assumed = /monthly|per month/i.test(line) ? 24 * 3_600_000 : /5[- ]?hour|five[- ]hour/i.test(line) ? 5 * 3_600_000 : null
    return { kind: "usage", family: null, windowKind: null, resetsAt: duration != null ? options.now + duration : assumed != null ? options.now + assumed : null }
  }

  // HTTP 429 whose Retry-After is long: a quota that resets later, not per-minute throttling.
  const retryAfter = line.match(/retry[- ]after["']?\s*[:=]?\s*"?(\d+)/i)
  if (retryAfter && /\b429\b|too many requests|rate.?limit/i.test(line)) {
    const seconds = Number(retryAfter[1])
    if (seconds >= LONG_RETRY_AFTER_SECONDS) return { kind: "usage", family: null, windowKind: null, resetsAt: options.now + seconds * 1000 }
  }
  return null
}

/** A `Retry-After` at or above this is a quota window; below it the provider is only throttling. */
const LONG_RETRY_AFTER_SECONDS = 900

const LIMIT_TAG = /\s*\[gora-limit:(usage|credits):(\d+):([a-z]*)\]/

/** The error text with its parsed limit appended as a tag, so every later reader gets the same reset moment. */
export function withLimitTag(text: string, limit: LimitErrorInfo | null): string {
  if (!limit || LIMIT_TAG.test(text)) return text
  return `${text} [gora-limit:${limit.kind}:${limit.resetsAt ?? 0}:${limit.family ?? ""}]`
}

/** The error text without the tag (what a person reads). */
export function stripLimitTag(text: string): string {
  return text.replace(LIMIT_TAG, "")
}
