import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"
import { installRuntime } from "../../runtime"
import { createTestRuntime } from "../../runtime/testing"
import { createNodeSqliteDb } from "./helpers/node-sqlite-drizzle"
import { forgetRepoRoots } from "../project-branches/repo-root"

vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => "/tmp/gora-ws-root-test" } }))

installRuntime(createTestRuntime({ profileRoot: "/tmp/gora-ws-root-test", paths: { legacyProfileRoots: [] } }))

const DDL = `
  CREATE TABLE projects (
    id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE,
    created_at INTEGER, updated_at INTEGER, git_remote_url TEXT, git_provider TEXT,
    git_owner TEXT, git_repo TEXT, icon_path TEXT, icon_asset_id TEXT,
    visibility TEXT NOT NULL DEFAULT 'normal',
    access TEXT NOT NULL DEFAULT 'owner'
  );
  CREATE TABLE chats (
    id TEXT PRIMARY KEY NOT NULL, name TEXT,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    created_at INTEGER, updated_at INTEGER, archived_at INTEGER, deleted_at INTEGER,
    kind TEXT NOT NULL DEFAULT 'workspace', document_space_id TEXT, agent_id TEXT,
    parent_chat_id TEXT REFERENCES chats(id) ON DELETE SET NULL,
    worktree_path TEXT, branch TEXT, base_branch TEXT, pr_url TEXT, pr_number INTEGER
  );
  CREATE TABLE sub_chats (
    id TEXT PRIMARY KEY NOT NULL, name TEXT,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    session_id TEXT, stream_id TEXT, mode TEXT NOT NULL DEFAULT 'agent',
    messages TEXT NOT NULL DEFAULT '[]', message_revision INTEGER NOT NULL DEFAULT 0,
    working_dir TEXT, provider TEXT, model TEXT, created_at INTEGER, updated_at INTEGER
  );
`

const root = mkdtempSync(join(tmpdir(), "gora-ws-root-"))
// the repository is a sub-folder: `<project>/code/.git`; the project folder itself is no work tree
mkdirSync(join(root, "code", ".git"), { recursive: true })
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe("createWorkspaceChat for a project whose repository is a sub-folder", () => {
  let sqlite: ReturnType<typeof createNodeSqliteDb>["sqlite"]
  let database: ReturnType<typeof createNodeSqliteDb>["database"]
  let create: typeof import("../workspace-creation").createWorkspaceChat

  beforeEach(async () => {
    forgetRepoRoots()
    ;({ sqlite, database } = createNodeSqliteDb(DDL))
    ;({ createWorkspaceChat: create } = await import("../workspace-creation"))
    sqlite.prepare("INSERT INTO projects (id, name, path) VALUES ('p1','Shop', ?)").run(root)
  })

  it("makes the worktree from the real repository root and the chosen branch, not from the project folder", async () => {
    const calls: unknown[][] = []
    const createWorktree = (async (...args: unknown[]) => { calls.push(args); return { success: true, worktreePath: "/wt/x", branch: "gora/x", baseBranch: "design" } }) as any
    const chat = await create(
      { projectId: "p1", name: "Task", useWorktree: true, mode: "agent", baseBranch: "design", branchType: "local" } as any,
      { actor: "agent", engine: "renderer" },
      { database: database as any, sqlite: sqlite as any, validateProjectPath: async () => undefined, recordActivity: (() => undefined) as any, broadcastChanged: () => undefined, notifyWorktreeFailure: () => undefined, createWorktree },
    )
    expect(calls).toHaveLength(1)
    expect(calls[0]![0]).toBe(join(root, "code"))
    expect(calls[0]![3]).toBe("design")
    expect(calls[0]![4]).toBe("local")
    expect(chat.worktreePath).toBe("/wt/x")
  })

  it("a project that is a git checkout itself keeps using its own folder", async () => {
    sqlite.prepare("UPDATE projects SET path = ?").run(join(root, "code"))
    forgetRepoRoots()
    const calls: unknown[][] = []
    const createWorktree = (async (...args: unknown[]) => { calls.push(args); return { success: true, worktreePath: "/wt/y", branch: "b", baseBranch: "main" } }) as any
    await create(
      { projectId: "p1", name: "Task", useWorktree: true, mode: "agent" } as any,
      { actor: "agent", engine: "renderer" },
      { database: database as any, sqlite: sqlite as any, validateProjectPath: async () => undefined, recordActivity: (() => undefined) as any, broadcastChanged: () => undefined, notifyWorktreeFailure: () => undefined, createWorktree },
    )
    expect(calls[0]![0]).toBe(join(root, "code"))
  })
})
