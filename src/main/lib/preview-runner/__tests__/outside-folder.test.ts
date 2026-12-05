import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { outsideFolder } from "../process"

describe("outsideFolder: where a preview is really served from", () => {
  const base = mkdtempSync(join(tmpdir(), "gora-outside-"))
  const project = join(base, "project")
  const web = join(project, "apps", "web")
  const copy = join(base, "tmp", "chat-1", "demo")
  mkdirSync(web, { recursive: true })
  mkdirSync(copy, { recursive: true })
  symlinkSync(project, join(base, "link"))
  afterAll(() => rmSync(base, { recursive: true, force: true }))

  it("a folder inside the project (a monorepo app) is not outside", () => {
    expect(outsideFolder(web, project)).toBe(false)
    expect(outsideFolder(project, project)).toBe(false)
  })

  it("a temp copy of another branch is outside", () => {
    expect(outsideFolder(join(copy), project)).toBe(true)
    expect(outsideFolder(base, project)).toBe(true)
  })

  it("symlinks resolve; the filesystem root and missing folders say nothing", () => {
    expect(outsideFolder(web, join(base, "link"))).toBe(false)
    expect(outsideFolder("/", project)).toBe(false)
    expect(outsideFolder(join(base, "missing"), project)).toBe(false)
  })

  it("a sibling whose name starts like the project is outside", () => {
    const sibling = join(base, "project-old")
    mkdirSync(sibling)
    expect(outsideFolder(sibling, project)).toBe(true)
  })
})
