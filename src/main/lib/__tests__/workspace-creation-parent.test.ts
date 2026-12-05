import { beforeEach, describe, expect, it, vi } from "vitest"
import { installRuntime } from "../../runtime"
import { createTestRuntime } from "../../runtime/testing"
import { createNodeSqliteDb } from "./helpers/node-sqlite-drizzle"

vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => "/tmp/gora-ws-parent-test" } }))

installRuntime(createTestRuntime({
  profileRoot: "/tmp/gora-ws-parent-test",
  paths: { legacyProfileRoots: [] },
}))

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
  CREATE UNIQUE INDEX chats_one_active_project_chat_idx ON chats(project_id)
    WHERE kind = 'project' AND archived_at IS NULL;
  CREATE TABLE sub_chats (
    id TEXT PRIMARY KEY NOT NULL, name TEXT,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    session_id TEXT, stream_id TEXT, mode TEXT NOT NULL DEFAULT 'agent',
    messages TEXT NOT NULL DEFAULT '[]', message_revision INTEGER NOT NULL DEFAULT 0,
    working_dir TEXT, provider TEXT, model TEXT, created_at INTEGER, updated_at INTEGER
  );
`

describe("createWorkspaceChat parentChatId", () => {
  let sqlite: ReturnType<typeof createNodeSqliteDb>["sqlite"]
  let database: ReturnType<typeof createNodeSqliteDb>["database"]
  let create: typeof import("../workspace-creation").createWorkspaceChat

  beforeEach(async () => {
    ;({ sqlite, database } = createNodeSqliteDb(DDL))
    ;({ createWorkspaceChat: create } = await import("../workspace-creation"))
    sqlite.exec(`
      INSERT INTO projects (id, name, path) VALUES ('p1','One','/p/one');
      INSERT INTO chats (id, project_id, kind) VALUES ('main1','p1','project');
    `)
  })

  const make = (extra: Record<string, unknown> = {}) =>
    create(
      { projectId: "p1", name: "A chat", useWorktree: false, mode: "agent", ...extra } as any,
      { actor: "user", engine: "renderer" },
      {
        database: database as any,
        sqlite: sqlite as any,
        validateProjectPath: async () => undefined,
        recordActivity: (() => undefined) as any,
        broadcastChanged: () => undefined,
        notifyWorktreeFailure: () => undefined,
      },
    )
  const parentOf = (id: string) =>
    (sqlite.prepare("SELECT parent_chat_id AS p FROM chats WHERE id = ?").get(id) as any).p

  it("persists parentChatId when provided", async () => {
    const chat = await make({ parentChatId: "main1" })
    expect(chat.parentChatId).toBe("main1")
    expect(parentOf(chat.id)).toBe("main1")
  })

  it("leaves parentChatId null when omitted", async () => {
    const chat = await make()
    expect(parentOf(chat.id)).toBeNull()
  })
})
