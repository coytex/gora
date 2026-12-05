import { describe, expect, it } from "vitest"
import { pickAdvice } from "../marginalia"
import type { TodayTip } from "../today-types"

const tip = (kind: string, body: string): TodayTip => ({ kind, body, actions: [{ type: "open", section: "goals", label: "Открыть" }] }) as unknown as TodayTip

describe("pickAdvice", () => {
  it("shows today's AI tip and ignores rule tips", () => {
    const ai = tip("ai", "Принять креатин")
    expect(pickAdvice([tip("rule", "Правило"), ai], "Совет со вчера")).toEqual({ body: "Принять креатин", actions: ai.actions, tip: ai })
  })

  it("falls back to yesterday's recommendation, as the same single block", () => {
    expect(pickAdvice([tip("rule", "Правило")], "Принять креатин")).toEqual({ body: "Принять креатин", actions: [], tip: null })
  })

  it("has nothing to say without either", () => {
    expect(pickAdvice([], null)).toBeNull()
    expect(pickAdvice([tip("rule", "Правило")], undefined)).toBeNull()
  })
})
