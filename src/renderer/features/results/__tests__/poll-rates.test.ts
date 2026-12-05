import { describe, expect, it, vi } from "vitest"

vi.mock("../../../lib/trpc", () => ({ trpc: {}, trpcClient: {} }))
import { AGENT_SNAP_POLL_BACKGROUND_MS, AGENT_SNAP_POLL_ERROR_MS, AGENT_SNAP_POLL_MS, agentSnapPollMs } from "../agent-snap-capture"
import { CHAT_STATES_QUERY_OPTIONS } from "../chat-states-query"

describe("poll rates", () => {
  it("agent screenshots poll fast in a used window, slower hidden or unfocused, slowest when the server fails", () => {
    expect(agentSnapPollMs(false, { hidden: false, hasFocus: () => true })).toBe(AGENT_SNAP_POLL_MS)
    expect(agentSnapPollMs(false, { hidden: true, hasFocus: () => true })).toBe(AGENT_SNAP_POLL_BACKGROUND_MS)
    expect(agentSnapPollMs(false, { hidden: false, hasFocus: () => false })).toBe(AGENT_SNAP_POLL_BACKGROUND_MS)
    expect(agentSnapPollMs(true, { hidden: false, hasFocus: () => true })).toBe(AGENT_SNAP_POLL_ERROR_MS)
    expect(AGENT_SNAP_POLL_BACKGROUND_MS).toBeLessThan(25_000)
  })

  it("chat states poll only while visible and refetch on focus", () => {
    expect(CHAT_STATES_QUERY_OPTIONS).toMatchObject({ refetchIntervalInBackground: false, refetchOnWindowFocus: true })
  })
})
