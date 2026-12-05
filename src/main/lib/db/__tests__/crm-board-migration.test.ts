import Database from "better-sqlite3"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "fs"
import { join, resolve } from "path"
import { tmpdir } from "os"

const migrationPaths = [
  resolve(process.cwd(), "drizzle/0024_fantastic_kronos.sql"),
  resolve(process.cwd(), "drizzle/0025_overrated_nightcrawler.sql"),
  resolve(process.cwd(), "drizzle/0026_board_sync_outbox_retry.sql"),
  resolve(process.cwd(), "drizzle/0031_board_remote_identity.sql"),
]
const memberSeedSql = `
  INSERT OR IGNORE INTO board_members (
    id, board_id, member_key, display_name, is_me, role, archived
  )
  SELECT id || ':me', id, 'me', 'Я', 1, 'owner', 0
  FROM boards
  WHERE kind = 'local'
`

function applyMigrations(
  sqlite: Database.Database,
  paths: string[] = migrationPaths,
): void {
  for (const migrationPath of paths) {
    expect(existsSync(migrationPath), "CRM board migration").toBe(true)
    const sql = readFileSync(migrationPath, "utf8")
    for (const statement of sql.split("--> statement-breakpoint")) {
      if (statement.trim()) sqlite.exec(statement)
    }
  }
}

function createLegacyBoardSchema(sqlite: Database.Database): void {
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE boards (
      id text PRIMARY KEY NOT NULL,
      title text NOT NULL,
      description text,
      position integer DEFAULT 0 NOT NULL,
      created_at integer,
      updated_at integer
    );
    CREATE TABLE board_columns (
      id text PRIMARY KEY NOT NULL,
      board_id text NOT NULL REFERENCES boards(id) ON DELETE cascade,
      title text NOT NULL,
      position integer DEFAULT 0 NOT NULL,
      created_at integer,
      updated_at integer
    );
    CREATE TABLE board_tasks (
      id text PRIMARY KEY NOT NULL,
      board_id text NOT NULL REFERENCES boards(id) ON DELETE cascade,
      column_id text NOT NULL REFERENCES board_columns(id) ON DELETE cascade,
      title text NOT NULL,
      description text,
      position integer DEFAULT 0 NOT NULL,
      due_date integer,
      completed integer DEFAULT 0 NOT NULL,
      created_at integer,
      updated_at integer
    );
    CREATE INDEX board_tasks_board_id_idx ON board_tasks(board_id);
    CREATE INDEX board_tasks_column_id_idx ON board_tasks(column_id);
  `)
  sqlite
    .prepare(
      `INSERT INTO boards (id, title, description, position, created_at)
       VALUES ('legacy-board', 'Legacy board', 'Keep me', 5, 100)`,
    )
    .run()
  sqlite
    .prepare(
      `INSERT INTO board_columns (id, board_id, title, position)
       VALUES ('legacy-column', 'legacy-board', 'Inbox', 2)`,
    )
    .run()
  sqlite
    .prepare(
      `INSERT INTO board_tasks (id, board_id, column_id, title, description)
       VALUES ('legacy-task', 'legacy-board', 'legacy-column', 'Old task', 'Keep me')`,
    )
    .run()
}

describe("CRM board migration", () => {
  let directory: string
  let sqlite: Database.Database

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "gora-crm-board-migration-"))
    sqlite = new Database(join(directory, "test.db"))
    createLegacyBoardSchema(sqlite)
    applyMigrations(sqlite)
  })

  afterEach(() => {
    sqlite?.close()
    rmSync(directory, { recursive: true, force: true })
  })

  it("preserves legacy boards and tasks while adding local-first metadata", () => {
    expect(
      sqlite
        .prepare(
          `SELECT title, description, position, kind, remote_origin,
                  remote_board_id, sync_status, last_synced_at, revision,
                  remote_updated_at, deleted_at, dirty
           FROM boards WHERE id = 'legacy-board'`,
        )
        .get(),
    ).toEqual({
      title: "Legacy board",
      description: "Keep me",
      position: 5,
      kind: "local",
      remote_origin: null,
      remote_board_id: null,
      sync_status: "local",
      last_synced_at: null,
      revision: 1,
      remote_updated_at: null,
      deleted_at: null,
      dirty: 0,
    })
    expect(
      sqlite
        .prepare(
          `SELECT revision, remote_updated_at, deleted_at, dirty, assignee_id,
                  participant_ids, conflict
           FROM board_tasks WHERE id = 'legacy-task'`,
        )
        .get(),
    ).toEqual({
      revision: 1,
      remote_updated_at: null,
      deleted_at: null,
      dirty: 0,
      assignee_id: null,
      participant_ids: "[]",
      conflict: 0,
    })
    expect(
      sqlite
        .prepare(
          `SELECT revision, remote_updated_at, deleted_at, dirty
           FROM board_columns WHERE id = 'legacy-column'`,
        )
        .get(),
    ).toEqual({
      revision: 1,
      remote_updated_at: null,
      deleted_at: null,
      dirty: 0,
    })
  })

  it("creates durable sync tables and idempotently seeds a local owner", () => {
    expect(
      sqlite
        .prepare(
          `SELECT id, member_key, display_name, is_me, role, archived
           FROM board_members WHERE board_id = 'legacy-board'`,
        )
        .all(),
    ).toEqual([
      {
        id: "legacy-board:me",
        member_key: "me",
        display_name: "Я",
        is_me: 1,
        role: "owner",
        archived: 0,
      },
    ])

    sqlite
      .prepare(
        "INSERT INTO boards (id, title, kind) VALUES ('new-local-board', 'New local', 'local')",
      )
      .run()
    expect(
      sqlite
        .prepare(
          `SELECT member_key, display_name, is_me, role
           FROM board_members WHERE board_id = 'new-local-board'`,
        )
        .all(),
    ).toEqual([
      { member_key: "me", display_name: "Я", is_me: 1, role: "owner" },
    ])

    sqlite.exec(memberSeedSql)
    expect(
      sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM board_members WHERE board_id = 'legacy-board'",
        )
        .get(),
    ).toEqual({ count: 1 })

    sqlite
      .prepare(
        `INSERT INTO board_sync_outbox (
          id, board_id, entity_type, entity_id, operation, payload,
          base_revision
        ) VALUES ('outbox-1', 'legacy-board', 'task', 'legacy-task', 'update',
          '{"title":"Local"}', 1)`,
      )
      .run()
    sqlite
      .prepare(
        `INSERT INTO board_sync_conflicts (
          id, board_id, task_id, entity_type, entity_id, local_version,
          server_version
        ) VALUES ('conflict-1', 'legacy-board', 'legacy-task', 'task',
          'legacy-task', '{"title":"Local"}', '{"title":"Server"}')`,
      )
      .run()

    expect(
      sqlite
        .prepare(
          `SELECT payload, base_revision, status, attempts, enqueue_order
           FROM board_sync_outbox WHERE id = 'outbox-1'`,
        )
        .get(),
    ).toEqual({
      payload: '{"title":"Local"}',
      base_revision: 1,
      status: "pending",
      attempts: 0,
      enqueue_order: 1,
    })
    expect(
      sqlite
        .prepare(
          `SELECT local_version, server_version
           FROM board_sync_conflicts WHERE id = 'conflict-1'`,
        )
        .get(),
    ).toEqual({
      local_version: '{"title":"Local"}',
      server_version: '{"title":"Server"}',
    })
  })

  it("backfills board-scoped remote identities without changing local primary keys", () => {
    const legacyRemote = new Database(":memory:")
    createLegacyBoardSchema(legacyRemote)
    applyMigrations(legacyRemote, migrationPaths.slice(0, -1))
    legacyRemote.exec(`
      UPDATE boards SET kind = 'remote' WHERE id = 'legacy-board';
      INSERT INTO board_members
        (id, board_id, member_key, display_name, is_me, role, archived)
      VALUES ('remote-member', 'legacy-board', 'member-remote-id', 'Owner', 1, 'owner', 0);
    `)
    applyMigrations(legacyRemote, migrationPaths.slice(-1))

    expect(legacyRemote.prepare(`
      SELECT id, remote_id FROM board_columns WHERE id = 'legacy-column'
    `).get()).toEqual({ id: "legacy-column", remote_id: "legacy-column" })
    expect(legacyRemote.prepare(`
      SELECT id, remote_id FROM board_tasks WHERE id = 'legacy-task'
    `).get()).toEqual({ id: "legacy-task", remote_id: "legacy-task" })
    expect(legacyRemote.prepare(`
      SELECT id, member_key FROM board_members WHERE id = 'remote-member'
    `).get()).toEqual({
      id: "remote-member",
      member_key: "member-remote-id",
    })
    legacyRemote.close()
  })
})
