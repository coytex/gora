import { expect, it } from "vitest"
import { claudeThinkingOptions } from "../config"

it("a spoken turn has no thinking unless the client sent a budget", () => {
  expect(claudeThinkingOptions(undefined, true)).toEqual({ thinking: { type: "disabled" } })
  expect(claudeThinkingOptions(0, true)).toEqual({ thinking: { type: "disabled" } })
  expect(claudeThinkingOptions(4000, true)).toEqual({ maxThinkingTokens: 4000 })
})

it("a text turn: «Выкл» disables thinking, a budget is sent, an adaptive model gets nothing (it decides)", () => {
  expect(claudeThinkingOptions(0, false)).toEqual({ thinking: { type: "disabled" } })
  expect(claudeThinkingOptions(32_000, false)).toEqual({ maxThinkingTokens: 32_000 })
  expect(claudeThinkingOptions(undefined, false)).toEqual({})
})
