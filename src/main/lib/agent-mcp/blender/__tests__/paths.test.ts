import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { canonical, importFormatOf, isInside, PathValidationError, resolveInside, safeName } from "../paths"

const root = mkdtempSync(join(tmpdir(), "gora-paths-"))
const project = join(root, "project")
const tools = join(root, "tools")
const outside = join(root, "outside")
for (const dir of [project, tools, outside]) mkdirSync(dir, { recursive: true })
writeFileSync(join(outside, "secret.glb"), "x")
symlinkSync(outside, join(project, "escape"))
symlinkSync(join(outside, "secret.glb"), join(project, "link.glb"))
symlinkSync(join(outside, "not-there.glb"), join(project, "dangling.glb"))
symlinkSync(join(project, "nowhere-inside.glb"), join(project, "dangling-inside.glb"))
symlinkSync(join(project, "loop-b"), join(project, "loop-a"))
symlinkSync(join(project, "loop-a"), join(project, "loop-b"))

describe("safeName", () => {
  it("accepts plain stems and strips .blend", () => {
    expect(safeName("scene", "x")).toBe("scene")
    expect(safeName("my-scene_2.v1.blend", "x")).toBe("my-scene_2.v1")
    expect(safeName(undefined, "fallback")).toBe("fallback")
    expect(safeName("  ", "fallback")).toBe("fallback")
  })
  it.each(["../evil", "a/b", "a\\b", ".hidden", "-flag", "a..b", "x".repeat(65), "nul\0", "a b"])("refuses %j", (value) => {
    expect(() => safeName(value, "x")).toThrow(PathValidationError)
  })
})

describe("resolveInside", () => {
  it("accepts files inside a root, absolute or relative to the base", () => {
    expect(resolveInside([project], join(project, "a", "b.glb"), project)).toBe(canonical(join(project, "a", "b.glb")))
    expect(resolveInside([project], "models/b.glb", project)).toBe(canonical(join(project, "models", "b.glb")))
    expect(resolveInside([project, tools], join(tools, "5.2.4", "x.glb"), project)).toBe(canonical(join(tools, "5.2.4", "x.glb")))
  })
  it("refuses everything outside, including .. and sibling prefixes", () => {
    expect(() => resolveInside([project], "../outside/secret.glb", project)).toThrow(/outside the allowed/)
    expect(() => resolveInside([project], join(root, "project-evil", "a.glb"), project)).toThrow(/outside the allowed/)
    expect(() => resolveInside([project], "/etc/passwd", project)).toThrow(/outside the allowed/)
    expect(() => resolveInside([project], join(tools, "a.glb"), project)).toThrow(/outside the allowed/)
  })
  it("resolves symlinks first: a link inside the project cannot lead out of it", () => {
    expect(() => resolveInside([project], join(project, "escape", "secret.glb"), project)).toThrow(/outside the allowed/)
    expect(() => resolveInside([project], join(project, "link.glb"), project)).toThrow(/outside the allowed/)
    expect(() => resolveInside([project], join(project, "escape", "new-file.glb"), project)).toThrow(/outside the allowed/)
  })
  it("refuses a dangling symlink (it looks like a missing file but a write would create its target elsewhere)", () => {
    expect(() => resolveInside([project], join(project, "dangling.glb"), project)).toThrow(/missing target/)
    expect(() => resolveInside([project], "dangling-inside.glb", project)).toThrow(/missing target/)
    expect(() => resolveInside([project], join(project, "loop-a"), project)).toThrow(/missing target/)
    expect(() => canonical(join(project, "dangling.glb", "sub", "x.glb"))).toThrow(PathValidationError)
  })
  it("refuses empty paths and NUL bytes", () => {
    expect(() => resolveInside([project], "", project)).toThrow(/empty/)
    expect(() => resolveInside([project], "a\0b", project)).toThrow(/NUL/)
  })
})

describe("isInside / importFormatOf", () => {
  it("compares whole path segments", () => {
    expect(isInside("/a/b", "/a/b")).toBe(true)
    expect(isInside("/a/b", "/a/b/c")).toBe(true)
    expect(isInside("/a/b", "/a/bc")).toBe(false)
    expect(isInside("/a/b", "/a")).toBe(false)
  })
  it("maps extensions to formats and refuses the rest", () => {
    expect(importFormatOf("/x/Model.GLB")).toBe("glb")
    expect(importFormatOf("/x/a.fbx")).toBe("fbx")
    expect(() => importFormatOf("/x/a.exe")).toThrow(/Cannot import/)
    expect(() => importFormatOf("/x/noext")).toThrow(/Cannot import/)
  })
})
