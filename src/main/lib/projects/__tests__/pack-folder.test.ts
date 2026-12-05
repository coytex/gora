/**
 * What of a Mac folder travels to the server: git's view (tracked + untracked
 * but not ignored) plus `.git` for a repository; everything but dependency and
 * build caches otherwise; only symlinks that stay inside.
 */
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { packProjectFolder, planProjectFolder } from "../pack-folder"
import { extractTarGz } from "../tar"

let tmp: string
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), "gora-pack-")) })
afterEach(() => { rmSync(tmp, { recursive: true, force: true }) })

function write(root: string, rel: string, text = rel) {
  const path = join(root, ...rel.split("/"))
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(path, text)
}
const paths = (plan: Awaited<ReturnType<typeof planProjectFolder>>) => plan.entries.map((entry) => entry.path)
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { cwd, stdio: "pipe" })

describe("planProjectFolder", () => {
  it("plain folder: everything except dependency/build caches and Mac noise; inside symlinks only", async () => {
    const root = join(tmp, "plain")
    write(root, "src/index.ts")
    write(root, "node_modules/left-pad/index.js")
    write(root, "dist/bundle.js")
    write(root, ".venv/bin/python")
    write(root, ".DS_Store")
    write(root, "docs/.DS_Store")
    write(root, ".env.example")
    mkdirSync(join(root, "assets", "empty"), { recursive: true })
    symlinkSync("src/index.ts", join(root, "entry.ts"))
    symlinkSync("../../etc/passwd", join(root, "escape"))
    symlinkSync("/etc/passwd", join(root, "absolute"))
    const plan = await planProjectFolder(root)
    expect(plan.isGitRepo).toBe(false)
    expect(paths(plan).sort()).toEqual([".env.example", "assets", "assets/empty", "docs", "entry.ts", "src", "src/index.ts"])
  })

  it("git repository: ls-files -co --exclude-standard plus the .git directory, so history travels", async () => {
    const root = join(tmp, "repo")
    mkdirSync(root)
    git(root, "init", "-q")
    write(root, ".gitignore", "build-output/\n*.log\n")
    write(root, "app.py")
    write(root, "build-output/x.bin")
    write(root, "debug.log")
    write(root, "notes-untracked.md")
    git(root, "add", ".gitignore", "app.py")
    git(root, "commit", "-qm", "first")
    const plan = await planProjectFolder(root)
    expect(plan.isGitRepo).toBe(true)
    const listed = paths(plan)
    expect(listed).toEqual(expect.arrayContaining([".gitignore", "app.py", "notes-untracked.md", ".git", ".git/HEAD"]))
    expect(listed.some((path) => path.startsWith("build-output"))).toBe(false)
    expect(listed).not.toContain("debug.log")

    // The packed copy is a working repository with the commit.
    const archive = join(tmp, "repo.tar.gz")
    await packProjectFolder(root, archive)
    const dest = join(tmp, "unpacked")
    mkdirSync(dest)
    await extractTarGz(archive, dest)
    expect(readFileSync(join(dest, "app.py"), "utf8")).toBe("app.py")
    expect(execFileSync("git", ["-C", dest, "log", "--format=%s"], { encoding: "utf8" }).trim()).toBe("first")
  })

  it("never reads through a tracked directory that was replaced by a symlink (files outside stay on the Mac)", async () => {
    const root = join(tmp, "linked")
    mkdirSync(root)
    git(root, "init", "-q")
    write(root, "app.py")
    write(root, "data/a.txt", "inside")
    write(root, "lib/sub/b.txt", "nested")
    git(root, "add", "app.py", "data/a.txt", "lib/sub/b.txt")
    git(root, "commit", "-qm", "first")
    // Move data/ and lib/ off the folder and leave symlinks behind (relative and absolute).
    const outside = join(tmp, "outside")
    mkdirSync(outside)
    renameSync(join(root, "data"), join(outside, "data"))
    renameSync(join(root, "lib"), join(outside, "lib"))
    symlinkSync("../outside/data", join(root, "data"))
    symlinkSync(join(outside, "lib"), join(root, "lib"))
    const listed = paths(await planProjectFolder(root))
    expect(listed).toContain("app.py")
    expect(listed.some((path) => path === "data" || path.startsWith("data/"))).toBe(false)
    expect(listed.some((path) => path === "lib" || path.startsWith("lib/"))).toBe(false)
  })

  it("refuses a file or an empty folder in Russian", async () => {
    write(tmp, "single.txt")
    await expect(planProjectFolder(join(tmp, "single.txt"))).rejects.toThrow(/папку/)
    mkdirSync(join(tmp, "nothing"))
    await expect(planProjectFolder(join(tmp, "nothing"))).rejects.toThrow(/нет файлов/)
  })
})
