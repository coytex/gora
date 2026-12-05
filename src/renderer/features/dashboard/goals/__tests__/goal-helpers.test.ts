import { describe, expect, it } from "vitest"
import {
  arrayMove,
  categorySuggestions,
  countGoals,
  countsMeta,
  daysUntil,
  deadlineLabel,
  eventLabel,
  filterGoals,
  GOAL_ACCENT,
  goalColor,
  formatShortDate,
  matchesFilter,
  mergeReorder,
  pluralRu,
  progressCaption,
  relativeTime,
  sortGoals,
} from "../goal-helpers"
import { formToPayload, parseMilestoneLines, emptyGoalForm } from "../goal-edit-dialog"

const NOW = new Date(2026, 9, 24, 12, 0, 0) // 24 Oct 2026

describe("pluralRu", () => {
  it("picks the right Russian form", () => {
    const f: [string, string, string] = ["день", "дня", "дней"]
    expect(pluralRu(1, f)).toBe("день")
    expect(pluralRu(2, f)).toBe("дня")
    expect(pluralRu(5, f)).toBe("дней")
    expect(pluralRu(11, f)).toBe("дней")
    expect(pluralRu(21, f)).toBe("день")
    expect(pluralRu(112, f)).toBe("дней")
  })
})

describe("deadlines", () => {
  it("daysUntil counts whole days from today's midnight", () => {
    expect(daysUntil(new Date(2026, 9, 24, 23, 59), NOW)).toBe(0)
    expect(daysUntil(new Date(2026, 9, 25, 0, 1), NOW)).toBe(1)
    expect(daysUntil(new Date(2026, 9, 21), NOW)).toBe(-3)
    expect(daysUntil(null, NOW)).toBeNull()
  })

  it("deadlineLabel speaks Russian with tones", () => {
    expect(deadlineLabel(12)).toEqual({ text: "осталось 12 дней", tone: "normal" })
    expect(deadlineLabel(3)).toEqual({ text: "осталось 3 дня", tone: "soon" })
    expect(deadlineLabel(1)).toEqual({ text: "дедлайн завтра", tone: "urgent" })
    expect(deadlineLabel(0)).toEqual({ text: "дедлайн сегодня", tone: "urgent" })
    expect(deadlineLabel(-1)).toEqual({ text: "срок прошёл · обновить срок?", tone: "overdue" })
    expect(deadlineLabel(-5)).toEqual({ text: "срок прошёл · обновить срок?", tone: "overdue" })
    expect(deadlineLabel(90)?.text).toBe("осталось ≈ 3 месяца")
    expect(deadlineLabel(null)).toBeNull()
    expect(deadlineLabel(-5, "done")).toEqual({ text: "достигнута", tone: "normal" })
  })

  it("formatShortDate omits the current year", () => {
    expect(formatShortDate(new Date(2026, 9, 31), NOW)).toBe("31 окт")
    expect(formatShortDate(new Date(2027, 0, 5), NOW)).toBe("5 янв 2027")
    expect(formatShortDate(null, NOW)).toBeNull()
  })
})

describe("relativeTime", () => {
  it("formats recent moments", () => {
    expect(relativeTime(new Date(NOW.getTime() - 20_000), NOW)).toBe("только что")
    expect(relativeTime(new Date(NOW.getTime() - 5 * 60_000), NOW)).toBe("5 мин назад")
    expect(relativeTime(new Date(NOW.getTime() - 2 * 3_600_000), NOW)).toBe("2 ч назад")
    expect(relativeTime(new Date(2026, 9, 23, 20), NOW)).toBe("вчера")
    expect(relativeTime(new Date(2026, 9, 21, 20), NOW)).toBe("3 дн назад")
    expect(relativeTime(new Date(2026, 8, 1), NOW)).toBe("1 сен")
  })
})

describe("progressCaption", () => {
  const base = { currentValue: 12, targetValue: 24, unit: "книг", manualProgress: null, steps: { done: 0, total: 0 } }
  it("value / manual / steps", () => {
    expect(progressCaption({ ...base, progressMode: "value" })).toBe("12 / 24 книг")
    expect(progressCaption({ ...base, progressMode: "value", targetValue: null })).toBe("12 книг")
    expect(progressCaption({ ...base, progressMode: "manual", manualProgress: 45 })).toBe("45%")
    expect(progressCaption({ ...base, progressMode: "manual" })).toBe("прогресс не задан")
    expect(progressCaption({ ...base, progressMode: "steps", steps: { done: 3, total: 5 } })).toBe("3 из 5 шагов")
    expect(progressCaption({ ...base, progressMode: "steps", steps: { done: 1, total: 2 } })).toBe("1 из 2 шагов")
    expect(progressCaption({ ...base, progressMode: "steps" })).toBe("шагов пока нет")
  })
})

type G = Parameters<typeof sortGoals>[0][number]
const goal = (over: Partial<G> & { id: string }): G => ({
  title: over.id,
  description: null,
  category: null,
  status: "active",
  progress: null,
  deadline: null,
  updatedAt: new Date(2026, 0, 1),
  createdAt: new Date(2026, 0, 1),
  sortOrder: 0,
  ...over,
})

describe("filters & sorting", () => {
  it("matchesFilter maps done+cancelled to «Достигнутые»", () => {
    expect(matchesFilter("active", "active")).toBe(true)
    expect(matchesFilter("paused", "active")).toBe(false)
    expect(matchesFilter("done", "done")).toBe(true)
    expect(matchesFilter("cancelled", "done")).toBe(true)
    expect(matchesFilter("paused", "all")).toBe(true)
  })

  it("sorts by deadline with nulls last, by progress desc, by recent, by owner order", () => {
    const a = goal({ id: "a", sortOrder: 2, deadline: new Date(2026, 11, 1), progress: 10, updatedAt: new Date(2026, 5, 1) })
    const b = goal({ id: "b", sortOrder: 1, deadline: null, progress: 80, updatedAt: new Date(2026, 6, 1) })
    const c = goal({ id: "c", sortOrder: 3, deadline: new Date(2026, 10, 1), progress: null, updatedAt: new Date(2026, 4, 1) })
    expect(sortGoals([a, b, c], "deadline").map((g) => g.id)).toEqual(["c", "a", "b"])
    expect(sortGoals([a, b, c], "progress").map((g) => g.id)).toEqual(["b", "a", "c"])
    expect(sortGoals([a, b, c], "recent").map((g) => g.id)).toEqual(["b", "a", "c"])
    expect(sortGoals([a, b, c], "manual").map((g) => g.id)).toEqual(["b", "a", "c"])
  })

  it("filterGoals searches title, description and category", () => {
    const list = [
      goal({ id: "run", title: "Пробежать марафон", category: "Спорт" }),
      goal({ id: "read", title: "Книги", description: "чтобы думать яснее" }),
    ]
    expect(filterGoals(list, { filter: "all", query: "спорт", sort: "manual" }).map((g) => g.id)).toEqual(["run"])
    expect(filterGoals(list, { filter: "all", query: "яснее", sort: "manual" }).map((g) => g.id)).toEqual(["read"])
    expect(filterGoals(list, { filter: "done", query: "", sort: "manual" })).toEqual([])
  })
})

describe("reorder helpers", () => {
  it("mergeReorder re-slots a filtered subset into the full order", () => {
    expect(mergeReorder(["a", "b", "c", "d"], ["d", "b"])).toEqual(["a", "d", "c", "b"])
    expect(mergeReorder(["a", "b", "c"], ["c", "b", "a"])).toEqual(["c", "b", "a"])
    expect(mergeReorder(["a", "b"], [])).toEqual(["a", "b"])
  })
  it("arrayMove", () => {
    expect(arrayMove([1, 2, 3, 4], 0, 2)).toEqual([2, 3, 1, 4])
    expect(arrayMove([1, 2, 3, 4], 3, 0)).toEqual([4, 1, 2, 3])
  })
})

describe("eventLabel", () => {
  it("translates history kinds", () => {
    expect(eventLabel({ kind: "created", body: null, value: null })).toBe("Цель создана")
    expect(eventLabel({ kind: "status", body: "paused", value: null })).toBe("Статус: на паузе")
    expect(eventLabel({ kind: "status", body: "done", value: null })).toBe("Статус: достигнута")
    expect(eventLabel({ kind: "progress", body: null, value: 12 }, "км")).toBe("Прогресс: 12 км")
    expect(eventLabel({ kind: "progress", body: "manual", value: 70 })).toBe("Прогресс: 70%")
    expect(eventLabel({ kind: "milestone", body: "✓ Записаться", value: null })).toBe("Шаг выполнен: Записаться")
    expect(eventLabel({ kind: "milestone", body: "↺ Записаться", value: null })).toBe("Шаг возвращён: Записаться")
    expect(eventLabel({ kind: "note", body: "Тяжёлая неделя", value: null })).toBe("Тяжёлая неделя")
  })
})

describe("misc", () => {
  it("categorySuggestions dedupes case-insensitively, existing first", () => {
    const out = categorySuggestions([{ category: "спорт" }, { category: "Спорт " }, { category: null }, { category: "Музыка" }], ["Спорт", "Дом"])
    expect(out).toEqual(["спорт", "Музыка", "Дом"])
  })

  it("counts and meta", () => {
    const c = countGoals([{ status: "active" }, { status: "active" }, { status: "paused" }, { status: "done" }, { status: "cancelled" }])
    expect(c).toEqual({ active: 2, paused: 1, done: 2, all: 5 })
    expect(countsMeta(c)).toBe("2 в работе · 1 на паузе · 2 достигнуты")
    expect(countsMeta(countGoals([]))).toBeNull()
  })

  it("goalColor keeps a chosen colour and maps the old violet default to the app accent", () => {
    expect(goalColor(null)).toBe(GOAL_ACCENT)
    expect(goalColor("#8B5CF6")).toBe(GOAL_ACCENT)
    expect(goalColor("#14b8a6")).toBe("#14b8a6")
  })
})

describe("edit dialog form", () => {
  it("parseMilestoneLines strips bullets and blanks", () => {
    expect(parseMilestoneLines("- один\n\n2. два\n• три  \n")).toEqual(["один", "два", "три"])
  })

  it("formToPayload normalizes empties to null and deadlines to noon", () => {
    const p = formToPayload({ ...emptyGoalForm("  Цель "), deadline: new Date(2026, 9, 31, 3, 0), progressMode: "manual", manualProgress: 33.4 })
    expect(p.title).toBe("Цель")
    expect(p.description).toBeNull()
    expect(p.category).toBeNull()
    expect(p.unit).toBeNull()
    expect(p.manualProgress).toBe(33)
    expect(new Date(p.deadline!).getHours()).toBe(12)
    expect(formToPayload({ ...emptyGoalForm("x"), progressMode: "value" }).manualProgress).toBeNull()
  })
})
