import { describe, expect, it } from "vitest"
import { absoluteInWorktree, relativeToWorktree } from "./files-model"

describe("relativeToWorktree", () => {
  it("cuts the worktree prefix", () => {
    expect(relativeToWorktree("/w/gora/src/a.ts", "/w/gora")).toBe("src/a.ts")
    expect(relativeToWorktree("/w/gora/src/a.ts", "/w/gora/")).toBe("src/a.ts")
  })

  it("is null outside the worktree, and for a sibling with the same prefix", () => {
    expect(relativeToWorktree("/other/a.ts", "/w/gora")).toBeNull()
    expect(relativeToWorktree("/w/gora-two/a.ts", "/w/gora")).toBeNull()
  })
})

describe("absoluteInWorktree", () => {
  it("keeps an absolute path", () => {
    expect(absoluteInWorktree("/w/gora/src/a.ts", "/w/gora")).toBe("/w/gora/src/a.ts")
  })

  it("puts a relative path in the worktree, with or without a trailing slash", () => {
    expect(absoluteInWorktree("src/a.ts", "/w/gora")).toBe("/w/gora/src/a.ts")
    expect(absoluteInWorktree("src/a.ts", "/w/gora/")).toBe("/w/gora/src/a.ts")
  })
})
