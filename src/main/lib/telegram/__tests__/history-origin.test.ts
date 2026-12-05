/** telegram_history is offered only while the run answers into the group it came from. */
import { beforeEach, describe, expect, it, vi } from "vitest"

const f = vi.hoisted(() => ({ followers: [] as string[] }))
vi.mock("../../runs/registry", () => ({
  getRunRegistry: () => ({ activeForSubChat: () => null, get: (id: string) => (id === "r1" ? { id: "r1", chatId: "c1", clientMessageId: "tg:-100500:7" } : null) }),
}))
vi.mock("../service", () => ({ getTelegramService: () => ({ chatKeysFollowing: () => f.followers, isEnabled: () => true }) }))

import { groupOriginOf } from "../tool"

describe("groupOriginOf", () => {
  beforeEach(() => { f.followers = [] })
  const ctx = { chatId: "c1", runId: "r1" }
  it("is the group the run was started from while only that group follows it", () => {
    f.followers = ["-100500"]
    expect(groupOriginOf(ctx)).toBe("-100500")
    f.followers = []
    expect(groupOriginOf(ctx)).toBe("-100500")
  })
  it("is null once another chat's message joined the run (its answer would go there too)", () => {
    f.followers = ["-100500", "-100777"]
    expect(groupOriginOf(ctx)).toBeNull()
  })
})
