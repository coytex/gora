import { describe, expect, it } from "vitest"
import { nextOccurrence, occurrencesBetween, parseRRule, recurrenceToRRule } from "../recurrence"

const at = (iso: string) => new Date(iso).getTime()
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString())

describe("recurrence", () => {
  it("parses the supported subset and refuses the rest", () => {
    expect(parseRRule("RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR;COUNT=4")).toMatchObject({ freq: "WEEKLY", interval: 2, byDay: [1, 5], count: 4 })
    expect(() => parseRRule("FREQ=HOURLY")).toThrow()
    expect(() => parseRRule("FREQ=WEEKLY;BYDAY=XX")).toThrow()
    expect(recurrenceToRRule("weekdays")).toBe("FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR")
    expect(recurrenceToRRule("weekly", 3)).toBe("FREQ=WEEKLY;BYDAY=WE")
    expect(recurrenceToRRule("none")).toBeNull()
  })

  it("keeps wall-clock time across DST in the reminder's zone", () => {
    // 2026-03-28 09:00 Berlin (CET, UTC+1) → next day is CEST (UTC+2), still 09:00 local.
    expect(iso(nextOccurrence("FREQ=DAILY", at("2026-03-28T08:00:00Z"), "Europe/Berlin"))).toBe("2026-03-29T07:00:00.000Z")
    expect(iso(nextOccurrence("FREQ=DAILY;INTERVAL=3", at("2026-10-23T06:00:00Z"), "Europe/Moscow"))).toBe("2026-10-26T06:00:00.000Z")
  })

  it("steps weekly by weekday and interval", () => {
    // Fri 2026-10-23 → Mon 26 → Fri 30
    const rule = "FREQ=WEEKLY;BYDAY=MO,FR"
    const fri = at("2026-10-23T07:00:00Z")
    const mon = nextOccurrence(rule, fri, "UTC")
    expect(iso(mon)).toBe("2026-10-26T07:00:00.000Z")
    expect(iso(nextOccurrence(rule, mon!, "UTC", 2, fri))).toBe("2026-10-30T07:00:00.000Z")
    expect(iso(nextOccurrence("FREQ=WEEKLY;INTERVAL=2", fri, "UTC"))).toBe("2026-11-06T07:00:00.000Z")
  })

  it("clamps monthly to short months and honours COUNT/UNTIL", () => {
    const jan31 = at("2026-01-31T10:00:00Z")
    const feb = nextOccurrence("FREQ=MONTHLY", jan31, "UTC")
    expect(iso(feb)).toBe("2026-02-28T10:00:00.000Z")
    expect(iso(nextOccurrence("FREQ=MONTHLY", feb!, "UTC", 2, jan31))).toBe("2026-03-31T10:00:00.000Z")
    expect(nextOccurrence("FREQ=DAILY;COUNT=2", jan31, "UTC", 2)).toBeNull()
    expect(nextOccurrence("FREQ=DAILY;UNTIL=20260131", jan31, "UTC")).toBeNull()
    expect(occurrencesBetween("FREQ=DAILY", jan31, at("2026-02-02T00:00:00Z"), at("2026-02-04T23:00:00Z"), "UTC").map(iso))
      .toEqual(["2026-02-02T10:00:00.000Z", "2026-02-03T10:00:00.000Z", "2026-02-04T10:00:00.000Z"])
  })
})
