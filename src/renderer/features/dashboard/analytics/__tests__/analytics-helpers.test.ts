import { describe, expect, it } from "vitest"
import { dayTitle, factsLine, footerLine, generatedLine, indexCells, relativeDay, shiftYmd, stripDays, yesterdayYmd } from "../analytics-helpers"

const now = new Date(2026, 9, 25, 10, 0)

describe("analytics helpers", () => {
  it("dates", () => {
    expect(yesterdayYmd(now)).toBe("2026-10-24")
    expect(shiftYmd("2026-11-01", -1)).toBe("2026-10-31")
    expect(dayTitle("2026-10-24", now)).toBe("Суббота, 24 октября")
    expect(dayTitle("2025-12-31", now)).toMatch(/^Среда, 31 декабря 2025/)
    expect(relativeDay("2026-10-24", now)).toBe("Вчера")
    expect(relativeDay("2026-10-20", now)).toBeNull()
    expect(stripDays("2026-10-25", 3)).toEqual(["2026-10-23", "2026-10-24", "2026-10-25"])
  })

  it("leaves unknown indices out instead of showing zero", () => {
    expect(indexCells({ mood: 7.25, energy: null, stress: 0, focus: 8 })).toEqual([
      { key: "mood", label: "Настроение", value: "7,3", fraction: 0.73 },
      { key: "stress", label: "Стресс", value: "0", fraction: 0 },
      { key: "focus", label: "Фокус", value: "8", fraction: 0.8 },
    ])
  })

  it("facts line shows only what happened", () => {
    expect(factsLine({ diary: 2, habitsDone: 4, habitsScheduled: 5, tasks: 0, agents: 1, people: 0 })).toBe("2 записи · привычки 4 из 5 · 1 агент")
    expect(factsLine({ diary: 0, habitsDone: 0, habitsScheduled: 0, tasks: 0, agents: 0, people: 0 })).toBeNull()
  })

  it("generated line", () => {
    expect(generatedLine(new Date(2026, 9, 25, 0, 41).getTime(), now)).toBe("Собрано в 00:41")
    expect(generatedLine(new Date(2026, 9, 24, 9, 5).getTime(), now)).toBe("Собрано 24 октября в 09:05")
  })

  it("footer line is sentence case throughout", () => {
    expect(footerLine("привычки 4 из 5 · 1 агент", "Собрано в 00:41")).toBe("Привычки 4 из 5 · 1 агент · собрано в 00:41")
    expect(footerLine("2 записи", "Собрано в 00:41")).toBe("2 записи · собрано в 00:41")
    expect(footerLine(null, "Собрано в 00:41")).toBe("Собрано в 00:41")
  })
})
