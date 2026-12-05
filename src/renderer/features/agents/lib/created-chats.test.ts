import { afterEach, describe, expect, it } from "vitest"
import { shouldClearStaleSelectedWorkspace } from "../../../../shared/workspace-lifecycle"
import { markChatCreated, pendingCreatedChatIds, resetCreatedChatsForTests } from "./created-chats"

afterEach(resetCreatedChatsForTests)

describe("a chat created a moment ago", () => {
  it("is not dropped as stale while the list has not caught up", () => {
    markChatCreated("new", 1_000)
    const input = { selectedWorkspaceId: "new", activeWorkspaceIds: ["old"], activeWorkspacesLoaded: true }
    expect(shouldClearStaleSelectedWorkspace(input)).toBe(true)
    expect(shouldClearStaleSelectedWorkspace({ ...input, pendingWorkspaceIds: pendingCreatedChatIds(2_000) })).toBe(false)
  })

  it("is forgotten after a while, so a chat that really is gone is still cleared", () => {
    markChatCreated("new", 1_000)
    expect(pendingCreatedChatIds(1_000 + 19_000)).toEqual(["new"])
    expect(pendingCreatedChatIds(1_000 + 21_000)).toEqual([])
  })
})
