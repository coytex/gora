/**
 * A used-up Opus (or Sonnet) weekly window stops that model only: the provider and the other model keep taking work.
 */
import { describe, expect, it } from "vitest"
import { parseLimitError } from "../../../../shared/usage-limits-parse"
import { UsageLimitsService } from "../service"

const NOW = Date.UTC(2026, 10, 8, 11, 16)
const RESET = Date.UTC(2026, 10, 10, 17, 0)

async function setup() {
  const service = new UsageLimitsService({
    now: () => NOW, publish: () => {}, estimate: () => new Map(), statePath: null, publishDelayMs: 60_000,
    describe: async () => [{ key: "claude:acc", family: "claude", label: "Claude", account: null, providerIds: ["claude-code"] }],
  })
  await service.refreshDescriptors()
  return service
}
const opusWeek = (extra: Record<string, unknown> = {}) => ({ id: "seven_day_opus", kind: "week" as const, minutes: 10080, scope: "Opus", usedPercent: 100, resetsAt: RESET, exhausted: true, ...extra })

describe("scoped usage windows are per-model limits", () => {
  it("an exhausted Opus window limits Opus and not the provider", async () => {
    const service = await setup()
    service.record("claude:acc", { source: "poll", windows: [opusWeek()] })
    expect(service.limited("claude-code")).toBeNull()
    expect(service.modelLimits("claude-code")).toEqual([{ scope: "Opus", until: RESET }])
  })

  it("a window that has reset, or is not exhausted, limits nothing", async () => {
    const service = await setup()
    service.record("claude:acc", { source: "poll", windows: [opusWeek({ exhausted: false, usedPercent: 40 })] })
    expect(service.modelLimits("claude-code")).toEqual([])
    service.record("claude:acc", { source: "poll", windows: [opusWeek({ resetsAt: NOW - 1 })] })
    expect(service.modelLimits("claude-code")).toEqual([])
  })

  it("an unknown provider has no model limits", async () => {
    expect(await setup().then((service) => service.modelLimits("codex"))).toEqual([])
  })
})

describe("a limit error that names the model family", () => {
  it("is scoped to opus or sonnet; a plain weekly limit is not", () => {
    expect(parseLimitError("You've hit your Opus limit · resets 5pm (UTC)", { now: NOW })).toMatchObject({ windowKind: "week", scope: "opus" })
    expect(parseLimitError("You've hit your sonnet limit · resets 5pm (UTC)", { now: NOW })).toMatchObject({ scope: "sonnet" })
    expect(parseLimitError("You've hit your weekly limit · resets 5pm (UTC)", { now: NOW })).not.toHaveProperty("scope")
  })
})
