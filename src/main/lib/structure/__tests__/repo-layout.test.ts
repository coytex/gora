import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { forgetRepoRoots, resolveRepoRoot } from "../../project-branches/repo-root"
import { copyDirs, detectCheckouts, normaliseRemote, originOfConfig, parseGitFile, primaryBelow } from "../repo-layout"
import { refreshStructure } from "../refresh"
import { setStructureEnabled } from "../kv-store"
import { detectUnits, type DetectFs } from "../units"
import { buildStructureView } from "../view"
import { memoryKv } from "./memory-kv"

/** An in-memory project: file path -> text; a key ending in "/" is an empty folder. */
function memFs(files: Record<string, string>): DetectFs {
  return {
    async readText(rel) { return files[rel] ?? null },
    async listDir(rel) {
      const prefix = rel ? `${rel}/` : ""
      const names = new Map<string, boolean>()
      for (const f of Object.keys(files)) {
        if (!f.startsWith(prefix)) continue
        const rest = f.slice(prefix.length)
        if (rest === "") continue
        const slash = rest.indexOf("/")
        if (slash === rest.length - 1 && rest.length > 1) { names.set(rest.slice(0, slash), true); continue }
        names.set(slash < 0 ? rest : rest.slice(0, slash), slash >= 0)
      }
      return names.size === 0 && rel !== "" ? null : [...names].map(([name, dir]) => ({ name, dir }))
    },
  }
}

const FLASK = "flask==3.0\n"

describe("repo layout from the files git leaves", () => {
  it("reads a .git file as a linked worktree, a submodule or something else", () => {
    expect(parseGitFile("gitdir: /srv/p/code/.git/worktrees/design\n")).toEqual({ gitdir: "/srv/p/code/.git/worktrees/design", kind: "worktree" })
    expect(parseGitFile("gitdir: ../.git/modules/lib")?.kind).toBe("submodule")
    expect(parseGitFile("gitdir: /somewhere/else")?.kind).toBe("other")
    expect(parseGitFile("not git")).toBeNull()
  })

  it("normalises the ssh and https forms of one remote to the same text", () => {
    const forms = ["git@github.com:acme/shop.git", "https://github.com/acme/shop.git", "ssh://git@github.com/acme/shop", "https://user:tok@github.com/Acme/Shop/"]
    expect(new Set(forms.map(normaliseRemote))).toEqual(new Set(["github.com/acme/shop"]))
    expect(originOfConfig('[core]\n\tbare = false\n[remote "origin"]\n\turl = git@github.com:acme/shop.git\n[remote "other"]\n\turl = x\n')).toBe("github.com/acme/shop")
    expect(originOfConfig("[core]\n")).toBeNull()
  })

  it("finds the main checkout and its linked worktrees, whatever the folders are called", async () => {
    const fs = memFs({
      "main-app/.git/config": '[remote "origin"]\n\turl = git@h:a/b.git\n',
      "main-app/requirements.txt": FLASK,
      "scratch/alpha/.git": "gitdir: /p/main-app/.git/worktrees/alpha\n",
      "scratch/alpha/requirements.txt": FLASK,
      "old/beta/.git": "gitdir: /p/main-app/.git/worktrees/beta\n",
      "old/beta/requirements.txt": FLASK,
    })
    const found = await detectCheckouts(fs)
    expect(found.map((c) => `${c.dir}:${c.kind}`)).toEqual(["main-app:primary", "old/beta:worktree", "scratch/alpha:worktree"])
    expect(copyDirs(found)).toEqual(["old/beta", "scratch/alpha"])
    expect(primaryBelow(found)).toBe("main-app")
  })

  it("never enters a worktree and never excludes the root: a project that lives in a worktree is read as it is", async () => {
    const files = { ".git": "gitdir: /p/.git/worktrees/me\n", "requirements.txt": FLASK, "nested/.git": "gitdir: /p/.git/worktrees/n\n", "nested/deep/.git/config": "[core]\n" }
    const found = await detectCheckouts(memFs(files))
    expect(found.map((c) => `${c.dir || "."}:${c.kind}`)).toEqual([".:worktree", "nested:worktree"])
    expect(copyDirs(found)).toEqual(["nested"])
  })

  it("a second clone of the same repository is a copy; clones of different repositories are not", () => {
    const co = (dir: string, origin: string | null) => ({ dir, kind: "primary" as const, origin, gitdir: null })
    expect(copyDirs([co("a", "h/x"), co("b/c", "h/x"), co("d", "h/y"), co("e", null), co("f", null)])).toEqual(["b/c"])
    // the root clone wins over a nested one
    expect(copyDirs([co("", "h/x"), co("sub", "h/x")])).toEqual(["sub"])
  })

  it("submodules are not copies", async () => {
    const found = await detectCheckouts(memFs({ ".git/config": "[core]\n", "lib/.git": "gitdir: ../.git/modules/lib\n", "lib/package.json": "{}" }))
    expect(found.map((c) => c.kind)).toEqual(["primary", "submodule"])
    expect(copyDirs(found)).toEqual([])
  })
})

describe("units: a worktree is not a service", () => {
  it("drops the units of linked worktrees and reports them", async () => {
    const files: Record<string, string> = {
      "code/.git/config": "[core]\n",
      "code/requirements.txt": FLASK,
      "trees/one/.git": "gitdir: /p/code/.git/worktrees/one\n",
      "trees/one/requirements.txt": FLASK,
      "trees/two/.git": "gitdir: /p/code/.git/worktrees/two\n",
      "trees/two/requirements.txt": FLASK,
    }
    const withCopies = await detectUnits("/p", { fs: memFs(files) })
    expect(withCopies.units.map((u) => u.dir)).toEqual(["code"])
    expect(withCopies.worktrees).toEqual(["trees/one", "trees/two"])
    // the same folders without the .git files are three real services
    for (const k of Object.keys(files)) if (k.endsWith("/.git")) delete files[k]
    const real = await detectUnits("/p", { fs: memFs(files) })
    expect(real.units.map((u) => u.dir)).toEqual(["code", "trees/one", "trees/two"])
    expect(real.worktrees).toEqual([])
  })
})

describe("a real git repository with linked worktrees", () => {
  const dirs: string[] = []
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stdio: "pipe" }).toString()
  afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

  function project(): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "gora-layout-")))
    dirs.push(root)
    const code = join(root, "code")
    mkdirSync(code, { recursive: true })
    writeFileSync(join(code, "requirements.txt"), FLASK)
    writeFileSync(join(code, "app.py"), 'from flask import Flask\napp = Flask(__name__)\n\n@app.route("/api/ping")\ndef ping():\n    return "ok"\n\n@app.route("/api/users")\ndef users():\n    return "[]"\n')
    git(code, "init", "-q", "-b", "beta")
    git(code, "add", "-A")
    git(code, "commit", "-qm", "first")
    mkdirSync(join(root, "worktrees"), { recursive: true })
    git(code, "worktree", "add", "-q", "-b", "design", join(root, "worktrees", "design"))
    git(code, "worktree", "add", "-q", "--detach", join(root, "worktrees", "old"))
    return root
  }

  it("detects one unit, lists both worktrees, and the repo root is the sub-folder", async () => {
    const root = project()
    const detection = await detectUnits(root)
    expect(detection.units.map((u) => u.dir)).toEqual(["code"])
    expect(detection.worktrees).toEqual(["worktrees/design", "worktrees/old"])
    forgetRepoRoots()
    expect(resolveRepoRoot(root)).toBe(join(root, "code"))
    // a repository itself, and a folder with no repository at all, stay as they are
    expect(resolveRepoRoot(join(root, "code"))).toBe(join(root, "code"))
    expect(resolveRepoRoot(join(root, "worktrees", "design"))).toBe(join(root, "worktrees", "design"))
    const empty = realpathSync(mkdtempSync(join(tmpdir(), "gora-nogit-")))
    dirs.push(empty)
    expect(resolveRepoRoot(empty)).toBe(empty)
    expect(resolveRepoRoot(join(root, "missing"))).toBe(join(root, "missing"))
  })

  it("reads each endpoint once: the worktrees add no actions and the scan has no truncation", async () => {
    const root = project()
    const kv = memoryKv()
    setStructureEnabled("p", true, kv)
    const r = await refreshStructure({ projectId: "p", root, projectPath: root }, { sqlite: kv })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.counts.endpoints).toBe(2)
    expect(r.units ?? []).toEqual([])
    const view = buildStructureView("p", Date.now(), { sqlite: kv, isChatActive: () => false })
    expect(view.items.filter((i) => i.kind === "endpoint").map((i) => i.key).sort()).toEqual(["endpoint:GET /api/ping", "endpoint:GET /api/users"])
    expect(view.items.every((i) => i.evidence.every((e) => !e.file.startsWith("worktrees/")))).toBe(true)
  })
})
