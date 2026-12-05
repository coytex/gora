/** Threshold crossings fire once per window period; the tightest window drives the indicator. */
import { describe, expect, it } from "vitest"
import { detectThresholdCrossings, isAlertKeyStale, limitTone, limitsForProvider, tightestLimit, type LimitWindow, type ProviderLimits } from "../usage-limits"

const NOW = Date.UTC(2026, 10, 9, 9, 0)
const RESET = NOW + 2 * 3_600_000

const limits = (windows: LimitWindow[], extra: Partial<ProviderLimits> = {}): ProviderLimits => ({
  key: "claude:acc", family: "claude", label: "Claude", account: null, plan: null, providerIds: ["claude-code"],
  windows, credits: null, updatedAt: NOW, source: "run", note: null, blockedUntil: null, estimate: null, ...extra,
})
const session = (usedPercent: number | null, resetsAt: number | null = RESET): LimitWindow => ({ id: "five_hour", kind: "session", minutes: 300, usedPercent, resetsAt })

function run(fired: Set<string>, state: ProviderLimits, now = NOW) {
  const { alerts, fire } = detectThresholdCrossings(state, fired, now)
  for (const id of fire) fired.add(id)
  return alerts.map((alert) => alert.threshold)
}

describe("threshold notifications", () => {
  it("fire at 80 % and 95 %, once each per window", () => {
    const fired = new Set<string>()
    expect(run(fired, limits([session(62)]))).toEqual([])
    expect(run(fired, limits([session(81)]))).toEqual([80])
    expect(run(fired, limits([session(83)]))).toEqual([])
    expect(run(fired, limits([session(96)]))).toEqual([95])
    expect(run(fired, limits([session(99)]))).toEqual([])
    expect(run(fired, limits([session(100)]))).toEqual([])
  })

  it("announce only the highest threshold when a window jumps past both", () => {
    const fired = new Set<string>()
    expect(run(fired, limits([session(97)]))).toEqual([95])
    expect(run(fired, limits([session(85)]))).toEqual([])
  })

  it("start over in the next window period, and treat a jittering reset as the same period", () => {
    const fired = new Set<string>()
    expect(run(fired, limits([session(85)]))).toEqual([80])
    expect(run(fired, limits([session(86, RESET + 90_000)]))).toEqual([])
    const nextPeriod = RESET + 5 * 3_600_000
    expect(run(fired, limits([session(85, nextPeriod)]), RESET + 60_000)).toEqual([80])
  })

  it("track windows separately and skip expired or unknown ones", () => {
    const fired = new Set<string>()
    const week: LimitWindow = { id: "seven_day", kind: "week", minutes: 10080, usedPercent: 90, resetsAt: NOW + 3 * 86_400_000 }
    expect(run(fired, limits([session(81), week]))).toEqual([80, 80])
    expect(run(fired, limits([session(99, NOW - 1), { ...week, id: "seven_day_opus", usedPercent: null }]))).toEqual([])
  })

  it("forget alert keys a day after their period ended", () => {
    const fired = new Set<string>()
    run(fired, limits([session(85)]))
    const [key] = [...fired]
    expect(isAlertKeyStale(key!, NOW)).toBe(false)
    expect(isAlertKeyStale(key!, RESET + 2 * 86_400_000)).toBe(true)
  })
})

describe("tightest limit", () => {
  it("picks the fullest current window, then a block, then a credit cap", () => {
    const week: LimitWindow = { id: "seven_day", kind: "week", minutes: 10080, usedPercent: 35, resetsAt: NOW + 86_400_000 }
    expect(tightestLimit(limits([session(62), week]), NOW)).toMatchObject({ usedPercent: 62, blocked: false, window: { id: "five_hour" } })
    expect(tightestLimit(limits([session(62)], { blockedUntil: NOW + 60_000 }), NOW)).toMatchObject({ usedPercent: 100, blocked: true, resetsAt: NOW + 60_000 })
    expect(tightestLimit(limits([session(62)], { blockedUntil: NOW - 1 }), NOW)?.usedPercent).toBe(62)
    expect(tightestLimit(limits([], { credits: { unit: "usd", limit: 20, used: 17, remaining: 3 } }), NOW)?.usedPercent).toBe(85)
    expect(tightestLimit(limits([session(null)]), NOW)).toBeNull()
  })

  it("colours amber from 80 % and red from 95 %", () => {
    expect([79, 80, 94.9, 95, null].map(limitTone)).toEqual(["ok", "warning", "warning", "critical", "ok"])
  })

  it("finds the entry a chat provider runs on", () => {
    const overview = { at: NOW, providers: [limits([], { key: "claude:old", providerIds: [] }), limits([])] }
    expect(limitsForProvider(overview, "claude-code")?.key).toBe("claude:acc")
    expect(limitsForProvider(overview, "codex")).toBeNull()
  })
})
