import Database from "better-sqlite3"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { reconcileHubChatRows } from "../hub-chat-reconciliation"

describe("Hub chat startup reconciliation", () => {
  let sqlite: Database.Database

  beforeEach(() => {
    sqlite = new Database(":memory:")
    sqlite.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE projects (
        id TEXT PRIMARY KEY NOT NULL
      );
      CREATE TABLE chats (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        worktree_path TEXT,
        archived_at INTEGER,
        updated_at INTEGER
      );
      CREATE TABLE sub_chats (
        id TEXT PRIMARY KEY NOT NULL,
        chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        messages TEXT NOT NULL
      );
      INSERT INTO projects (id) VALUES ('legacy-project'), ('home-project');
      INSERT INTO chats (
        id, name, project_id, kind, worktree_path, archived_at, updated_at
      ) VALUES
        ('history-hub', 'Renamed', 'legacy-project', 'hub', '/legacy/home', NULL, 1000),
        ('empty-hub', 'Main', 'home-project', 'hub', '/current/home', NULL, 2000);
      INSERT INTO sub_chats (id, chat_id, messages) VALUES
        ('history-thread', 'history-hub', '[{"id":"one"},{"id":"two"}]'),
        ('empty-thread', 'empty-hub', '[]');
    `)
  })

  afterEach(() => sqlite.close())

  it("reparents the history Hub and idempotently archives only the empty duplicate", () => {
    const input = {
      canonicalChatId: "history-hub",
      homeProjectId: "home-project",
      homePath: "/current/home",
      emptyDuplicateHubIds: ["empty-hub"],
      now: new Date(9_000),
    }

    expect(reconcileHubChatRows(sqlite, input)).toEqual({
      canonicalUpdated: true,
      archivedDuplicateIds: ["empty-hub"],
    })
    expect(
      sqlite
        .prepare(
          `SELECT name, project_id, kind, worktree_path, archived_at
           FROM chats WHERE id = 'history-hub'`,
        )
        .get(),
    ).toEqual({
      name: "Main",
      project_id: "home-project",
      kind: "hub",
      worktree_path: "/current/home",
      archived_at: null,
    })
    expect(
      sqlite
        .prepare(
          `SELECT json_array_length(messages) AS message_count
           FROM sub_chats WHERE id = 'history-thread'`,
        )
        .get(),
    ).toEqual({ message_count: 2 })
    expect(
      sqlite
        .prepare("SELECT kind, archived_at FROM chats WHERE id = 'empty-hub'")
        .get(),
    ).toEqual({ kind: "workspace", archived_at: 9 })

    expect(reconcileHubChatRows(sqlite, input)).toEqual({
      canonicalUpdated: false,
      archivedDuplicateIds: [],
    })
    expect(
      sqlite
        .prepare(
          `SELECT json_array_length(messages) AS message_count
           FROM sub_chats WHERE id = 'history-thread'`,
        )
        .get(),
    ).toEqual({ message_count: 2 })
  })

  it("rechecks duplicate contents before archiving stale empty candidates", () => {
    sqlite
      .prepare("UPDATE sub_chats SET messages = ? WHERE id = 'empty-thread'")
      .run('[{"id":"concurrent-history"}]')

    const input = {
      canonicalChatId: "history-hub",
      homeProjectId: "home-project",
      homePath: "/current/home",
      emptyDuplicateHubIds: ["empty-hub"],
      now: new Date(9_000),
    }
    expect(reconcileHubChatRows(sqlite, input).archivedDuplicateIds).toEqual([])
    expect(
      sqlite
        .prepare("SELECT kind, archived_at FROM chats WHERE id = 'empty-hub'")
        .get(),
    ).toEqual({ kind: "hub", archived_at: null })

    sqlite
      .prepare("UPDATE sub_chats SET messages = ? WHERE id = 'empty-thread'")
      .run('[{"id":"recoverable"}')
    expect(reconcileHubChatRows(sqlite, input).archivedDuplicateIds).toEqual([])
    expect(
      sqlite
        .prepare("SELECT messages FROM sub_chats WHERE id = 'empty-thread'")
        .get(),
    ).toEqual({ messages: '[{"id":"recoverable"}' })
  })

  it("rolls back reconciliation when the Home project does not exist", () => {
    expect(() =>
      reconcileHubChatRows(sqlite, {
        canonicalChatId: "history-hub",
        homeProjectId: "missing-project",
        homePath: "/missing/home",
        emptyDuplicateHubIds: ["empty-hub"],
        now: new Date(9_000),
      }),
    ).toThrow(/foreign key constraint/i)

    expect(
      sqlite
        .prepare(
          "SELECT name, project_id, kind FROM chats WHERE id = 'history-hub'",
        )
        .get(),
    ).toEqual({
      name: "Renamed",
      project_id: "legacy-project",
      kind: "hub",
    })
    expect(
      sqlite
        .prepare("SELECT kind, archived_at FROM chats WHERE id = 'empty-hub'")
        .get(),
    ).toEqual({ kind: "hub", archived_at: null })
  })
})
