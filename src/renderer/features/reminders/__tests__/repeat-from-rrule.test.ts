import { describe, expect, it } from "vitest"
import { repeatFromRRule } from "../reminder-schedule"

describe("repeatFromRRule", () => {
  it("maps stored rules back to the UI presets", () => {
    expect(repeatFromRRule(null)).toBe("none")
    expect(repeatFromRRule("FREQ=DAILY")).toBe("daily")
    expect(repeatFromRRule("RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR")).toBe("weekdays")
    expect(repeatFromRRule("FREQ=WEEKLY;BYDAY=FR")).toBe("weekly")
    expect(repeatFromRRule("FREQ=WEEKLY")).toBe("weekly")
    expect(repeatFromRRule("FREQ=MONTHLY")).toBe("monthly")
    expect(repeatFromRRule("FREQ=YEARLY")).toBe("yearly")
    expect(repeatFromRRule("FREQ=DAILY;INTERVAL=2")).toBe("custom")
    expect(repeatFromRRule("FREQ=WEEKLY;BYDAY=MO,WE")).toBe("custom")
  })
})
