/** The status bar's wording and colours: «42% 2ч 48м · 59% 4д 6ч», «—» for an unknown percent, amber from 80 %, red at 100 %. */
import { describe, expect, it } from "vitest"
import { catalogs } from "../i18n/catalogs"
import { createTranslator, type Locale, type Params } from "../i18n"
import { DEVICE_PROCEDURE_AREAS } from "../device-role-map"
import { decideDeviceProcedure, DEVICE_AREAS, type DeviceArea, type DeviceRole } from "../device-roles"
import type { LimitWindow, ProviderLimits } from "../usage-limits"
import {
  formatCompactDuration,
  formatMemory,
  formatStatusLimits,
  formatStatusSegment,
  memoryTone,
  statusLimitItem,
  statusLimitItems,
  statusLimitTone,
} from "../status-bar"

const translate = createTranslator(catalogs)
const tr = (locale: Locale) => (key: string, params?: Params) => translate(locale, key, params)
const ru = tr("ru")
const en = tr("en")

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const NOW = Date.UTC(2026, 10, 26, 9, 0)

const session: LimitWindow = { id: "five_hour", kind: "session", minutes: 300, usedPercent: 42, resetsAt: NOW + 2 * HOUR + 48 * MINUTE }
const week: LimitWindow = { id: "seven_day", kind: "week", minutes: 10080, usedPercent: 59, resetsAt: NOW + 4 * DAY + 6 * HOUR }
const provider = (over: Partial<ProviderLimits> = {}): ProviderLimits => ({
  key: "codex", family: "codex", label: "Codex", account: null, plan: null, providerIds: ["codex"], windows: [session, week], credits: null,
  updatedAt: NOW, source: "poll", note: null, blockedUntil: null, estimate: null, ...over,
})

describe("status bar durations", () => {
  it("prints the two largest units, short, in Russian and English", () => {
    expect(formatCompactDuration(2 * HOUR + 48 * MINUTE, ru)).toBe("2ч 48м")
    expect(formatCompactDuration(4 * DAY + 6 * HOUR + 30 * MINUTE, ru)).toBe("4д 6ч")
    expect(formatCompactDuration(3 * DAY, ru)).toBe("3д")
    expect(formatCompactDuration(5 * HOUR, ru)).toBe("5ч")
    expect(formatCompactDuration(48 * MINUTE + 59_000, ru)).toBe("48м")
    expect(formatCompactDuration(20_000, ru)).toBe("<1м")
    expect(formatCompactDuration(2 * HOUR + 48 * MINUTE, en)).toBe("2h 48m")
    expect(formatCompactDuration(4 * DAY + 6 * HOUR, en)).toBe("4d 6h")
  })
})

describe("status bar limits", () => {
  it("writes the short window, then the long one", () => {
    const item = statusLimitItem(provider(), NOW)!
    expect(formatStatusLimits(item, NOW, ru)).toBe("42% 2ч 48м · 59% 4д 6ч")
    expect(formatStatusLimits(item, NOW, en)).toBe("42% 2h 48m · 59% 4d 6h")
    expect(item).toMatchObject({ barPercent: 59, tone: "neutral", blocked: false, percentUnknown: false })
  })

  it("puts «—» where the provider reports a reset but no percent", () => {
    const item = statusLimitItem(provider({
      key: "claude:1", family: "claude", label: "Claude", providerIds: ["claude-code"], note: "percent-unavailable",
      windows: [{ ...session, usedPercent: null }, { ...week, usedPercent: null }],
    }), NOW)!
    expect(formatStatusLimits(item, NOW, ru)).toBe("— 2ч 48м · — 4д 6ч")
    expect(item).toMatchObject({ barPercent: null, tone: "neutral", percentUnknown: true, note: "percent-unavailable" })
  })

  it("rounds the percent and drops a reset time that is unknown or already passed", () => {
    expect(formatStatusSegment({ percent: 41.6, resetsAt: null }, NOW, ru)).toBe("42%")
    expect(formatStatusSegment({ percent: 7, resetsAt: NOW - 1 }, NOW, ru)).toBe("7%")
    expect(formatStatusSegment({ percent: null, resetsAt: null }, NOW, ru)).toBe("—")
  })

  it("prefers the provider-wide window to a model bucket and skips windows that already reset", () => {
    const item = statusLimitItem(provider({
      windows: [
        { ...week, id: "seven_day_opus", scope: "Opus", usedPercent: 91 },
        week,
        { ...session, resetsAt: NOW - MINUTE },
      ],
    }), NOW)!
    expect(item.segments.map((segment) => segment.id)).toEqual(["seven_day"])
    expect(formatStatusLimits(item, NOW, ru)).toBe("59% 4д 6ч")
  })

  it("shows a credit cap when there are no windows, and a block as 100 %", () => {
    const credits = statusLimitItem(provider({ windows: [], credits: { unit: "usd", remaining: 5, limit: 20, used: 15 } }), NOW)!
    expect(formatStatusLimits(credits, NOW, ru)).toBe("75%")
    const blocked = statusLimitItem(provider({ windows: [], blockedUntil: NOW + 90 * MINUTE }), NOW)!
    expect(formatStatusLimits(blocked, NOW, ru)).toBe("100% 1ч 30м")
    expect(blocked).toMatchObject({ tone: "critical", blocked: true, barPercent: 100 })
  })

  it("lists only providers with something to show", () => {
    const items = statusLimitItems({
      at: NOW,
      providers: [
        provider(),
        provider({ key: "local", family: "local", label: "Ollama", note: "local" }),
        provider({ key: "openai:x", family: "openai-compatible", label: "Custom", windows: [], note: "unsupported" }),
        provider({ key: "claude:spare", family: "claude", label: "Claude", providerIds: [] }),
      ],
    }, NOW)
    expect(items.map((item) => item.key)).toEqual(["codex"])
    expect(statusLimitItems(null, NOW)).toEqual([])
  })
})

describe("status bar colours", () => {
  it("is neutral below 80 %, amber from 80 %, red at 100 %", () => {
    expect(statusLimitTone(null)).toBe("neutral")
    expect(statusLimitTone(0)).toBe("neutral")
    expect(statusLimitTone(79.9)).toBe("neutral")
    expect(statusLimitTone(80)).toBe("warning")
    expect(statusLimitTone(99.9)).toBe("warning")
    expect(statusLimitTone(100)).toBe("critical")
  })

  it("colours each window by itself and the mini bar by the tightest one", () => {
    const item = statusLimitItem(provider({ windows: [{ ...session, usedPercent: 86 }, { ...week, exhausted: true }] }), NOW)!
    expect(item.segments.map((segment) => segment.tone)).toEqual(["warning", "critical"])
    expect(item).toMatchObject({ barPercent: 100, tone: "critical" })
  })

  it("turns the memory amber above 75 % of the heap limit", () => {
    expect(memoryTone({ heapUsed: 750, heapLimit: 1000 })).toBe("neutral")
    expect(memoryTone({ heapUsed: 751, heapLimit: 1000 })).toBe("warning")
    expect(memoryTone({ heapUsed: 10, heapLimit: 0 })).toBe("neutral")
  })
})

describe("status bar memory", () => {
  it("writes gigabytes with one decimal and megabytes whole", () => {
    expect(formatMemory(1.2 * 1024 ** 3, { t: ru, locale: "ru" })).toBe("1,2 ГБ")
    expect(formatMemory(850 * 1024 ** 2, { t: ru, locale: "ru" })).toBe("850 МБ")
    expect(formatMemory(1.2 * 1024 ** 3, { t: en, locale: "en" })).toBe("1.2 GB")
    expect(formatMemory(Number.NaN, { t: en, locale: "en" })).toBe("0 MB")
  })
})

describe("system.status role mapping", () => {
  const role = (settings: "none" | "read" | "full"): DeviceRole => ({
    preset: "custom",
    permissions: { areas: { ...(Object.fromEntries(DEVICE_AREAS.map((area) => [area, "none"])) as Record<DeviceArea, "none">), settings }, fileScope: "projects" },
  })

  it("is a settings read: a device that sees the settings may poll it, others may not", () => {
    const spec = DEVICE_PROCEDURE_AREAS["system.status"]
    expect(spec).toEqual({ area: "settings", access: "read" })
    expect(decideDeviceProcedure({ preset: "owner" }, spec)).toEqual({ allowed: true })
    expect(decideDeviceProcedure(role("read"), spec)).toEqual({ allowed: true })
    expect(decideDeviceProcedure(role("none"), spec)).toMatchObject({ allowed: false, reason: "area" })
  })
})
