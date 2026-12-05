/** Window lines, resets, freshness, credits and the limit-error message in Russian and English. */
import { describe, expect, it } from "vitest"
import { catalogs } from "../i18n/catalogs"
import { createTranslator, type Locale, type Params } from "../i18n"
import type { LimitWindow } from "../usage-limits"
import {
  formatCredits,
  formatFreshness,
  formatLimitDuration,
  formatLimitErrorMessage,
  formatResetPhrase,
  formatWindowLine,
  formatWindowName,
  type LimitFormatOptions,
} from "../usage-limits-format"

const translate = createTranslator(catalogs)
const MSK = "Europe/Moscow" // UTC+3, no daylight saving
const NOW = Date.UTC(2026, 10, 9, 9, 0) // Mon 9 Nov 2026, 12:00 in Moscow
const opts = (locale: Locale): LimitFormatOptions => ({ t: (key: string, params?: Params) => translate(locale, key, params), locale, now: NOW, timeZone: MSK })
const ru = opts("ru")
const en = opts("en")

const session: LimitWindow = { id: "five_hour", kind: "session", minutes: 300, usedPercent: 62, resetsAt: NOW + 80 * 60_000 }
// Thu 12 Nov, 10:00 in Moscow.
const week: LimitWindow = { id: "seven_day", kind: "week", minutes: 10080, usedPercent: 35, resetsAt: Date.UTC(2026, 10, 12, 7, 0) }

describe("limit formatting", () => {
  it("writes window lines as the owner reads them", () => {
    expect(formatWindowLine(session, ru)).toBe("5 часов: 62%, сброс через 1 ч 20 мин")
    expect(formatWindowLine(week, ru)).toBe("Неделя: 35%, сброс в чт 10:00")
    expect(formatWindowLine(session, en)).toBe("5 hours: 62%, resets in 1 h 20 min")
    expect(formatWindowLine(week, en)).toBe("Week: 35%, resets Thu 10:00")
  })

  it("names windows, scopes and states", () => {
    expect(formatWindowName({ kind: "session", minutes: 60, scope: null }, ru.t)).toBe("1 час")
    expect(formatWindowName({ kind: "session", minutes: 180, scope: null }, ru.t)).toBe("3 часа")
    expect(formatWindowName({ kind: "week", minutes: 10080, scope: "Opus" }, ru.t)).toBe("Неделя · Opus")
    expect(formatWindowName({ kind: "month", minutes: 43200, scope: null }, en.t)).toBe("Month")
    expect(formatWindowLine({ ...session, usedPercent: null }, ru)).toBe("5 часов: не исчерпан, сброс через 1 ч 20 мин")
    expect(formatWindowLine({ ...session, exhausted: true }, en)).toBe("5 hours: used up, resets in 1 h 20 min")
    expect(formatWindowLine({ ...session, resetsAt: NOW - 1 }, ru)).toBe("5 часов: сброшен")
  })

  it("chooses relative or clock resets", () => {
    expect(formatResetPhrase(NOW + 30_000, ru)).toBe("сброс через меньше минуты")
    expect(formatResetPhrase(NOW + 45 * 60_000, en)).toBe("resets in 45 min")
    expect(formatResetPhrase(NOW + 5 * 3_600_000, ru)).toBe("сброс через 5 ч")
    // Tue 10 Nov, 13:00 Moscow: more than a day away.
    expect(formatResetPhrase(Date.UTC(2026, 10, 10, 10, 0), ru)).toBe("сброс завтра в 13:00")
    expect(formatResetPhrase(Date.UTC(2026, 10, 10, 10, 0), en)).toBe("resets tomorrow at 13:00")
    // Tue 17 Nov.
    expect(formatResetPhrase(Date.UTC(2026, 10, 17, 7, 0), en)).toBe("resets Nov 17 at 10:00")
    expect(formatResetPhrase(Date.UTC(2026, 10, 17, 7, 0), ru)).toMatch(/^сброс 17 нояб\.? в 10:00$/)
    expect(formatLimitDuration(26 * 3_600_000, ru.t)).toBe("1 д 2 ч")
    expect(formatResetPhrase(null, ru)).toBeNull()
  })

  it("says «во вт» for Tuesday", () => {
    const tuesday = { ...opts("ru"), now: Date.UTC(2026, 10, 8, 9, 0) } // Sun 8 Nov
    expect(formatResetPhrase(Date.UTC(2026, 10, 10, 7, 0), tuesday)).toBe("сброс во вт 10:00")
  })

  it("writes the limit-error message with the reset", () => {
    expect(formatLimitErrorMessage("Claude", Date.UTC(2026, 10, 9, 12, 40), "usage", ru)).toBe("Лимит Claude исчерпан до 15:40")
    expect(formatLimitErrorMessage("Claude", Date.UTC(2026, 10, 9, 12, 40), "usage", en)).toBe("Claude limit reached until 15:40")
    expect(formatLimitErrorMessage("Codex", week.resetsAt, "usage", ru)).toBe("Лимит Codex исчерпан до чт 10:00")
    expect(formatLimitErrorMessage("Codex", Date.UTC(2026, 10, 10, 7, 0), "usage", en)).toBe("Codex limit reached until tomorrow 10:00")
    expect(formatLimitErrorMessage("Claude", null, "usage", ru)).toBe("Лимит Claude исчерпан")
    expect(formatLimitErrorMessage("Claude", NOW - 1, "usage", en)).toBe("Claude limit reached")
    expect(formatLimitErrorMessage("OpenRouter", null, "credits", ru)).toBe("Кредиты OpenRouter закончились")
  })

  it("writes freshness and credits", () => {
    expect(formatFreshness(NOW - 5 * 60_000, ru)).toBe("данные от 11:55")
    expect(formatFreshness(NOW - 5 * 60_000, en)).toBe("data from 11:55")
    expect(formatCredits({ unit: "usd", remaining: 12.4, limit: 20, used: 7.6 }, en)).toBe("$12.40 left of $20.00")
    expect(formatCredits({ unit: "usd", remaining: 37.5, limit: null, used: null }, ru)).toMatch(/^Осталось 37,50\s\$$/)
    expect(formatCredits({ unit: "usd", remaining: null, limit: null, used: 3.1, unlimited: true }, en)).toBe("$3.10 spent, no cap")
    expect(formatCredits({ unit: "credits", remaining: 125.5, limit: null, used: null }, en)).toBe("125.5 left")
  })
})
