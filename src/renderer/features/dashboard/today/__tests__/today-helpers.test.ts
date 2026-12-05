import { describe, expect, it } from "vitest"
import {
  birthdayLabel,
  clampQuote,
  countEventsLeft,
  dayProgress,
  deadlineNote,
  diaryWhen,
  eventIsPast,
  followUpLabel,
  formatElapsed,
  formatEventTime,
  habitsMeta,
  inDaysLabel,
  initials,
  isLastDueHabitJustChecked,
  nextEventTime,
  visibleGoals,
  weatherLabel,
} from "../today-helpers"

describe("confetti trigger", () => {
  const habits = [
    { id: "a", dueToday: true, doneToday: true },
    { id: "b", dueToday: true, doneToday: false },
    { id: "c", dueToday: false, doneToday: false },
  ]

  it("fires when the last due, undone habit gets checked", () => {
    expect(isLastDueHabitJustChecked(habits, "b")).toBe(true)
  })

  it("does not fire when other due habits remain or the habit is already done", () => {
    expect(isLastDueHabitJustChecked(habits, "a")).toBe(false)
    expect(isLastDueHabitJustChecked(habits, "c")).toBe(false)
    expect(isLastDueHabitJustChecked([...habits, { id: "d", dueToday: true, doneToday: false }], "b")).toBe(false)
    expect(isLastDueHabitJustChecked(habits, "missing")).toBe(false)
  })
})

describe("day progress (the masthead number)", () => {
  it("says nothing when nothing is planned and never shows «0 из N»", () => {
    expect(dayProgress({ done: 0, total: 0 })).toEqual({ kind: "none" })
    expect(dayProgress({ done: 0, total: 7 })).toEqual({ kind: "ahead", total: 7, label: "7 дел на сегодня" })
    expect(dayProgress({ done: 0, total: 1 })).toEqual({ kind: "ahead", total: 1, label: "1 дело на сегодня" })
  })

  it("shows done из total while in progress and complete at the end", () => {
    expect(dayProgress({ done: 3, total: 7 })).toEqual({ kind: "partial", done: 3, total: 7, fraction: 3 / 7 })
    expect(dayProgress({ done: 7, total: 7 })).toEqual({ kind: "complete", total: 7 })
    expect(dayProgress({ done: 9, total: 7 })).toEqual({ kind: "complete", total: 7 })
  })

  it("habits running-head meta follows the same rule", () => {
    expect(habitsMeta({ done: 0, total: 0 })).toBeNull()
    expect(habitsMeta({ done: 0, total: 4 })).toBe("4 на сегодня")
    expect(habitsMeta({ done: 2, total: 4 })).toBe("2 из 4")
    expect(habitsMeta({ done: 4, total: 4 })).toBe("все отмечены")
  })
})

describe("goals", () => {
  it("shows a goal only when it moved or has a next step", () => {
    const goals = [
      { id: "zero", pct: 0, nextStep: null, daysLeft: 10 },
      { id: "moved", pct: 42, nextStep: null, daysLeft: null },
      { id: "step", pct: null, nextStep: "Позвонить в банк", daysLeft: null },
      { id: "blank-step", pct: 0, nextStep: "   ", daysLeft: null },
    ]
    expect(visibleGoals(goals).map((g) => g.id)).toEqual(["moved", "step"])
  })

  it("treats an overdue deadline as a calm prompt, not an alarm", () => {
    expect(deadlineNote(null)).toBeNull()
    expect(deadlineNote(-85)).toEqual({ text: "срок прошёл", overdue: true })
    expect(deadlineNote(0)).toEqual({ text: "срок сегодня", overdue: false })
    expect(deadlineNote(1)).toEqual({ text: "срок завтра", overdue: false })
    expect(deadlineNote(2)).toEqual({ text: "2 дня до срока", overdue: false })
    expect(deadlineNote(12)).toEqual({ text: "12 дней до срока", overdue: false })
  })
})

describe("labels", () => {
  it("formats elapsed time in Russian", () => {
    expect(formatElapsed(3_000)).toBe("только что")
    expect(formatElapsed(40_000)).toBe("40 с")
    expect(formatElapsed(12 * 60_000)).toBe("12 мин")
    expect(formatElapsed(65 * 60_000)).toBe("1 ч 05 мин")
  })

  it("formats people facts with correct plurals", () => {
    expect(followUpLabel(0)).toBe("ждёт ответа с сегодня")
    expect(followUpLabel(1)).toBe("ждёт ответа 1 день")
    expect(followUpLabel(3)).toBe("ждёт ответа 3 дня")
    expect(followUpLabel(11)).toBe("ждёт ответа 11 дней")
    expect(inDaysLabel(0)).toBe("сегодня")
    expect(inDaysLabel(1)).toBe("завтра")
    expect(inDaysLabel(5)).toBe("через 5 дней")
    expect(birthdayLabel(0, 30)).toBe("день рождения сегодня, исполняется 30")
    expect(birthdayLabel(2, null)).toBe("день рождения через 2 дня")
  })

  it("builds initials for the avatar fallback", () => {
    expect(initials("Анна Петрова")).toBe("АП")
    expect(initials("Мама")).toBe("М")
    expect(initials("  Анна  Мария  Петрова ")).toBe("АП")
    expect(initials("")).toBe("·")
  })

  it("formats the weather", () => {
    expect(weatherLabel({ temperatureC: 12.4, conditions: "Облачно" })).toBe("+12°, облачно")
    expect(weatherLabel({ temperatureC: -3.6, conditions: null })).toBe("-4°")
  })

  it("says «весь день» for all-day events", () => {
    expect(formatEventTime(new Date(), null, 1)).toBe("весь день")
    expect(formatEventTime(new Date(2026, 0, 1, 9, 5), new Date(2026, 0, 1, 10, 0), 0)).toBe("09:05–10:00")
  })

  it("dates the diary quotation relative to today", () => {
    const now = new Date(2026, 9, 24, 20, 0)
    expect(diaryWhen(new Date(2026, 9, 24, 9, 12), now)).toBe("сегодня, 09:12")
    expect(diaryWhen(new Date(2026, 9, 23, 23, 40), now)).toBe("вчера, 23:40")
    expect(diaryWhen(new Date(2026, 9, 21, 8, 0), now)).toBe("21 октября")
  })

  it("clamps a long quotation at a word", () => {
    expect(clampQuote("  короткая   строка ")).toBe("короткая строка")
    const long = "слово ".repeat(40).trim()
    const out = clampQuote(long, 60)
    expect(out.endsWith("…")).toBe(true)
    expect(out.length).toBeLessThanOrEqual(61)
    expect(out).not.toMatch(/\s…$/)
  })
})

describe("calendar", () => {
  const now = new Date(2026, 9, 24, 15, 0).getTime()
  const entries = [
    { kind: "event" as const, startAt: new Date(2026, 9, 24, 9, 0), endAt: new Date(2026, 9, 24, 10, 0), allDay: 0 },
    { kind: "event" as const, startAt: new Date(2026, 9, 24, 14, 30), endAt: null, allDay: 0 },
    { kind: "event" as const, startAt: new Date(2026, 9, 24, 18, 0), endAt: null, allDay: 0 },
    { kind: "event" as const, startAt: new Date(2026, 9, 24, 16, 15), endAt: null, allDay: 0 },
    { kind: "event" as const, startAt: new Date(2026, 9, 24, 0, 0), endAt: null, allDay: 1 },
    { kind: "boardTask" as const, startAt: new Date(2026, 9, 24, 15, 30), allDay: 0 },
  ]

  it("counts only events that have not ended", () => {
    expect(countEventsLeft(entries, now)).toBe(4)
  })

  it("finds the next timed event that has not started yet", () => {
    expect(nextEventTime(entries, now)).toBe("16:15")
    expect(nextEventTime(entries, new Date(2026, 9, 24, 19, 0).getTime())).toBeNull()
    expect(nextEventTime([], now)).toBeNull()
  })

  it("knows which events are already past", () => {
    expect(eventIsPast(entries[0]!, now)).toBe(true)
    expect(eventIsPast(entries[1]!, now)).toBe(false)
    expect(eventIsPast(entries[4]!, now)).toBe(false)
    expect(eventIsPast(entries[5]!, now)).toBe(false)
  })
})

import { isDateLikeTitle } from "../today-helpers"
describe("isDateLikeTitle", () => {
  it("treats auto date titles and empty titles as date-like", () => {
    expect(isDateLikeTitle("Saturday, October 24, 2026")).toBe(true)
    expect(isDateLikeTitle("24.10.2026")).toBe(true)
    expect(isDateLikeTitle("суббота, 24 октября 2026")).toBe(true)
    expect(isDateLikeTitle("")).toBe(true)
    expect(isDateLikeTitle("Бриф")).toBe(false)
    expect(isDateLikeTitle("Поездка 2026")).toBe(false)
  })
})

// ── second pass: week ahead, money, people, strip, agents, diary ──────────

import {
  agentStatusLabel,
  diaryEntryTitle,
  formatMoney,
  groupWeekAhead,
  moneyLine,
  monthStrip,
  monthStripMeta,
  peopleFact,
  progressText,
  weekDayLabel,
} from "../today-helpers"

const nbsp = (s: string) => s.replace(/[  ]/g, " ")

describe("week ahead grouping", () => {
  const now = new Date(2026, 9, 24, 18, 0).getTime() // Sat 24 Oct 2026
  const items = [
    { kind: "payment" as const, id: "p1", title: "Аренда", at: new Date(2026, 9, 27).toISOString(), allDay: true, amount: 1_200_000, currency: "RUB" },
    { kind: "event" as const, id: "e1", title: "Стоматолог", at: new Date(2026, 9, 27, 10, 30).toISOString(), allDay: false, amount: null, currency: null },
    { kind: "reminder" as const, id: "r1", title: "Позвонить маме", at: new Date(2026, 9, 25, 19, 0).toISOString(), allDay: false, amount: null, currency: null },
    { kind: "task" as const, id: "t1", title: "Сегодняшняя", at: new Date(2026, 9, 24, 20, 0).toISOString(), allDay: false, amount: null, currency: null },
  ]

  it("drops today, sorts by time and groups by day with a short Russian heading", () => {
    const groups = groupWeekAhead(items, now)
    expect(groups.map((g) => g.label)).toEqual(["Вс, 25 окт", "Вт, 27 окт"])
    expect(groups[1]!.items.map((i) => i.id)).toEqual(["p1", "e1"])
  })

  it("gives each row its time column and a serif amount for payments", () => {
    const [sun, tue] = groupWeekAhead(items, now)
    expect(sun!.items[0]!.time).toBe("19:00")
    expect(sun!.items[0]!.money).toBeNull()
    expect(tue!.items[0]!.time).toBe("весь день")
    expect(nbsp(tue!.items[0]!.money!)).toBe("12 000 ₽")
    expect(tue!.items[1]!.time).toBe("10:30")
  })

  it("returns nothing for an empty week", () => {
    expect(groupWeekAhead([], now)).toEqual([])
  })

  it("labels a day as weekday + short month", () => {
    expect(weekDayLabel(new Date(2026, 10, 3))).toBe("Вт, 3 нояб")
  })
})

describe("money line", () => {
  const now = new Date(2026, 9, 24)

  it("formats minor units as ru-RU currency without decimals", () => {
    expect(nbsp(formatMoney(150_000, "RUB"))).toBe("1 500 ₽")
    expect(nbsp(formatMoney(999, "USD"))).toBe("10 $")
  })

  it("reads «октябрь: потрачено … · следующий платёж …»", () => {
    const line = moneyLine(
      { month: [{ currency: "RUB", spent: 150_000, income: 0 }], nextPayment: { name: "Аренда", date: new Date(2026, 10, 3).toISOString(), amount: 1_200_000, currency: "RUB", daysLeft: 10 } },
      now,
    )
    expect(nbsp(line!)).toBe("октябрь: потрачено 1 500 ₽ · следующий платёж 3 нояб — 12 000 ₽")
  })

  it("leaves out zero parts and is null with nothing to say", () => {
    expect(moneyLine({ month: [{ currency: "RUB", spent: 0, income: 0 }], nextPayment: null }, now)).toBeNull()
    expect(moneyLine(null, now)).toBeNull()
    expect(moneyLine(undefined, now)).toBeNull()
    const income = moneyLine({ month: [{ currency: "RUB", spent: 0, income: 2_000_000 }], nextPayment: null }, now)
    expect(nbsp(income!)).toBe("октябрь: доход 20 000 ₽")
  })

  it("says «завтра» / «сегодня» for a payment that close", () => {
    const line = moneyLine({ month: [], nextPayment: { name: "x", date: new Date(2026, 9, 25).toISOString(), amount: 500, currency: "RUB", daysLeft: 1 } }, now)
    expect(nbsp(line!)).toBe("октябрь: следующий платёж завтра — 5 ₽")
  })
})

describe("people fact", () => {
  it("states why the person is on the page", () => {
    expect(peopleFact("followup", 3)).toBe("ждёт ответа 3 дня")
    expect(peopleFact("followup", 0)).toBe("ждёт ответа с сегодня")
    expect(peopleFact("birthday", 2)).toBe("день рождения через 2 дня")
    expect(peopleFact("birthday", 0)).toBe("день рождения сегодня")
    expect(peopleFact("silence", 84)).toBe("не общались 84 дня")
    expect(peopleFact("silence", null)).toBe("давно не общались")
  })
})

describe("habit month strip", () => {
  const today = new Date(2026, 9, 24) // Saturday

  it("is 35 cells, today last, Mondays marked, short input padded on the left", () => {
    const cells = monthStrip([true, false, true], today)
    expect(cells).toHaveLength(35)
    expect(cells[34]).toMatchObject({ done: true, today: true })
    expect(cells[33]!.done).toBe(false)
    expect(cells[32]!.done).toBe(true)
    expect(cells.slice(0, 32).every((c) => !c.done)).toBe(true)
    // 24 Oct 2026 is a Saturday → the Monday of that week is index 34 - 5 = 29
    expect(cells[29]!.weekStart).toBe(true)
    expect(cells[28]!.weekStart).toBe(false)
  })

  it("has no zeros in its meta", () => {
    expect(monthStripMeta([false, false])).toBeNull()
    expect(monthStripMeta([true, false, true])).toBe("2 из 3")
    expect(monthStripMeta(undefined)).toBeNull()
  })
})

describe("agent status word", () => {
  it("maps run statuses to four calm words", () => {
    expect(agentStatusLabel("running")).toBe("в работе")
    expect(agentStatusLabel("completed")).toBe("готово")
    expect(agentStatusLabel("failed")).toBe("ошибка")
    expect(agentStatusLabel("cancelled")).toBe("отменено")
    expect(agentStatusLabel("interrupted")).toBe("отменено")
  })
})

describe("diary and masthead text", () => {
  it("titles a quick entry with the Russian date", () => {
    expect(diaryEntryTitle(new Date(2026, 9, 24))).toBe("24 октября 2026")
  })

  it("has one count on the page: the masthead's", () => {
    expect(progressText({ kind: "none" })).toBeNull()
    expect(progressText({ kind: "partial", done: 1, total: 2, fraction: 0.5 })).toBe("1 из 2")
    expect(progressText({ kind: "complete", total: 3 })).toBe("все 3")
    expect(progressText({ kind: "ahead", total: 2, label: "2 дела на сегодня" })).toBe("2 дела на сегодня")
  })
})

describe("money line without the balance", () => {
  const now = new Date(2026, 9, 24, 18, 0)
  it("leaves «на счетах» out: one figure without an action is not worth a block", () => {
    expect(moneyLine({ month: [], nextPayment: null, balances: [{ currency: "USD", balance: 41_000 }] } as never, now)).toBeNull()
    const line = moneyLine({ month: [{ currency: "RUB", spent: 150_000, income: 0 }], nextPayment: null, balances: [{ currency: "USD", balance: 41_000 }] } as never, now)
    expect(nbsp(line!)).toBe("октябрь: потрачено 1 500 ₽")
  })
})
