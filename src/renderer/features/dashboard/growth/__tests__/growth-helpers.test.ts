import { describe, expect, it } from "vitest"
import {
  applyFilter,
  applyGrowthToggle,
  candidateDetail,
  countsLine,
  emptyLine,
  flattenGroups,
  formatReminder,
  goalPercent,
  habitGroups,
  habitMonth,
  linkCandidates,
  moveHabit,
  normalizeGrowth,
  nudgeHabit,
  resolveDropTarget,
  scheduleText,
  streakTitle,
  todayMeta,
} from "../growth-helpers"
import { LOOSE, type GrowthData, type GrowthGoal, type GrowthHabit } from "../growth-types"

function habit(id: string, extra: Partial<GrowthHabit> = {}): GrowthHabit {
  return {
    id, name: id, color: null, dueToday: true, doneToday: false, streak: 0, week: [], month: [],
    scheduleDays: [0, 1, 2, 3, 4, 5, 6], reminderTime: null, paused: false, sortOrder: 0, ...extra,
  }
}

function goal(id: string, status: string, habits: GrowthHabit[]): GrowthGoal {
  return { id, status, title: id, habits } as unknown as GrowthGoal
}

const DATA: GrowthData = {
  goals: [
    goal("run", "active", [habit("a"), habit("b", { paused: true })]),
    goal("read", "paused", [habit("c")]),
    goal("old", "done", [habit("d")]),
  ],
  looseHabits: [habit("e"), habit("f", { paused: true })],
  today: { done: 1, total: 3 },
}

describe("normalizeGrowth", () => {
  it("fills missing fields defensively", () => {
    const out = normalizeGrowth({ goals: [{ id: "g", status: "active", habits: [{ id: "h", name: "H", scheduleDays: [9, 1, 1] }] }] })
    expect(out.looseHabits).toEqual([])
    expect(out.today).toEqual({ done: 0, total: 0 })
    const h = out.goals[0]!.habits[0]!
    expect(h.scheduleDays).toEqual([1])
    expect(h.month).toEqual([])
    expect(h.paused).toBe(false)
    expect(h.streak).toBe(0)
  })
  it("treats an empty schedule as every day and survives garbage", () => {
    expect(normalizeGrowth(null).goals).toEqual([])
    const h = normalizeGrowth({ looseHabits: [{ id: "x", name: "X", scheduleDays: [] }] }).looseHabits[0]!
    expect(h.scheduleDays).toEqual([0, 1, 2, 3, 4, 5, 6])
  })
  it("habitMonth falls back to the week in either shape", () => {
    expect(habitMonth(habit("a", { week: [true, false] }))).toEqual([true, false])
    expect(habitMonth(habit("a", { week: [{ done: true }] }))).toEqual([true])
    expect(habitMonth(habit("a", { month: [false, true], week: [true] }))).toEqual([false, true])
  })
})

describe("applyFilter", () => {
  it("Активные: active goals with running habits, running loose habits", () => {
    const v = applyFilter(DATA, "active")
    expect(v.goals.map((g) => g.id)).toEqual(["run"])
    expect(v.goals[0]!.habits.map((h) => h.id)).toEqual(["a"])
    expect(v.loose.map((h) => h.id)).toEqual(["e"])
  })
  it("На паузе: paused goals whole, paused habits of active goals, paused loose", () => {
    const v = applyFilter(DATA, "paused")
    expect(v.goals.map((g) => g.id)).toEqual(["run", "read"])
    expect(v.goals[0]!.habits.map((h) => h.id)).toEqual(["b"])
    expect(v.goals[1]!.habits.map((h) => h.id)).toEqual(["c"])
    expect(v.loose.map((h) => h.id)).toEqual(["f"])
  })
  it("Завершённые: done and cancelled goals, no loose block", () => {
    const data = { ...DATA, goals: [...DATA.goals, goal("x", "cancelled", [])] }
    const v = applyFilter(data, "done")
    expect(v.goals.map((g) => g.id)).toEqual(["old", "x"])
    expect(v.loose).toEqual([])
  })
  it("emptyLine says one factual thing per filter, nothing when there are rows", () => {
    expect(emptyLine("active", applyFilter(DATA, "active"))).toBeNull()
    const empty = { goals: [], loose: [] }
    expect(emptyLine("active", empty)).toBe("Пока ни одной цели и привычки")
    expect(emptyLine("paused", empty)).toBe("На паузе ничего нет")
    expect(emptyLine("done", empty)).toBe("Завершённых целей пока нет")
  })
})

describe("labels", () => {
  it("scheduleText", () => {
    expect(scheduleText([0, 1, 2, 3, 4, 5, 6], null)).toBeNull()
    expect(scheduleText([], null)).toBeNull()
    expect(scheduleText([0, 1, 2, 3, 4, 5, 6], "08:00")).toBe("8:00")
    expect(scheduleText([1, 3, 5], "08:00")).toBe("пн, ср, пт · 8:00")
    expect(scheduleText([5, 3, 1], null)).toBe("пн, ср, пт")
    expect(scheduleText([1, 2, 3, 4, 5], null)).toBe("будни")
    expect(scheduleText([6, 0], "21:30")).toBe("выходные · 21:30")
    expect(scheduleText([0], null)).toBe("вс")
  })
  it("formatReminder drops the leading zero", () => {
    expect(formatReminder("08:05")).toBe("8:05")
    expect(formatReminder("21:00")).toBe("21:00")
    expect(formatReminder(null)).toBeNull()
    expect(formatReminder("")).toBeNull()
  })
  it("streakTitle", () => {
    expect(streakTitle(0)).toBeNull()
    expect(streakTitle(1)).toBe("1 день подряд")
    expect(streakTitle(3)).toBe("3 дня подряд")
    expect(streakTitle(12)).toBe("12 дней подряд")
  })
  it("todayMeta never says «0 из N»", () => {
    expect(todayMeta({ done: 0, total: 0 })).toBeNull()
    expect(todayMeta({ done: 0, total: 2 })).toEqual({ text: "2 на сегодня", fraction: 0 })
    expect(todayMeta({ done: 1, total: 2 })).toEqual({ text: "1 из 2 сегодня", fraction: 0.5 })
    expect(todayMeta({ done: 5, total: 2 })).toEqual({ text: "2 из 2 сегодня", fraction: 1 })
  })
  it("countsLine omits zero parts", () => {
    expect(countsLine(0, 0)).toBeNull()
    expect(countsLine(1, 0)).toBe("1 цель")
    expect(countsLine(0, 5)).toBe("5 привычек")
    expect(countsLine(3, 2)).toBe("3 цели · 2 привычки")
  })
  it("goalPercent only once the goal moved", () => {
    expect(goalPercent(null)).toBeNull()
    expect(goalPercent(0)).toBeNull()
    expect(goalPercent(42.4)).toBe("42%")
    expect(goalPercent(140)).toBe("100%")
  })
})

describe("order & moves", () => {
  const groups = habitGroups(DATA)

  it("habitGroups ends with the loose block and flattens in page order", () => {
    expect(groups.map((g) => g.id)).toEqual(["run", "read", "old", LOOSE])
    expect(flattenGroups(groups)).toEqual(["a", "b", "c", "d", "e", "f"])
  })

  it("moveHabit across groups reports a group change and the new global order", () => {
    const r = moveHabit(groups, "e", { group: "run", index: 1 })
    expect(r.changedGroup).toBe(true)
    expect(r.changedOrder).toBe(true)
    expect(r.groups.find((g) => g.id === "run")!.habitIds).toEqual(["a", "e", "b"])
    expect(r.groups.find((g) => g.id === LOOSE)!.habitIds).toEqual(["f"])
  })

  it("moveHabit within a group: index counts rows without the dragged one", () => {
    const r = moveHabit(groups, "a", { group: "run", index: 1 })
    expect(r.changedGroup).toBe(false)
    expect(r.changedOrder).toBe(true)
    expect(r.groups[0]!.habitIds).toEqual(["b", "a"])
    const same = moveHabit(groups, "a", { group: "run", index: 0 })
    expect(same.changedOrder).toBe(false)
  })

  it("moveHabit clamps the index and ignores unknown targets", () => {
    expect(moveHabit(groups, "a", { group: LOOSE, index: 99 }).groups.find((g) => g.id === LOOSE)!.habitIds).toEqual(["e", "f", "a"])
    expect(moveHabit(groups, "a", { group: "nope", index: 0 }).changedOrder).toBe(false)
    expect(moveHabit(groups, "zzz", { group: "run", index: 0 }).changedOrder).toBe(false)
  })

  it("nudgeHabit swaps neighbours and stops at the edges", () => {
    expect(nudgeHabit(groups, "b", -1).groups[0]!.habitIds).toEqual(["b", "a"])
    expect(nudgeHabit(groups, "a", -1).changedOrder).toBe(false)
    expect(nudgeHabit(groups, "b", 1).changedOrder).toBe(false)
    expect(nudgeHabit(groups, "e", 1).groups.find((g) => g.id === LOOSE)!.habitIds).toEqual(["f", "e"])
  })

  const zones = [
    { group: "run", top: 0, bottom: 100, rows: [{ id: "a", top: 10, bottom: 40 }, { id: "b", top: 50, bottom: 80 }] },
    { group: LOOSE, top: 140, bottom: 200, rows: [{ id: "e", top: 150, bottom: 180 }] },
  ]

  it("resolveDropTarget picks the zone under the pointer and the slot between rows", () => {
    expect(resolveDropTarget(zones, 20, "e")).toEqual({ group: "run", index: 0 })
    expect(resolveDropTarget(zones, 45, "e")).toEqual({ group: "run", index: 1 })
    expect(resolveDropTarget(zones, 90, "e")).toEqual({ group: "run", index: 2 })
    expect(resolveDropTarget(zones, 170, "a")).toEqual({ group: LOOSE, index: 1 })
  })

  it("resolveDropTarget ignores the dragged row and snaps gaps to the nearest zone", () => {
    expect(resolveDropTarget(zones, 70, "b")).toEqual({ group: "run", index: 1 })
    expect(resolveDropTarget(zones, 110, "a")).toEqual({ group: "run", index: 1 })
    expect(resolveDropTarget(zones, 130, "a")).toEqual({ group: LOOSE, index: 0 })
    expect(resolveDropTarget(zones, -50, "a")).toEqual({ group: "run", index: 0 })
    expect(resolveDropTarget(zones, 999, "a")).toEqual({ group: LOOSE, index: 1 })
    expect(resolveDropTarget([], 10, "a")).toBeNull()
  })
})

describe("applyGrowthToggle", () => {
  it("flips the flag, the last cells, the streak and today's count", () => {
    const data: GrowthData = {
      goals: [goal("g", "active", [habit("a", { month: [false, false], week: [{ done: false }], streak: 2 })])],
      looseHabits: [habit("e", { dueToday: false })],
      today: { done: 0, total: 1 },
    }
    const on = applyGrowthToggle(data, "a")
    const h = on.goals[0]!.habits[0]!
    expect(h.doneToday).toBe(true)
    expect(h.month).toEqual([false, true])
    expect(h.week).toEqual([{ done: true }])
    expect(h.streak).toBe(3)
    expect(on.today).toEqual({ done: 1, total: 1 })
    const off = applyGrowthToggle(on, "a")
    expect(off.goals[0]!.habits[0]!.streak).toBe(2)
    expect(off.today.done).toBe(0)
  })
  it("a habit not due today does not move the count", () => {
    const data: GrowthData = { goals: [], looseHabits: [habit("e", { dueToday: false })], today: { done: 0, total: 1 } }
    expect(applyGrowthToggle(data, "e").today.done).toBe(0)
  })
})

describe("linkCandidates", () => {
  it("lists unlinked habits first, then other goals' habits with their goal; skips this goal and hidden rows", () => {
    const data: GrowthData = {
      goals: [goal("g1", "active", [habit("a")]), goal("g2", "active", [habit("b"), habit("c")])],
      looseHabits: [habit("l1"), habit("l2")],
      today: { done: 0, total: 0 },
    }
    const list = linkCandidates(data, "g1", new Set(["c"]))
    expect(list.map((c) => c.habit.id)).toEqual(["l1", "l2", "b"])
    expect(list[2]).toMatchObject({ goalId: "g2" })
    expect(candidateDetail(list[0]!)).toBe("Без цели")
    expect(candidateDetail(list[2]!)).toBe(`Сейчас в цели «${list[2]!.goalTitle}» — перенесётся`)
  })
})
