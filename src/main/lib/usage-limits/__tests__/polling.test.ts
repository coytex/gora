/**
 * Periodic limit sources when the provider's usage endpoint will not answer
 * (HTTP 429 / 403): no "error" state, a back-off that runs of that provider
 * cannot cut short, one log line, and the 80 % warning still announced from
 * what the provider's runs report.
 */
import { describe, expect, it } from "vitest"
import { LIMITS_ALERT_CHANNEL, type LimitAlert } from "../../../../shared/usage-limits"
import { parseClaudeRateLimitEvent } from "../../../../shared/usage-limits-parse"
import { nextPollDelay, requestPollSoon, runPoll, type PollSlot } from "../runtime"
import { UsageLimitsService, type LimitsDescriptor } from "../service"
import { parseRetryAfter, pollClaudeOAuthUsage } from "../sources"

const NOW = Date.UTC(2026, 10, 7, 9, 0)
const WEEK_RESET = Date.UTC(2026, 10, 10, 17, 0)
const MINUTE = 60_000
const USAGE_URL = "https://api.anthropic.com/api/oauth/usage"

function respond(status: number, body: unknown, headers: Record<string, string> = {}): typeof fetch {
  return (async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } })) as unknown as typeof fetch
}

function setup() {
  let now = NOW
  const published: Array<{ channel: string; payload: unknown }> = []
  const log: string[] = []
  const service = new UsageLimitsService({
    now: () => now,
    publish: (channel, payload) => published.push({ channel, payload }),
    describe: async () => [{ key: "claude:acc", family: "claude", label: "Claude", account: null, providerIds: ["claude-code"] }],
    estimate: () => new Map(),
    statePath: null,
    log: (line) => log.push(line),
    publishDelayMs: 60_000,
  })
  const slot: PollSlot = { nextAt: NOW, lastAt: 0, failures: 0, running: false }
  const descriptor = (fetchImpl: typeof fetch): LimitsDescriptor => ({
    key: "claude:acc", family: "claude", label: "Claude", account: null, providerIds: ["claude-code"],
    poll: pollClaudeOAuthUsage("tok", fetchImpl), pollEveryMs: 5 * MINUTE,
  })
  return {
    service, slot, log, descriptor,
    clock: () => now,
    setNow: (value: number) => { now = value },
    alerts: () => published.filter((p) => p.channel === LIMITS_ALERT_CHANNEL).map((p) => p.payload as LimitAlert),
  }
}

describe("a usage endpoint that will not answer", () => {
  it("keeps what is known without an error note on HTTP 429 and waits at least Retry-After", async () => {
    const t = setup()
    await runPoll(t.service, t.descriptor(respond(200, { seven_day: { utilization: 41, resets_at: new Date(WEEK_RESET).toISOString() } })), t.slot, t.clock)
    expect(t.slot).toMatchObject({ failures: 0, nextAt: NOW + 5 * MINUTE })

    await runPoll(t.service, t.descriptor(respond(429, { error: "rate_limited" }, { "Retry-After": "3600" })), t.slot, t.clock)
    const entry = (await t.service.overview()).providers[0]!
    expect(entry.note).toBeNull()
    expect(entry.windows[0]).toMatchObject({ id: "seven_day", usedPercent: 41 })
    expect(t.slot).toMatchObject({ failures: 1, nextAt: NOW + 3600_000 })
  })

  it("backs off on HTTP 403 and 429 alike, doubling per failure", async () => {
    for (const status of [403, 429]) {
      const t = setup()
      await runPoll(t.service, t.descriptor(respond(status, {})), t.slot, t.clock)
      expect(t.slot.nextAt - NOW).toBe(10 * MINUTE)
      await runPoll(t.service, t.descriptor(respond(status, {})), t.slot, t.clock)
      expect(t.slot.nextAt - NOW).toBe(20 * MINUTE)
      expect((await t.service.overview()).providers[0]!.note).toBe("percent-unavailable")
    }
  })

  it("still marks a broken source (HTTP 500) as an error", async () => {
    const t = setup()
    await runPoll(t.service, t.descriptor(respond(500, {})), t.slot, t.clock)
    expect((await t.service.overview()).providers[0]!.note).toBe("error")
  })

  it("is not asked again early by a finished run while it is failing", async () => {
    const t = setup()
    await runPoll(t.service, t.descriptor(respond(429, {})), t.slot, t.clock)
    const backoff = t.slot.nextAt
    requestPollSoon(t.slot, NOW + 2 * MINUTE, 5000)
    expect(t.slot.nextAt).toBe(backoff)

    // A healthy source is read soon after a run, at most once per 90 s.
    const healthy: PollSlot = { nextAt: NOW + 5 * MINUTE, lastAt: NOW, failures: 0, running: false }
    requestPollSoon(healthy, NOW + 10_000, 5000)
    expect(healthy.nextAt).toBe(NOW + 90_000)
  })

  it("logs a repeating failure once, and again after the source recovered", async () => {
    const t = setup()
    for (let i = 0; i < 3; i += 1) await runPoll(t.service, t.descriptor(respond(429, {})), t.slot, t.clock)
    expect(t.log).toEqual(["[limits] claude:acc: HTTP 429 from api.anthropic.com"])
    await runPoll(t.service, t.descriptor(respond(200, { seven_day: { utilization: 10, resets_at: new Date(WEEK_RESET).toISOString() } })), t.slot, t.clock)
    await runPoll(t.service, t.descriptor(respond(429, {})), t.slot, t.clock)
    expect(t.log).toHaveLength(2)
  })

  it("does not stop the 80 % warning: the provider's own run events announce it", async () => {
    const t = setup()
    await t.service.refreshDescriptors()
    await runPoll(t.service, t.descriptor(respond(429, {})), t.slot, t.clock)
    expect(t.alerts()).toEqual([])

    // Claude names the threshold it passed; this event carries no utilization.
    const warning = parseClaudeRateLimitEvent({ status: "allowed_warning", rateLimitType: "seven_day", resetsAt: WEEK_RESET / 1000, surpassedThreshold: 0.8 })
    t.service.record("claude:acc", { source: "run", windows: [warning!.window!], blockedUntil: warning!.blockedUntil })
    expect(t.alerts().map((alert) => [alert.threshold, alert.usedPercent, alert.windowId])).toEqual([[80, 80, "seven_day"]])

    // The failing poll that follows changes nothing and does not repeat the alert.
    await runPoll(t.service, t.descriptor(respond(429, {})), t.slot, t.clock)
    expect(t.alerts()).toHaveLength(1)
    expect((await t.service.overview()).providers[0]!.windows[0]).toMatchObject({ usedPercent: 80 })
  })
})

describe("poll timing", () => {
  it("doubles the interval per failure up to six hours and honours a longer Retry-After", () => {
    expect(nextPollDelay(5 * MINUTE, 0)).toBe(5 * MINUTE)
    expect(nextPollDelay(5 * MINUTE, 3)).toBe(40 * MINUTE)
    expect(nextPollDelay(5 * MINUTE, 20)).toBe(6 * 60 * MINUTE)
    expect(nextPollDelay(5 * MINUTE, 1, 45 * MINUTE)).toBe(45 * MINUTE)
    expect(nextPollDelay(5 * MINUTE, 1, 48 * 60 * MINUTE)).toBe(6 * 60 * MINUTE)
  })

  it("reads Retry-After as seconds or as a date", () => {
    expect(parseRetryAfter("120")).toBe(120_000)
    expect(parseRetryAfter(new Date(NOW + 90_000).toUTCString(), NOW)).toBe(90_000)
    expect(parseRetryAfter("soon")).toBeNull()
    expect(parseRetryAfter(null)).toBeNull()
  })
})
