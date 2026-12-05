import { describe, expect, it } from "vitest"
import { agentChatDate } from "./agent-date"

const now = new Date(2026, 10, 28, 15, 0).getTime()
describe("agentChatDate", () => {
  it("reads a time today, 'yesterday', a day this year and a full date before", () => {
    expect(agentChatDate(new Date(2026, 10, 28, 14, 5).getTime(), now)).toMatch(/14:05/)
    expect(agentChatDate(new Date(2026, 10, 27, 23, 0).getTime(), now)).toBe("вчера")
    expect(agentChatDate(new Date(2026, 9, 3, 10, 0).getTime(), now)).toMatch(/^3 окт/)
    expect(agentChatDate(new Date(2025, 10, 28, 10, 0).getTime(), now)).toBe("28.11.2025")
    expect(agentChatDate(0, now)).toBe("")
  })
})
