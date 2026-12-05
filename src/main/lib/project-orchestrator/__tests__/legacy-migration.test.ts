import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { installRuntime } from "../../../runtime"
import { createTestRuntime } from "../../../runtime/testing"
import { createNodeSqliteDb } from "../../__tests__/helpers/node-sqlite-drizzle"

vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => "/tmp/gora-legacy-migration-test" } }))

installRuntime(createTestRuntime({
  profileRoot: "/tmp/gora-legacy-migration-test",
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

describe("attachLegacyChatsToMainChats", () => {
  let sqlite: ReturnType<typeof createNodeSqliteDb>["sqlite"]
  let database: ReturnType<typeof createNodeSqliteDb>["database"]
  let attach: typeof import("../legacy-migration").attachLegacyChatsToMainChats

  beforeEach(async () => {
    ;({ sqlite, database } = createNodeSqliteDb(DDL))
    ;({ attachLegacyChatsToMainChats: attach } = await import("../legacy-migration"))
    sqlite.exec(`
      INSERT INTO projects (id, name, path) VALUES ('p1','One','/p/one'), ('p2','Two','/p/two'), ('home','Home','/p/home');
      INSERT INTO chats (id, project_id, kind, parent_chat_id, archived_at) VALUES
        ('w1','p1','workspace',NULL,NULL),
        ('w2','p1','workspace',NULL,1700000000),
        ('w3','p2','workspace',NULL,NULL),
        ('hub1','p1','hub',NULL,NULL),
        ('doc1','p1','document',NULL,NULL),
        ('wh','home','workspace',NULL,NULL);
    `)
  })
  afterEach(() => sqlite.close())

  const run = (extra: Record<string, unknown> = {}) =>
    attach({ db: database as any, internalProjectIds: () => new Set(["home"]), ...extra })
  const parent = (id: string) =>
    (sqlite.prepare("SELECT parent_chat_id AS p FROM chats WHERE id = ?").get(id) as any).p
  const mainOf = (pid: string) =>
    (sqlite.prepare("SELECT id FROM chats WHERE project_id = ? AND kind = 'project'").get(pid) as any)?.id

  it("attaches orphan workspace chats (archived too) to the main chat, creating it", () => {
    const result = run()
    expect(result).toMatchObject({ projects: 2, mainChatsCreated: 2, attached: 3, failed: [] })
    expect(parent("w1")).toBe(mainOf("p1"))
    expect(parent("w2")).toBe(mainOf("p1"))
    expect(parent("w3")).toBe(mainOf("p2"))
    expect((sqlite.prepare("SELECT count(*) AS n FROM chats").get() as any).n).toBe(6 + 2)
  })

  it("leaves hub, document, project and already-parented chats alone; skips internal projects", () => {
    sqlite.exec(`
      INSERT INTO chats (id, project_id, kind) VALUES ('task-parent','p2','project');
      UPDATE chats SET parent_chat_id = 'task-parent' WHERE id = 'w3';
    `)
    run()
    expect(parent("hub1")).toBeNull()
    expect(parent("doc1")).toBeNull()
    expect(parent("w3")).toBe("task-parent")
    expect(parent("task-parent")).toBeNull()
    expect(parent("wh")).toBeNull()
    expect(mainOf("home")).toBeUndefined()
  })

  it("is idempotent", () => {
    run()
    const again = run()
    expect(again).toMatchObject({ attached: 0, mainChatsCreated: 0, failed: [] })
  })

  it("reports a failing project and still migrates the others", () => {
    const real = (id: string) => mainOf(id)
    const result = run({
      ensureMainChatId: (projectId: string) => {
        if (projectId === "p1") throw new Error("boom")
        sqlite.exec("INSERT INTO chats (id, project_id, kind) VALUES ('m2','p2','project')")
        return real(projectId)!
      },
    })
    expect(result.failed).toHaveLength(1)
    expect(result.failed[0]).toMatchObject({ projectId: "p1" })
    expect(result.attached).toBe(1)
    expect(parent("w1")).toBeNull()
    expect(parent("w3")).toBe("m2")
  })
})
