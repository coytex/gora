// @vitest-environment jsdom
import { expect, it, vi } from "vitest"

vi.mock("../../../contexts/WindowContext", () => ({ getWindowId: () => "main" }))
vi.mock("../../../lib/trpc", () => ({ trpc: {}, trpcClient: {}, trpcUntypedClient: {} }))

import { chatMinFor } from "../../dock/dock-model"
import { MIN_PANE_WIDTH, minPaneRatio } from "./split-view-container"

it("a pane keeps the 300 px the dock budget counts for it", () => {
  expect(MIN_PANE_WIDTH).toBe(300)
  // Four panes need 1200 px: the dock narrows (or goes to level B/C) instead of squeezing them
  expect(chatMinFor(4)).toBe(4 * MIN_PANE_WIDTH)
})

it("minPaneRatio is the pane minimum of the container, never more than half of the pair", () => {
  expect(minPaneRatio(1200, 0.5)).toBeCloseTo(0.25)
  // A container too narrow for two minimums: the pair splits evenly at most
  expect(minPaneRatio(400, 0.5)).toBeCloseTo(0.25)
  expect(minPaneRatio(0, 0.5)).toBeCloseTo(0.25)
})
