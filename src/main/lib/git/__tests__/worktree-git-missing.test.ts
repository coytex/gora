import { describe, expect, it, vi } from "vitest"

vi.mock("../git-available", async importOriginal => ({ ...(await importOriginal<typeof import("../git-available")>()), isGitAvailable: async () => false }))

import { createWorktreeForChat } from "../worktree"

describe("creating a chat's worktree without Git installed", () => {
  it("fails with a code the window turns into a clear message, not a raw ENOENT", async () => {
    const result = await createWorktreeForChat("/does/not/matter", "proj", "chat-1")
    expect(result).toMatchObject({ success: false, code: "git-not-found" })
    expect(result.error).not.toMatch(/ENOENT|at /)
  })
})
