/**
 * Provider limit payloads → windows / credits / limit errors. Samples are
 * synthetic, shaped after what each CLI or API returns; the Codex rollout and
 * the Claude error text are recorded from real runs (no secrets in them).
 */
import { describe, expect, it } from "vitest"
import {
  parseClaudeOAuthUsage,
  parseClaudeRateLimitEvent,
  parseCodexRateLimits,
  parseKimiUsage,
  parseLimitError,
  parseMoonshotBalance,
  parseOpenRouterKey,
  parseResetClock,
  stripLimitTag,
  withLimitTag,
} from "../usage-limits-parse"

const NOW = Date.UTC(2026, 10, 8, 10, 0) // Sun 8 Nov 2026, 10:00 UTC (13:00 in Moscow)

describe("Claude Code", () => {
  it("reads a rate_limit_event near a threshold", () => {
    const update = parseClaudeRateLimitEvent({ status: "allowed_warning", resetsAt: 1794085200, rateLimitType: "five_hour", utilization: 0.91, isUsingOverage: false })
    expect(update?.status).toBe("allowed_warning")
    expect(update?.window).toMatchObject({ id: "five_hour", kind: "session", minutes: 300, usedPercent: 91, resetsAt: 1794085200_000, exhausted: false })
    expect(update?.blockedUntil).toBeNull()
  })

  it("takes the passed threshold as the percent when a warning carries no utilization", () => {
    const update = parseClaudeRateLimitEvent({ status: "allowed_warning", resetsAt: 1794085200, rateLimitType: "seven_day", surpassedThreshold: 0.8 })
    expect(update?.window).toMatchObject({ id: "seven_day", usedPercent: 80, exhausted: false })
    // The measured value wins when both are present; a threshold alone never marks an allowed event.
    expect(parseClaudeRateLimitEvent({ status: "allowed_warning", rateLimitType: "seven_day", utilization: 0.86, surpassedThreshold: 0.8 })?.window?.usedPercent).toBe(86)
    expect(parseClaudeRateLimitEvent({ status: "allowed", rateLimitType: "seven_day", surpassedThreshold: 0.8 })?.window?.usedPercent).toBeNull()
  })

  it("reads the real utilization of every window from unifiedWindows (CLI 2.x sends it on every request)", () => {
    // The shape a live CLI sent on 2026-11-27: allowed, no top-level utilization, the week at 20 %.
    const update = parseClaudeRateLimitEvent({
      status: "allowed", resetsAt: 1796144400, rateLimitType: "seven_day", overageStatus: "rejected", overageDisabledReason: "out_of_credits", isUsingOverage: false,
      unifiedWindows: { seven_day: { utilization: 0.2, resetsAt: 1796144400, status: "allowed" }, five_hour: { utilization: 0.05, resetsAt: 1795810000, status: "allowed" }, overage: { utilization: 1 } },
    })
    expect(update?.window).toMatchObject({ id: "seven_day", usedPercent: 20, resetsAt: 1796144400_000, exhausted: false })
    expect(update?.windows.map((w) => [w.id, w.usedPercent])).toEqual([["seven_day", 20], ["five_hour", 5]])
    expect(update?.measured).toEqual(["seven_day", "five_hour"])
    expect(update?.belowWarning).toBe(false)
  })

  it("marks a unified window the server refuses as used up, and the top-level utilization still wins for the binding one", () => {
    const update = parseClaudeRateLimitEvent({
      status: "allowed_warning", rateLimitType: "five_hour", utilization: 0.91,
      unifiedWindows: { five_hour: { utilization: 0.9 }, seven_day_opus: { status: "rejected", resetsAt: 1796144400 } },
    })
    expect(update?.window?.usedPercent).toBe(91)
    expect(update?.windows.find((w) => w.id === "seven_day_opus")).toMatchObject({ usedPercent: 100, exhausted: true, scope: "Opus" })
  })

  it("prefers a measured unified utilization to a passed threshold for the binding window", () => {
    const update = parseClaudeRateLimitEvent({ status: "allowed_warning", rateLimitType: "seven_day", surpassedThreshold: 0.8, unifiedWindows: { seven_day: { utilization: 0.96, status: "allowed_warning" } } })
    expect(update?.window?.usedPercent).toBe(96)
  })

  it("lists unified windows the server allows without a utilization, so a remembered 100 of them can be dropped", () => {
    const update = parseClaudeRateLimitEvent({
      status: "allowed", rateLimitType: "seven_day",
      unifiedWindows: { seven_day: { utilization: 0.2, status: "allowed" }, five_hour: { status: "allowed", resetsAt: 1795810000 }, seven_day_opus: { status: "rejected" } },
    })
    expect(update?.measured).toEqual(["seven_day", "seven_day_opus"])
    expect(update?.allowedUnmeasured).toEqual(["five_hour"])
    expect(update?.belowWarning).toBe(false)
  })

  it("has no extra windows and nothing measured when unifiedWindows is missing", () => {
    const update = parseClaudeRateLimitEvent({ status: "allowed", rateLimitType: "seven_day" })
    expect(update?.windows.map((w) => w.id)).toEqual(["seven_day"])
    expect(update?.measured).toEqual([])
    expect(update?.allowedUnmeasured).toEqual(["seven_day"])
    expect(update?.belowWarning).toBe(true)
  })

  it("keeps only the reset when the event has no utilization (below the warning thresholds)", () => {
    const update = parseClaudeRateLimitEvent({ status: "allowed", resetsAt: 1794085200, rateLimitType: "seven_day" })
    expect(update?.window).toMatchObject({ id: "seven_day", kind: "week", usedPercent: null, resetsAt: 1794085200_000 })
  })

  it("turns a rejected event into a block until the reset", () => {
    const update = parseClaudeRateLimitEvent({ status: "rejected", resetsAt: 1794085200, rateLimitType: "seven_day_opus" })
    expect(update?.window).toMatchObject({ id: "seven_day_opus", scope: "Opus", usedPercent: 100, exhausted: true })
    expect(update?.blockedUntil).toBe(1794085200_000)
  })

  it("ignores events it does not understand", () => {
    expect(parseClaudeRateLimitEvent(null)).toBeNull()
    expect(parseClaudeRateLimitEvent({ status: "weird" })).toBeNull()
    expect(parseClaudeRateLimitEvent({ status: "allowed" })?.window).toBeNull()
  })

  it("reads /api/oauth/usage (what /usage shows)", () => {
    const windows = parseClaudeOAuthUsage({
      five_hour: { utilization: 62, resets_at: "2026-11-08T11:20:00.000000+00:00" },
      seven_day: { utilization: 35.4, resets_at: "2026-11-09T07:00:00+00:00" },
      seven_day_opus: null,
      seven_day_sonnet: { utilization: null, resets_at: null },
      extra_usage: { is_enabled: false },
    })
    expect(windows).toEqual([
      { id: "five_hour", kind: "session", minutes: 300, scope: null, usedPercent: 62, resetsAt: Date.UTC(2026, 10, 8, 11, 20), exhausted: false },
      { id: "seven_day", kind: "week", minutes: 10080, scope: null, usedPercent: 35.4, resetsAt: Date.UTC(2026, 10, 9, 7, 0), exhausted: false },
    ])
    expect(parseClaudeOAuthUsage("nope")).toEqual([])
  })

  it("marks an allowed event without utilization as below the warning threshold, and only that", () => {
    expect(parseClaudeRateLimitEvent({ status: "allowed", resetsAt: 1794085200, rateLimitType: "seven_day" })?.belowWarning).toBe(true)
    expect(parseClaudeRateLimitEvent({ status: "allowed_warning", resetsAt: 1794085200, rateLimitType: "seven_day", utilization: 0.9 })?.belowWarning).toBe(false)
    expect(parseClaudeRateLimitEvent({ status: "allowed", rateLimitType: "seven_day", utilization: 0.4 })?.belowWarning).toBe(false)
    expect(parseClaudeRateLimitEvent({ status: "rejected", resetsAt: 1794085200, rateLimitType: "seven_day" })?.belowWarning).toBe(false)
  })
})

describe("Codex", () => {
  it("reads a recorded rollout token_count.rate_limits (snake_case, free plan, 30-day window)", () => {
    const parsed = parseCodexRateLimits({
      limit_id: "codex", limit_name: null,
      primary: { used_percent: 60.0, window_minutes: 43200, resets_at: 1795285559 },
      secondary: null,
      credits: { has_credits: false, unlimited: false, balance: null },
      individual_limit: null, spend_control_reached: null, plan_type: "free", rate_limit_reached_type: null,
    })
    expect(parsed.windows).toEqual([{ id: "codex:primary", kind: "month", minutes: 43200, scope: null, usedPercent: 60, resetsAt: 1795285559_000, exhausted: false }])
    expect(parsed.plan).toBe("free")
    expect(parsed.credits).toBeNull()
    expect(parsed.reached).toBe(false)
  })

  it("reads account/rateLimits/read with several limit ids (camelCase)", () => {
    const parsed = parseCodexRateLimits({
      ordinaryUsageAllowed: true,
      rateLimits: { limitId: "codex", primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: 1 } },
      rateLimitsByLimitId: {
        codex: { limitId: "codex", limitName: null, primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1794090000 }, secondary: { usedPercent: 20, windowDurationMins: 10080, resetsAt: 1794500000 }, credits: { hasCredits: true, unlimited: false, balance: "125.5" }, planType: "plus", rateLimitReachedType: null },
        codex_spark: { limitId: "codex_spark", limitName: "GPT-5 Spark", primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1794090000 }, secondary: null, credits: null, planType: null, rateLimitReachedType: "rate_limit_reached" },
      },
    })
    expect(parsed.windows.map((w) => [w.id, w.kind, w.usedPercent, w.scope, w.exhausted])).toEqual([
      ["codex:primary", "session", 42, null, false],
      ["codex:secondary", "week", 20, null, false],
      ["codex_spark:primary", "session", 100, "GPT-5 Spark", true],
    ])
    expect(parsed.plan).toBe("plus")
    expect(parsed.credits).toEqual({ unit: "credits", remaining: 125.5, limit: null, used: null, unlimited: false })
    expect(parsed.reached).toBe(true)
  })

  it("reads an account/rateLimits/updated notification", () => {
    const parsed = parseCodexRateLimits({ rateLimits: { limitId: null, primary: { usedPercent: 81.5, windowDurationMins: 300, resetsAt: null }, secondary: null } })
    expect(parsed.windows).toEqual([{ id: "codex:primary", kind: "session", minutes: 300, scope: null, usedPercent: 81.5, resetsAt: null, exhausted: false }])
  })

  it("skips a snapshot with no windows (the rollout's empty `premium` bucket)", () => {
    expect(parseCodexRateLimits({ limit_id: "premium", primary: null, secondary: null, credits: { has_credits: false, unlimited: false, balance: null } }).windows).toEqual([])
  })
})

describe("Kimi Code and API keys", () => {
  it("reads Kimi /usages: ratios and the booster wallet", () => {
    const parsed = parseKimiUsage({
      usages: {
        limit_5h: { used_ratio: 0.25, reset_time: "2026-11-08T12:00:00Z" },
        limit_7d: { used_ratio: "0.5", reset_time: "2026-11-12T00:00:00Z" },
        limit_month_total: { used_ratio: 1.02 },
      },
      boosterWallet: { balance: { type: "BOOSTER", amount: 2_000_000_000, amountLeft: 1_500_000_000 } },
    })
    expect(parsed.windows.map((w) => [w.id, w.kind, w.usedPercent, w.resetsAt, w.exhausted])).toEqual([
      ["limit_5h", "session", 25, Date.UTC(2026, 10, 8, 12), false],
      ["limit_7d", "week", 50, Date.UTC(2026, 10, 12), false],
      ["limit_month_total", "month", 100, null, true],
    ])
    expect(parsed.credits).toEqual({ unit: "usd", limit: 20, remaining: 15, used: null })
  })

  it("reads an OpenRouter key with a cap, or the account balance without one", () => {
    expect(parseOpenRouterKey({ data: { label: "sk-or-v1-…", limit: 20, usage: 5.5, limit_remaining: 14.5, limit_reset: "monthly", is_free_tier: false } }))
      .toEqual({ unit: "usd", limit: 20, used: 5.5, remaining: 14.5, resetPeriod: "monthly" })
    expect(parseOpenRouterKey({ data: { limit: null, usage: 12.5 } }, { data: { total_credits: 50, total_usage: 12.5 } }))
      .toEqual({ unit: "usd", limit: 50, used: 12.5, remaining: 37.5 })
    expect(parseOpenRouterKey(null)).toBeNull()
  })

  it("reads a Moonshot balance in the platform's currency", () => {
    const payload = { code: 0, data: { available_balance: 49.58, voucher_balance: 46.58, cash_balance: 3 }, status: true }
    expect(parseMoonshotBalance(payload, "https://api.moonshot.cn/v1")).toEqual({ unit: "cny", remaining: 49.58, limit: null, used: null })
    expect(parseMoonshotBalance(payload, "https://api.moonshot.ai/v1")?.unit).toBe("usd")
  })
})

describe("limit errors", () => {
  it("reads the recorded Claude weekly-limit error and its reset", () => {
    expect(parseLimitError("You've hit your weekly limit · resets 5pm (UTC)", { now: NOW }))
      .toEqual({ kind: "usage", family: "claude", windowKind: "week", resetsAt: Date.UTC(2026, 10, 8, 17, 0) })
  })

  it("reads Claude resets in another zone, on another day, and rolls a passed time to tomorrow", () => {
    expect(parseLimitError("You've hit your session limit · resets 3:40pm (Europe/Moscow)", { now: NOW })?.resetsAt).toBe(Date.UTC(2026, 10, 8, 12, 40))
    expect(parseLimitError("You've hit your limit · resets Nov 9, 5pm (UTC)", { now: NOW })).toMatchObject({ windowKind: null, resetsAt: Date.UTC(2026, 10, 9, 17) })
    expect(parseLimitError("You've hit your Opus limit · resets Nov 9, 2027, 3:05am (UTC)", { now: NOW })?.resetsAt).toBe(Date.UTC(2027, 10, 9, 3, 5))
    expect(parseLimitError("You’ve hit your session limit · resets 9am (UTC)", { now: NOW })?.resetsAt).toBe(Date.UTC(2026, 10, 9, 9))
    expect(parseLimitError("Claude AI usage limit reached|1794085200", { now: NOW })?.resetsAt).toBe(1794085200_000)
    expect(parseLimitError("You're out of extra usage · resets 5pm (UTC)", { now: NOW })).toMatchObject({ kind: "credits", family: "claude" })
  })

  it("reads Codex usage-limit errors in the machine's zone", () => {
    const today = "You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 3:40 PM."
    expect(parseLimitError(today, { now: NOW, localTimeZone: "UTC" })).toEqual({ kind: "usage", family: "codex", windowKind: null, resetsAt: Date.UTC(2026, 10, 8, 15, 40) })
    const later = "You've hit your usage limit. Upgrade to Plus to continue using Codex (https://chatgpt.com/explore/plus), or try again at Nov 9th, 2026 3:40 PM."
    expect(parseLimitError(later, { now: NOW, localTimeZone: "Europe/Moscow" })?.resetsAt).toBe(Date.UTC(2026, 10, 9, 12, 40))
    expect(parseLimitError("You've hit your usage limit. Try again in 2 days 3 hours.", { now: NOW })?.resetsAt).toBe(NOW + (2 * 24 + 3) * 3_600_000)
    expect(parseLimitError("You've hit your usage limit.", { now: NOW })).toMatchObject({ family: "codex", resetsAt: null })
  })

  it("reads the Codex error of the failed subagent runs (curly apostrophe, ordinal day, year)", () => {
    const text = "You’ve hit your usage limit. Upgrade to Plus to continue using Codex (https://chatgpt.com/explore/plus), or try again at Dec 21st, 2026 8:11 PM."
    expect(parseLimitError(text, { now: NOW, localTimeZone: "UTC" })).toEqual({ kind: "usage", family: "codex", windowKind: null, resetsAt: Date.UTC(2026, 11, 21, 20, 11) })
  })

  it("carries a parsed limit as a tag that survives a second reading in another zone, and strips it for display", () => {
    const limit = parseLimitError("You've hit your usage limit. Try again at Dec 21st, 2026 8:11 PM.", { now: NOW, localTimeZone: "UTC" })!
    const tagged = withLimitTag("You've hit your usage limit.", limit)
    expect(parseLimitError(tagged, { now: NOW + 1, localTimeZone: "Pacific/Auckland" })).toEqual(limit)
    expect(stripLimitTag(tagged)).toBe("You've hit your usage limit.")
    expect(withLimitTag("Network error", null)).toBe("Network error")
    expect(withLimitTag(tagged, limit)).toBe(tagged)
  })

  it("reads an HTTP 429 as a usage limit only when Retry-After says it is long", () => {
    expect(parseLimitError("HTTP 429 Too Many Requests Retry-After: 7200", { now: NOW })).toEqual({ kind: "usage", family: null, windowKind: null, resetsAt: NOW + 7_200_000 })
    expect(parseLimitError("429 rate limit exceeded, retry-after: 20", { now: NOW })).toBeNull()
    expect(parseLimitError("HTTP 500 server error Retry-After: 7200", { now: NOW })).toBeNull()
  })

  it("reads exhausted balances and leaves other errors alone", () => {
    expect(parseLimitError("Insufficient credits. Add more using https://openrouter.ai/settings/credits", { now: NOW })).toEqual({ kind: "credits", family: null, windowKind: null, resetsAt: null })
    expect(parseLimitError("You exceeded your current quota, please check your plan and billing details.", { now: NOW })?.kind).toBe("credits")
    expect(parseLimitError("Quota exceeded, resets in 3h", { now: NOW })).toMatchObject({ kind: "usage", resetsAt: NOW + 3 * 3_600_000 })
    expect(parseLimitError("Network error - check your connection", { now: NOW })).toBeNull()
    expect(parseLimitError("Rate limit exceeded, please retry in a moment", { now: NOW })).toBeNull()
    expect(parseLimitError(null, { now: NOW })).toBeNull()
  })

  it("parses clock texts in a zone", () => {
    expect(parseResetClock("12am", NOW, "UTC")).toBe(Date.UTC(2026, 10, 9, 0, 0))
    expect(parseResetClock("12:30pm", NOW, "UTC")).toBe(Date.UTC(2026, 10, 8, 12, 30))
    expect(parseResetClock("whenever", NOW, "UTC")).toBeNull()
  })
})

describe("Claude /api/oauth/usage, a realistic payload", () => {
  it("maps session, week and the Opus/Sonnet split; ignores null windows and extras", () => {
    const payload = {
      five_hour: { utilization: 37.0, resets_at: "2026-11-26T18:00:00.123456+00:00" },
      seven_day: { utilization: 62.5, resets_at: "2026-12-01T09:00:00.5+00:00" },
      seven_day_oauth_apps: null,
      seven_day_opus: null,
      seven_day_sonnet: { utilization: 3, resets_at: "2026-12-01T09:00:00+00:00" },
      extra_usage: { is_enabled: false, monthly_limit: null, used_credits: null, utilization: null },
    }
    const windows = parseClaudeOAuthUsage(payload)
    expect(windows.map((w) => [w.id, w.kind, w.scope, w.usedPercent])).toEqual([["five_hour", "session", null, 37], ["seven_day", "week", null, 62.5], ["seven_day_sonnet", "week", "Sonnet", 3]])
    expect(windows[0]!.resetsAt).toBe(Date.UTC(2026, 10, 26, 18, 0, 0, 123))
    expect(windows.every((w) => !w.exhausted)).toBe(true)
  })
})

describe("Kimi quota text without a reset time", () => {
  it("a monthly quota blocks for a day and a 5-hour one for five hours, not the short unknown-reset window", () => {
    const monthly = parseLimitError("Kimi: You have reached your monthly usage limit for this billing cycle. Your quota will reset in the next cycle.", { now: NOW })
    expect(monthly?.resetsAt).toBe(NOW + 24 * 3_600_000)
    const fiveHour = parseLimitError("You have reached your 5-hour usage limit.", { now: NOW })
    expect(fiveHour?.resetsAt).toBe(NOW + 5 * 3_600_000)
    expect(parseLimitError("You have reached your usage limit.", { now: NOW })?.resetsAt).toBeNull()
  })
})
