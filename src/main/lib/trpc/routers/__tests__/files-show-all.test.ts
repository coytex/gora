import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { filesRouter, invalidateFileList, scanDirectory } from "../files"

let root: string
const caller = filesRouter.createCaller({ getWindow: () => null, identity: { kind: "local-renderer", windowId: null } } as any)

beforeEach(async () => {
  invalidateFileList()
  root = await mkdtemp(join(tmpdir(), "gora-files-all-"))
  for (const rel of ["tool.exe", "lib.dll", "app.log", "yarn.lock", ".env", ".DS_Store", "readme.md"]) await writeFile(join(root, rel), "x")
  await writeFile(join(root, "bin.dat"), Buffer.from([0, 1, 2, 0, 255]))
  for (const rel of ["node_modules/x", "dist/y", ".hidden/z", ".git/HEAD", "src/a.ts"]) {
    await mkdir(join(root, rel, ".."), { recursive: true })
    await writeFile(join(root, rel), "x")
  }
  await symlink(join(root, "readme.md"), join(root, "link-file"))
  await symlink(join(root, "src"), join(root, "link-dir"))
  await symlink(join(root, "missing-target"), join(root, "link-broken"))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe("files.listDir shows everything", () => {
  it("lists every file and folder except .git, folders first", async () => {
    const { entries } = await caller.listDir({ projectPath: root })
    const byName = new Map(entries.map((e) => [e.name, e]))
    for (const name of ["tool.exe", "lib.dll", "app.log", "yarn.lock", ".env", ".DS_Store", "node_modules", "dist", ".hidden", "src"]) {
      expect(byName.has(name), name).toBe(true)
    }
    expect(byName.has(".git")).toBe(false)
    const firstFile = entries.findIndex((e) => e.type === "file")
    expect(entries.slice(0, firstFile).every((e) => e.type === "folder")).toBe(true)
    expect(entries.slice(firstFile).every((e) => e.type === "file")).toBe(true)
  })

  it("dims formerly ignored entries and leaves ordinary ones alone", async () => {
    const { entries } = await caller.listDir({ projectPath: root })
    const muted = (n: string) => entries.find((e) => e.name === n)?.muted
    for (const n of ["tool.exe", "lib.dll", "app.log", ".DS_Store", "node_modules", "dist", ".hidden"]) expect(muted(n), n).toBe(true)
    for (const n of ["yarn.lock", ".env", "readme.md", "src"]) expect(muted(n), n).toBeUndefined()
  })

  it("lists the content of build and hidden folders when opened", async () => {
    expect((await caller.listDir({ projectPath: root, dir: "node_modules" })).entries.map((e) => e.name)).toEqual(["x"])
    expect((await caller.listDir({ projectPath: root, dir: ".hidden" })).entries.map((e) => e.name)).toEqual(["z"])
  })

  it("resolves symlink targets; a broken link is a file", async () => {
    const { entries } = await caller.listDir({ projectPath: root })
    const get = (n: string) => entries.find((e) => e.name === n)
    expect(get("link-file")).toMatchObject({ type: "file", link: true })
    expect(get("link-dir")).toMatchObject({ type: "folder", link: true })
    expect(get("link-broken")).toMatchObject({ type: "file", link: true })
  })
})

describe("scanDirectory finds files by name whatever the extension", () => {
  it("includes binaries, logs and dotfiles but skips generated trees", async () => {
    const { entries } = await scanDirectory(root)
    const paths = entries.map((e) => e.path)
    for (const p of ["tool.exe", "lib.dll", "app.log", "yarn.lock", ".env", ".DS_Store", "src/a.ts", "link-file"]) expect(paths, p).toContain(p)
    expect(paths.some((p) => p.startsWith("node_modules/") || p.startsWith("dist/") || p.startsWith(".git/"))).toBe(false)
  })

  it("does not walk through a linked folder", async () => {
    const { entries } = await scanDirectory(root)
    expect(entries.map((e) => e.path)).not.toContain("link-dir/a.ts")
  })
})

describe("opening a binary file", () => {
  it("is reported as binary, not read as text", async () => {
    const exe = await caller.readTextFile({ filePath: join(root, "bin.dat") })
    expect(exe).toMatchObject({ ok: false, reason: "binary", byteLength: 5 })
  })
})
