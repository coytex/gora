/**
 * git runs as argv only: a fake git binary records exactly what it received,
 * so a hostile-looking address reaches git as one argument after `--` and is
 * never interpreted by a shell. Failures come back in Russian.
 */
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { cloneRepository, explainCloneFailure, initRepository, parseCloneProgress } from "../git"

let tmp: string
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), "gora-git-")) })
afterEach(() => { rmSync(tmp, { recursive: true, force: true }) })

function fakeGit(script: string): string {
  const path = join(tmp, "fake-git")
  writeFileSync(path, `#!/bin/sh\n${script}\n`)
  chmodSync(path, 0o755)
  return path
}

describe("cloneRepository", () => {
  it("passes the address as a single argv entry after --, with prompts disabled", async () => {
    const log = join(tmp, "argv")
    const marker = join(tmp, "pwned")
    const git = fakeGit(`for a in "$@"; do printf '%s\\n' "$a" >> '${log}'; done; printf '%s\\n' "$GIT_TERMINAL_PROMPT" >> '${log}'; echo 'Receiving objects:  42% (1/2)' >&2`)
    const url = `https://example.com/a/$(touch ${marker}).git`
    const stages: string[] = []
    await cloneRepository(url, join(tmp, "dest"), { host: "example.com", gitBinary: git, onProgress: (progress) => stages.push(`${progress.message} ${progress.percent}`) })
    const argv = readFileSync(log, "utf8").trim().split("\n")
    expect(argv.slice(-4)).toEqual(["--", url, join(tmp, "dest"), "0"])
    expect(argv).toContain("protocol.allow=never")
    expect(argv).toContain("clone")
    expect(existsSync(marker)).toBe(false)
    expect(stages).toContain("Скачиваю 42")
  })

  it("translates failures, a missing git and a timeout into Russian", async () => {
    const failing = fakeGit("echo \"fatal: could not read Username for 'https://github.com': terminal prompts disabled\" >&2; exit 128")
    await expect(cloneRepository("https://github.com/o/private.git", join(tmp, "d1"), { host: "github.com", gitBinary: failing })).rejects.toThrow(/закрытый репозиторий/)
    await expect(cloneRepository("https://x/y.git", join(tmp, "d2"), { host: "x", gitBinary: join(tmp, "no-such-git") })).rejects.toThrow("На сервере не установлен git")
    const slow = fakeGit("exec sleep 5")
    await expect(cloneRepository("https://x/y.git", join(tmp, "d3"), { host: "x", gitBinary: slow, timeoutMs: 200 })).rejects.toThrow(/дольше/)
  })

  it("maps common git errors", () => {
    expect(explainCloneFailure("ERROR: Repository not found.", "github.com")).toMatch(/не найден/)
    expect(explainCloneFailure("git@gitlab.com: Permission denied (publickey).", "gitlab.com")).toMatch(/ssh-ключ/)
    expect(explainCloneFailure("fatal: unable to access: Could not resolve host: nope.example", "nope.example")).toMatch(/Не удалось найти сервер/)
    expect(explainCloneFailure("Host key verification failed.", "h")).toMatch(/не доверяет/)
    expect(explainCloneFailure("something odd", "h")).toBe("Не удалось клонировать репозиторий с h.")
    expect(parseCloneProgress("Resolving deltas: 100% (5/5), done.")).toEqual({ message: "Собираю историю", percent: 100 })
  })
})

describe("initRepository", () => {
  it("creates a repository on branch main, and reports a missing git without throwing", async () => {
    const dest = join(tmp, "fresh")
    expect(await initRepository(dest)).toBe(true)
    expect(readFileSync(join(dest, ".git", "HEAD"), "utf8").trim()).toBe("ref: refs/heads/main")
    // Even an empty folder gets a first commit, so HEAD (and main) resolve for task worktrees.
    expect(execFileSync("git", ["-C", dest, "rev-parse", "--verify", "main^{commit}"], { encoding: "utf8" }).trim()).toMatch(/^[0-9a-f]{40}$/)
    expect(await initRepository(join(tmp, "other"), join(tmp, "missing-git"))).toBe(false)
  })

  it("commits the README with Gora's identity, and leaves no half repository when the commit fails", async () => {
    const dest = join(tmp, "with-readme")
    mkdirSync(dest)
    writeFileSync(join(dest, "README.md"), "# Проект\n")
    expect(await initRepository(dest)).toBe(true)
    expect(execFileSync("git", ["-C", dest, "log", "--format=%an <%ae>|%s"], { encoding: "utf8" }).trim()).toBe("Gora <gora@localhost>|Новый проект")
    expect(execFileSync("git", ["-C", dest, "ls-files"], { encoding: "utf8" }).trim()).toBe("README.md")
    expect(execFileSync("git", ["-C", dest, "status", "--porcelain"], { encoding: "utf8" }).trim()).toBe("")

    // A git that inits but cannot commit: no .git is left behind.
    const halfGit = join(tmp, "half-git.sh")
    writeFileSync(halfGit, `#!/bin/sh\nfor a in "$@"; do [ "$a" = commit ] && exit 1; done\nexec git "$@"\n`)
    chmodSync(halfGit, 0o755)
    const broken = join(tmp, "broken")
    mkdirSync(broken)
    writeFileSync(join(broken, "README.md"), "x")
    expect(await initRepository(broken, halfGit)).toBe(false)
    expect(existsSync(join(broken, ".git"))).toBe(false)
    expect(existsSync(join(broken, "README.md"))).toBe(true)
  })
})
