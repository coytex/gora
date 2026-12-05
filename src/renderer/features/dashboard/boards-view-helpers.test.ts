import { describe, expect, it, test } from "vitest"
import {
  dateTimeLocalToTimestamp,
  formatDateTimeLocal,
  parseParticipantIds,
} from "./boards-view-helpers"
import { dayDelta, dueLabel, dueTone, hasTimeOfDay, moveToDay, shiftDays } from "./board-due"

test("converts task due dates for a local datetime input", () => {
  expect(formatDateTimeLocal(new Date(2026, 7, 28, 9, 5))).toBe("2026-08-28T09:05")
  expect(dateTimeLocalToTimestamp("2026-08-28T09:05")).toBe(
    new Date(2026, 7, 28, 9, 5).getTime(),
  )
  expect(dateTimeLocalToTimestamp("")).toBeNull()
})

test("parses and deduplicates task participants safely", () => {
  expect(parseParticipantIds('["me","alex","me"]')).toEqual(["me", "alex"])
  expect(parseParticipantIds("not json")).toEqual([])
  expect(parseParticipantIds('{"id":"me"}')).toEqual([])
})

const now = new Date(2026, 10, 6, 12, 30)

describe("board due dates", () => {
  it("labels nearby days by name and keeps the time when there is one", () => {
    expect(dueLabel(new Date(2026, 10, 6, 14, 0), now)).toBe("Сегодня, 14:00")
    expect(dueLabel(new Date(2026, 10, 7), now)).toBe("Завтра")
    expect(dueLabel(new Date(2026, 10, 5, 9, 5), now)).toBe("Вчера, 09:05")
    expect(dueLabel(new Date(2026, 10, 12), now)).toMatch(/^12 нояб/)
    expect(dueLabel(new Date(2027, 0, 3), now)).toMatch(/2027$/)
    expect(dueLabel(null, now)).toBeNull()
    expect(dueLabel("not a date", now)).toBeNull()
  })

  it("treats a date without time as overdue only from the next day", () => {
    expect(dueTone(new Date(2026, 10, 6), 0, now)).toBe("today")
    expect(dueTone(new Date(2026, 10, 6, 11, 0), 0, now)).toBe("overdue")
    expect(dueTone(new Date(2026, 10, 6, 13, 0), 0, now)).toBe("today")
    expect(dueTone(new Date(2026, 10, 5), 0, now)).toBe("overdue")
    expect(dueTone(new Date(2026, 10, 8), 0, now)).toBe("soon")
    expect(dueTone(new Date(2026, 10, 20), 0, now)).toBe("later")
    expect(dueTone(new Date(2026, 10, 5), 1, now)).toBe("done")
    expect(dueTone(null, 0, now)).toBeNull()
  })

  it("moves dates between days without losing the time of day", () => {
    const due = new Date(2026, 10, 6, 14, 15)
    expect(moveToDay(due, new Date(2026, 11, 1))).toEqual(new Date(2026, 11, 1, 14, 15))
    expect(shiftDays(due, 1)).toEqual(new Date(2026, 10, 7, 14, 15))
    expect(dayDelta(new Date(2026, 9, 24, 23, 0), new Date(2026, 9, 26, 1, 0))).toBe(2)
    expect(hasTimeOfDay(new Date(2026, 10, 6))).toBe(false)
    expect(hasTimeOfDay(due)).toBe(true)
  })
})
