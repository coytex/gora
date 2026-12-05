import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { memoryKv } from "../../structure/__tests__/memory-kv"
import { forgetBranchList } from "../list"
import { forgetRepoRoots } from "../repo-root"
import { runGit } from "../git-repos"
import type { BranchActionDeps } from "../service"
import type { BranchChatRow } from "../list"

export const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim()
export const write = (dir: string, file: string, text: string) => {
  mkdirSync(join(dir, file, ".."), { recursive: true })
  writeFileSync(join(dir, file), text)
}

export interface Fixture {
  root: string
  code: string
  design: string
  old: string
  extra: string
  deps: BranchActionDeps
  chats: BranchChatRow[]
  tasks: Record<string, { id: string; title: string; status: string }>
  applied: Set<string>
  kv: ReturnType<typeof memoryKv>
}

/**
 * A project whose folder only holds its repository (`code`, branch beta) with two linked worktrees beside it:
 * `design` (branch design, one commit ahead, one changed file not committed) and `old` (detached, in step).
 */
export function makeFixture(): Fixture {
  // the merge commits are made by Gora's own git calls: they need an identity whatever the machine has configured
  Object.assign(process.env, { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" })
  const root = realpathSync(mkdtempSync(join(tmpdir(), "gora-branches-")))
  const extra = join(realpathSync(mkdtempSync(join(tmpdir(), "gora-wt-root-"))))
  const code = join(root, "code")
  write(code, "app.txt", "one\n")
  git(code, "init", "-q", "-b", "beta")
  git(code, "add", "-A")
  git(code, "commit", "-qm", "first")
  const design = join(root, "worktrees", "design")
  const old = join(root, "worktrees", "old")
  mkdirSync(join(root, "worktrees"), { recursive: true })
  git(code, "worktree", "add", "-q", "-b", "design", design)
  git(code, "worktree", "add", "-q", "--detach", old)
  write(design, "design.txt", "design\n")
  git(design, "add", "-A")
  git(design, "commit", "-qm", "design work")
  write(design, "wip.txt", "not committed\n")
  forgetBranchList()
  forgetRepoRoots()
  const kv = memoryKv()
  const chats: BranchChatRow[] = [{ id: "chat-design", name: "Дизайн", worktreePath: design, branch: "design" }, { id: "chat-main", name: "Главный", worktreePath: root, branch: null, kind: "project" }]
  const tasks: Fixture["tasks"] = { "chat-design": { id: "task-1", title: "Новый дизайн", status: "done" } }
  const applied = new Set<string>()
  const deps: BranchActionDeps = {
    run: runGit,
    project: (id) => (id === "p" ? { id: "p", name: "Shop", path: root } : null),
    chats: () => chats,
    taskOf: (chatId) => tasks[chatId] ?? null,
    appliedOf: (chatId) => applied.has(chatId),
    sqlite: kv,
    now: () => 1_800_000_000_000,
    worktreesRoot: () => extra,
  }
  return { root, code, design, old, extra, deps, chats, tasks, applied, kv }
}
