import { beforeEach, describe, expect, it, vi } from "vitest"
import { isGitAvailable, isGitMissingError, resetGitAvailabilityForTests } from "../git-available"

beforeEach(() => resetGitAvailabilityForTests())

describe("git preflight", () => {
  it("answers false for a machine without Git, and asks again next time", async () => {
    const probe = vi.fn(async () => false)
    expect(await isGitAvailable(probe)).toBe(false)
    expect(await isGitAvailable(probe)).toBe(false)
    expect(probe).toHaveBeenCalledTimes(2)
  })
  it("treats a failing probe as no Git", async () => {
    expect(await isGitAvailable(async () => { throw new Error("boom") })).toBe(false)
  })
  it("recognises the raw ENOENT of a missing git executable", () => {
    expect(isGitMissingError(Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" }))).toBe(true)
    expect(isGitMissingError(new Error("Error: spawn git ENOENT\n    at ChildProcess._handle.onexit"))).toBe(true)
    expect(isGitMissingError(Object.assign(new Error("ENOENT: no such file or directory, open '/x/y'"), { code: "ENOENT" }))).toBe(false)
    expect(isGitMissingError(new Error("fatal: not a git repository"))).toBe(false)
    expect(isGitMissingError(undefined)).toBe(false)
  })
})
