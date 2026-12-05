import { describe, expect, it } from "vitest"
import { elapsedLabel, formatWaiting } from "./model"

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

describe("a waiting task reads as «ждёт …», not as a stopwatch", () => {
  it("picks minutes, hours or days with Russian plurals", () => {
    expect(formatWaiting(20_000)).toBe("ждёт меньше минуты")
    expect(formatWaiting(1 * MIN)).toBe("ждёт 1 минуту")
    expect(formatWaiting(5 * MIN)).toBe("ждёт 5 минут")
    expect(formatWaiting(3 * HOUR)).toBe("ждёт 3 часа")
    expect(formatWaiting(11 * HOUR)).toBe("ждёт 11 часов")
    expect(formatWaiting(167 * HOUR + 15 * MIN)).toBe("ждёт 6 дней")
    expect(formatWaiting(7 * DAY)).toBe("ждёт 7 дней")
    expect(formatWaiting(21 * DAY)).toBe("ждёт 21 день")
  })

  it("only queued and answer-waiting tasks use it; running and finished ones keep the elapsed time", () => {
    expect(elapsedLabel("queued", 7 * DAY)).toBe("ждёт 7 дней")
    expect(elapsedLabel("needs_input", 2 * HOUR)).toBe("ждёт 2 часа")
    expect(elapsedLabel("running", 3 * MIN)).toBe("3 мин 00 с")
    expect(elapsedLabel("done", 3 * MIN)).toBe("3 мин 00 с")
  })
})
