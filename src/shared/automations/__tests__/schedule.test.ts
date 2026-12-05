import { describe, expect, it } from "vitest"
import { createTranslator } from "../../i18n"
import { catalogs } from "../../i18n/catalogs"
import { describeSchedule, HOUR_STEPS, nextRun, normalizeSchedule, parseCron, ScheduleError, upcomingRuns, type ScheduleSpec } from "../schedule"

const at = (iso: string) => Date.parse(iso)
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString())
const ru = (key: string, params?: Record<string, string | number | null | undefined>) => createTranslator(catalogs)("ru", key, params)
const MSK = "Europe/Moscow"
const BERLIN = "Europe/Berlin"
const NY = "America/New_York"
// 2026-11-26 is a Thursday.
const THURSDAY = at("2026-11-26T10:00:00Z")

describe("next run of a schedule", () => {
  it("runs daily at the wall-clock time of the owner's time zone", () => {
    expect(iso(nextRun({ kind: "daily", time: "7:18" }, MSK, THURSDAY))).toBe("2026-11-27T04:18:00.000Z")
    // Later the same day when the time has not come yet.
    expect(iso(nextRun({ kind: "daily", time: "18:30" }, MSK, THURSDAY))).toBe("2026-11-26T15:30:00.000Z")
    // Strictly after: at the run's own instant the next one is tomorrow's.
    expect(iso(nextRun({ kind: "daily", time: "18:30" }, MSK, at("2026-11-26T15:30:00Z")))).toBe("2026-11-27T15:30:00.000Z")
    // The same wall time is another instant in another zone.
    expect(iso(nextRun({ kind: "daily", time: "07:18" }, "Asia/Tokyo", THURSDAY))).toBe("2026-11-26T22:18:00.000Z")
  })

  it("skips the weekend for «по будням» and picks the chosen days for «еженедельно»", () => {
    const weekdays: ScheduleSpec = { kind: "weekdays", time: "07:18" }
    expect(iso(nextRun(weekdays, MSK, THURSDAY))).toBe("2026-11-27T04:18:00.000Z")
    // After Friday's run: Monday.
    expect(iso(nextRun(weekdays, MSK, at("2026-11-27T04:18:00Z")))).toBe("2026-11-30T04:18:00.000Z")
    expect(iso(nextRun({ kind: "weekly", time: "09:00", days: [1] }, MSK, THURSDAY))).toBe("2026-11-30T06:00:00.000Z")
    // Tuesday and Saturday: the nearer one first, then the other.
    expect(upcomingRuns({ kind: "weekly", time: "09:00", days: [6, 2] }, MSK, THURSDAY, 3).map(iso)).toEqual([
      "2026-11-28T06:00:00.000Z", "2026-12-01T06:00:00.000Z", "2026-12-05T06:00:00.000Z",
    ])
    // The weekday is the zone's: Monday 01:00 in Tokyo is still Sunday in UTC.
    expect(iso(nextRun({ kind: "weekly", time: "01:00", days: [1] }, "Asia/Tokyo", THURSDAY))).toBe("2026-11-29T16:00:00.000Z")
  })

  it("runs monthly on the day, or on the last day of a shorter month", () => {
    const monthly: ScheduleSpec = { kind: "monthly", time: "10:00", day: 31 }
    expect(upcomingRuns(monthly, "UTC", at("2027-01-31T10:00:00Z"), 4).map(iso)).toEqual([
      "2027-02-28T10:00:00.000Z", "2027-03-31T10:00:00.000Z", "2027-04-30T10:00:00.000Z", "2027-05-31T10:00:00.000Z",
    ])
    // A leap year keeps 29 February.
    expect(iso(nextRun({ kind: "monthly", time: "10:00", day: 30 }, "UTC", at("2028-01-30T10:00:00Z")))).toBe("2028-02-29T10:00:00.000Z")
    expect(iso(nextRun({ kind: "monthly", time: "09:00", day: 1 }, MSK, THURSDAY))).toBe("2026-12-01T06:00:00.000Z")
    // Across the year's end.
    expect(iso(nextRun({ kind: "monthly", time: "09:00", day: 5 }, "UTC", at("2026-12-05T09:00:00Z")))).toBe("2027-01-05T09:00:00.000Z")
  })

  it("keeps the wall-clock time across daylight saving changes", () => {
    const nine: ScheduleSpec = { kind: "daily", time: "09:00" }
    // New York falls back on 7 November 2027: 09:00 is 13:00 UTC before, 14:00 UTC after.
    expect(upcomingRuns(nine, NY, at("2027-11-05T20:00:00Z"), 3).map(iso)).toEqual([
      "2027-11-06T13:00:00.000Z", "2027-11-07T14:00:00.000Z", "2027-11-08T14:00:00.000Z",
    ])
    // Berlin springs forward on 28 March 2027: 09:00 is 08:00 UTC before, 07:00 UTC after.
    expect(upcomingRuns(nine, BERLIN, at("2027-03-26T20:00:00Z"), 3).map(iso)).toEqual([
      "2027-03-27T08:00:00.000Z", "2027-03-28T07:00:00.000Z", "2027-03-29T07:00:00.000Z",
    ])
  })

  it("runs a time inside the spring gap after it, and a time that happens twice once", () => {
    const halfPastTwo: ScheduleSpec = { kind: "daily", time: "02:30" }
    // 02:30 does not exist in Berlin on 28 March 2027: it runs at 03:30 local (01:30 UTC), then at 02:30 again.
    expect(upcomingRuns(halfPastTwo, BERLIN, at("2027-03-27T12:00:00Z"), 2).map(iso)).toEqual(["2027-03-28T01:30:00.000Z", "2027-03-29T00:30:00.000Z"])
    // 02:30 happens twice on 31 October 2027: one run that day, the next one a day later.
    const runs = upcomingRuns(halfPastTwo, BERLIN, at("2027-10-30T12:00:00Z"), 2)
    expect(new Date(runs[0]!).toISOString().slice(0, 10)).toBe("2027-10-31")
    expect(iso(runs[1]!)).toBe("2027-11-01T01:30:00.000Z")
  })

  it("runs every N hours on the wall clock, counted from the start time", () => {
    const six: ScheduleSpec = { kind: "hours", every: 6, time: "08:00" }
    // 02:00, 08:00, 14:00, 20:00 Moscow.
    expect(upcomingRuns(six, MSK, THURSDAY, 4).map(iso)).toEqual([
      "2026-11-26T11:00:00.000Z", "2026-11-26T17:00:00.000Z", "2026-11-26T23:00:00.000Z", "2026-11-27T05:00:00.000Z",
    ])
    expect(iso(nextRun({ kind: "hours", every: 1, time: "00:30" }, "UTC", THURSDAY))).toBe("2026-11-26T10:30:00.000Z")
  })

  it("«каждые N часов» keeps the same gap across midnight: only steps that divide the day are offered", () => {
    for (const every of HOUR_STEPS) {
      const runs = upcomingRuns({ kind: "hours", every, time: "08:30" }, "UTC", THURSDAY, Math.ceil(72 / every))
      const gaps = new Set(runs.slice(1).map((run, index) => run - runs[index]!))
      expect([...gaps], `every ${every} h`).toEqual([every * 3_600_000])
    }
    // 5, 7, 13 would restart at 00:00 with a shorter gap (and more paid runs): refused.
    for (const every of [5, 7, 9, 10, 13, 23, 24, 0]) {
      expect(() => normalizeSchedule({ kind: "hours", every, time: "08:30" }), `every ${every} h`).toThrowError(ScheduleError)
    }
  })

  it("reads a five-field cron line", () => {
    expect(iso(nextRun({ kind: "cron", cron: "0 9 * * 1" }, "UTC", THURSDAY))).toBe("2026-11-30T09:00:00.000Z")
    expect(iso(nextRun({ kind: "cron", cron: "*/15 * * * *" }, "UTC", at("2026-11-26T10:07:00Z")))).toBe("2026-11-26T10:15:00.000Z")
    expect(iso(nextRun({ kind: "cron", cron: "30 8 1,15 * *" }, MSK, THURSDAY))).toBe("2026-12-01T05:30:00.000Z")
    // Sunday as 0 or 7; a range with a step.
    expect(parseCron("0 0 * * 7")?.weekdays).toEqual([0])
    expect(parseCron("0 8-18/5 * * *")?.hours).toEqual([8, 13, 18])
    // A date that never comes.
    expect(nextRun({ kind: "cron", cron: "0 0 31 2 *" }, "UTC", THURSDAY)).toBeNull()
    for (const bad of ["", "* * * *", "61 * * * *", "a b c d e", "*/0 * * * *", "5-1 * * * *"]) expect(parseCron(bad)).toBeNull()
  })

  it("refuses a schedule that cannot run, naming the bad part", () => {
    const code = (spec: ScheduleSpec) => { try { normalizeSchedule(spec); return null } catch (error) { return (error as ScheduleError).code } }
    expect(code({ kind: "daily", time: "25:00" })).toBe("time")
    expect(code({ kind: "weekly", time: "09:00", days: [] })).toBe("days")
    expect(code({ kind: "monthly", time: "09:00", day: 32 })).toBe("day")
    expect(code({ kind: "hours", every: 24, time: "09:00" })).toBe("every")
    expect(code({ kind: "cron", cron: "every day" })).toBe("cron")
    expect(normalizeSchedule({ kind: "weekly", time: "9:05", days: [5, 1, 5] })).toEqual({ kind: "weekly", time: "09:05", days: [1, 5] })
  })
})

describe("the schedule line", () => {
  it("reads in Russian the way the owner would say it", () => {
    expect(describeSchedule({ kind: "weekdays", time: "07:18" }, ru)).toBe("По будням в 7:18")
    expect(describeSchedule({ kind: "daily", time: "07:47" }, ru)).toBe("Ежедневно в 7:47")
    expect(describeSchedule({ kind: "weekly", time: "09:00", days: [1] }, ru)).toBe("Еженедельно: пн, в 9:00")
    // Monday first, whatever the stored order.
    expect(describeSchedule({ kind: "weekly", time: "18:00", days: [0, 3, 1] }, ru)).toBe("Еженедельно: пн, ср, вс, в 18:00")
    expect(describeSchedule({ kind: "monthly", time: "10:00", day: 5 }, ru)).toBe("Ежемесячно: 5-го, в 10:00")
    expect(describeSchedule({ kind: "hours", every: 1, time: "00:00" }, ru)).toBe("Каждый час")
    expect(describeSchedule({ kind: "hours", every: 4, time: "00:00" }, ru)).toBe("Каждые 4 часа")
    expect(describeSchedule({ kind: "hours", every: 6, time: "00:00" }, ru)).toBe("Каждые 6 часов")
    expect(describeSchedule({ kind: "cron", cron: "0 9 * * 1" }, ru)).toBe("По cron: 0 9 * * 1")
  })
})
