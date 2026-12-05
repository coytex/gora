import { afterEach, describe, expect, it, vi } from "vitest"
import {
  isProjectPathAvailable,
  isProjectPathMarkedUnavailable,
  resetProjectRuntimePathsForTests,
  unavailableProjectPaths,
} from "../project-runtime-paths"

afterEach(() => resetProjectRuntimePathsForTests())

describe("project paths on this runtime", () => {
  it("skips a project whose path is missing here, logging once, and marks it", () => {
    const log = vi.fn()
    const present = new Set(["/srv/gora/files/workspaces/app"])
    const isDirectory = (path: string) => present.has(path)
    const macPath = "/Users/owner/code/app"

    expect(isProjectPathAvailable("/srv/gora/files/workspaces/app", { log, isDirectory })).toBe(true)
    expect(isProjectPathAvailable(macPath, { log, isDirectory, purpose: "the Codex MCP probe" })).toBe(false)
    expect(isProjectPathAvailable(macPath, { log, isDirectory, purpose: "the Codex MCP probe" })).toBe(false)
    expect(isProjectPathAvailable(macPath, { log, isDirectory, purpose: "MCP discovery" })).toBe(false)
    expect(log).toHaveBeenCalledOnce()
    expect(log.mock.calls[0]![0]).toContain(`"${macPath}" does not exist on this runtime`)
    expect(log.mock.calls[0]![0]).toContain("the Codex MCP probe")
    expect(unavailableProjectPaths()).toEqual([macPath])
    expect(isProjectPathMarkedUnavailable(macPath)).toBe(true)
    expect(isProjectPathMarkedUnavailable("/srv/gora/files/workspaces/app")).toBe(false)
  })

  it("clears the mark when the path appears (mounted later) and logs that once", () => {
    const log = vi.fn()
    let exists = false
    const isDirectory = () => exists
    expect(isProjectPathAvailable("/mnt/late", { log, isDirectory })).toBe(false)
    exists = true
    expect(isProjectPathAvailable("/mnt/late", { log, isDirectory })).toBe(true)
    expect(isProjectPathAvailable("/mnt/late", { log, isDirectory })).toBe(true)
    expect(unavailableProjectPaths()).toEqual([])
    expect(log).toHaveBeenCalledTimes(2)
    expect(log.mock.calls[1]![0]).toContain("available on this runtime again")
  })

  it("uses the filesystem by default", () => {
    const log = vi.fn()
    expect(isProjectPathAvailable(process.cwd(), { log })).toBe(true)
    expect(isProjectPathAvailable("/definitely/not/here/gora-test", { log })).toBe(false)
    expect(log).toHaveBeenCalledOnce()
  })
})
