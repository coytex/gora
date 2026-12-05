/**
 * "Is this provider stopped on its limit right now?" (`UsageLimitsService.limited`):
 * what the engine catalog shows the project's main agent, so no task is
 * started on a provider that would refuse it.
 */
import { describe, expect, it } from "vitest"
import { limitedText } from "../errors"
import { UsageLimitsService, type LimitsDescriptor } from "../service"

const NOW = Date.UTC(2026, 10, 8, 11, 16) // Sun 8 Nov 2026, 14:16 in Moscow
const HOUR = 3_600_000
const WEEK_RESET = Date.UTC(2026, 10, 10, 17, 0) // "resets Nov 10, 5pm (UTC)"

async function setup() {
  let now = NOW
  const descriptors: LimitsDescriptor[] = [
    { key: "claude:acc", family: "claude", label: "Claude", account: null, providerIds: ["claude-code"] },
    { key: "kimi", family: "kimi", label: "Kimi", account: null, providerIds: ["kimi"] },
  ]
  const service = new UsageLimitsService({
    now: () => now, publish: () => {}, describe: async () => descriptors, estimate: () => new Map(), statePath: null, publishDelayMs: 60_000,
  })
  await service.refreshDescriptors()
  return { service, setNow: (value: number) => { now = value } }
}

const week = (extra: Record<string, unknown> = {}) => ({ id: "seven_day", kind: "week" as const, minutes: 10080, usedPercent: 100, resetsAt: WEEK_RESET, exhausted: true, ...extra })

describe("UsageLimitsService.limited: a plan with no room for extra usage", () => {
  const codexWindow = { id: "codex:primary", kind: "month" as const, minutes: 43200, usedPercent: 100, resetsAt: WEEK_RESET, exhausted: true }
  async function codex() {
    const service = new UsageLimitsService({
      now: () => NOW, publish: () => {}, statePath: null, publishDelayMs: 60_000, estimate: () => new Map(),
      describe: async () => [{ key: "codex", family: "codex", label: "Codex", account: null, providerIds: ["codex"] }],
    })
    await service.refreshDescriptors()
    return service
  }

  it("blocks Codex on a free plan whose window is used up (no credits to fall back on), until the reset", async () => {
    const service = await codex()
    service.record("codex", { source: "poll", plan: "free", windows: [codexWindow] })
    expect(service.limited("codex")).toEqual({ until: WEEK_RESET })
  })

  it("keeps the window reading advisory when the plan has credits, or the plan is not known", async () => {
    const withCredits = await codex()
    withCredits.record("codex", { source: "poll", plan: "plus", windows: [codexWindow], credits: { unit: "credits", remaining: 40, limit: null, used: null } })
    expect(withCredits.limited("codex")).toEqual({ until: WEEK_RESET, advisory: true })
    const unknownPlan = await codex()
    unknownPlan.record("codex", { source: "poll", windows: [codexWindow] })
    expect(unknownPlan.limited("codex")).toEqual({ until: WEEK_RESET, advisory: true })
  })

  it("a failed run's block outlasts a window reading and is remembered until the reset the error named", async () => {
    const service = await codex()
    service.record("codex", { source: "error", blockedUntil: WEEK_RESET })
    expect(service.limited("codex")).toEqual({ until: WEEK_RESET })
  })
})

describe("UsageLimitsService.limited", () => {
  it("is null for a provider that works, that reported nothing, or that Gora does not know", async () => {
    const { service } = await setup()
    expect(service.limited("claude-code")).toBeNull()
    service.record("claude:acc", { source: "poll", windows: [week({ usedPercent: 94, exhausted: false })] })
    expect(service.limited("claude-code")).toBeNull()
    expect(service.limited("acp:local-qwen")).toBeNull()
  })

  it("holds from a run that failed on the limit until the reset time, for that provider only", async () => {
    const { service, setNow } = await setup()
    service.record("claude:acc", { source: "error", blockedUntil: WEEK_RESET })
    expect(service.limited("claude-code")).toEqual({ until: WEEK_RESET })
    expect(service.limited("kimi")).toBeNull()
    setNow(WEEK_RESET + 1)
    expect(service.limited("claude-code")).toBeNull()
  })

  it("lifts with the next run that goes through, but not with one accepted before the failure", async () => {
    const { service, setNow } = await setup()
    service.record("claude:acc", { source: "error", blockedUntil: WEEK_RESET })
    service.clearBlock("claude:acc", NOW - 60_000)
    expect(service.limited("claude-code")).toEqual({ until: WEEK_RESET })
    setNow(NOW + HOUR)
    service.clearBlock("claude:acc", NOW + HOUR)
    expect(service.limited("claude-code")).toBeNull()
  })

  it("a block with no reset time ends a few hours after it was recorded, even while polls keep reporting", async () => {
    const { service, setNow } = await setup()
    service.record("kimi", { source: "error", blockedUntil: 0 })
    expect(service.limited("kimi")).toEqual({ until: null })
    // Polls refresh the provider's data every few minutes; they are not a new failure.
    for (let hours = 1; hours <= 7; hours += 1) {
      setNow(NOW + hours * HOUR)
      service.record("kimi", { source: "poll", windows: [{ id: "limit_5h", kind: "session", minutes: 300, usedPercent: 40, resetsAt: NOW + (hours + 2) * HOUR }], replaceWindows: true })
    }
    expect(service.limited("kimi")).toBeNull()
    expect((await service.overview()).providers[1]!.blockedUntil).toBeNull()
  })

  it("counts a plan-wide window the provider reports as used up, not a model-scoped one", async () => {
    const { service, setNow } = await setup()
    service.record("claude:acc", { source: "poll", windows: [week({ id: "seven_day_opus", scope: "Opus" })], replaceWindows: true })
    expect(service.limited("claude-code")).toBeNull()
    service.record("claude:acc", { source: "poll", windows: [week()], replaceWindows: true })
    // Only a reading: no run failed on it, so it is advisory (a plan with extra usage still runs).
    expect(service.limited("claude-code")).toEqual({ until: WEEK_RESET, advisory: true })
    setNow(WEEK_RESET + 1)
    expect(service.limited("claude-code")).toBeNull()
  })

  it("stops counting a used-up window once a run went through in that period (paid extra usage), until a run fails", async () => {
    const { service, setNow } = await setup()
    service.record("claude:acc", { source: "poll", windows: [week()], replaceWindows: true })
    setNow(NOW + 10 * 60_000)
    service.clearBlock("claude:acc", NOW + 5 * 60_000)
    expect(service.limited("claude-code")).toBeNull()
    // The next poll reads 100 % again: runs still pass, so it is not a stop.
    service.record("claude:acc", { source: "poll", windows: [week()], replaceWindows: true })
    expect(service.limited("claude-code")).toBeNull()
    // A real refusal is, and it is not advisory.
    service.record("claude:acc", { source: "error", blockedUntil: WEEK_RESET })
    expect(service.limited("claude-code")).toEqual({ until: WEEK_RESET })
  })
})

describe("limitedText", () => {
  it("names the reset in the owner's time zone", () => {
    expect(limitedText(WEEK_RESET, "Europe/Moscow")).toBe("limited until 10 Nov, 20:00 (Europe/Moscow): usage limit reached")
    expect(limitedText(WEEK_RESET, "UTC")).toBe("limited until 10 Nov, 17:00 (UTC): usage limit reached")
  })

  it("says so when the provider gave no reset time, and survives an unknown zone", () => {
    expect(limitedText(null, "Europe/Moscow")).toBe("limited: usage limit reached, the provider did not say when it resets")
    expect(limitedText(WEEK_RESET, "Mars/Olympus")).toBe("limited until 10 Nov, 17:00 (UTC): usage limit reached")
  })
})
