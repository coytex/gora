import Database from "better-sqlite3"
import { afterEach, describe, expect, it } from "vitest"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { readFileSync } from "fs"
import { resolve } from "path"
import * as schema from "../db/schema"
import type { SafeStorageLike } from "../safe-storage"
import { BoardRemoteCredentialStore } from "./remote-credentials"
import {
  BoardRemoteAdapter,
  processBoardOutbox,
  reconcileRemoteSnapshot,
  synchronizeRemoteBoard,
} from "./remote-sync"

class FakeSafeStorage implements SafeStorageLike {
  isEncryptionAvailable() { return true }
  encryptString(value: string) { return Buffer.from(value) }
  decryptString(value: Buffer) { return value.toString() }
}

function testDatabase() {
  const sqlite = new Database(":memory:")
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE boards (id text PRIMARY KEY NOT NULL, title text NOT NULL, description text, position integer DEFAULT 0 NOT NULL, created_at integer, updated_at integer);
    CREATE TABLE board_columns (id text PRIMARY KEY NOT NULL, board_id text NOT NULL REFERENCES boards(id) ON DELETE cascade, title text NOT NULL, position integer DEFAULT 0 NOT NULL, created_at integer, updated_at integer);
    CREATE TABLE board_tasks (id text PRIMARY KEY NOT NULL, board_id text NOT NULL REFERENCES boards(id) ON DELETE cascade, column_id text NOT NULL REFERENCES board_columns(id) ON DELETE cascade, title text NOT NULL, description text, position integer DEFAULT 0 NOT NULL, due_date integer, completed integer DEFAULT 0 NOT NULL, created_at integer, updated_at integer);
  `)
  for (const migration of [
    "0024_fantastic_kronos.sql",
    "0025_overrated_nightcrawler.sql",
    "0026_board_sync_outbox_retry.sql",
    "0031_board_remote_identity.sql",
    "0051_board_management.sql",
  ]) {
    for (const statement of readFileSync(resolve(process.cwd(), "drizzle", migration), "utf8").split("--> statement-breakpoint")) {
      if (statement.trim()) sqlite.exec(statement)
    }
  }
  // Migration 0070 (members): the link from a board participant to a Gora member.
  sqlite.exec("ALTER TABLE board_members ADD member_id text")
  return sqlite
}

function credentials() {
  return new BoardRemoteCredentialStore({
    filePath: `/tmp/gora-remote-sync-${crypto.randomUUID()}.bin`,
    safeStorage: new FakeSafeStorage(),
  })
}

function snapshot(overrides: {
  boardId?: string
  columns?: unknown[]
  tasks?: unknown[]
  members?: unknown[]
} = {}) {
  const boardId = overrides.boardId ?? "remote_123"
  return {
    protocol: 1,
    board: {
      id: boardId, title: "Remote", shareUrl: `https://crm.lan:3000/boards/v1/boards/${boardId}`,
      revision: 3, updatedAt: "2026-08-28T00:00:00.000Z", deletedAt: null,
    },
    columns: overrides.columns ?? [],
    tasks: overrides.tasks ?? [],
    members: overrides.members ?? [],
    serverTime: "2026-08-28T00:00:00.000Z",
  }
}

describe("CRM board remote adapter", () => {
  it("hydrates a remote snapshot and applies remote tombstones", () => {
    const sqlite = testDatabase()
    const db = drizzle(sqlite, { schema })
    sqlite.exec(`
      INSERT INTO boards (id, title, kind, remote_origin, remote_board_id, sync_status)
      VALUES ('local-board', 'Loading', 'remote', 'https://crm.lan:3000', 'remote_123', 'configured');
    `)
    reconcileRemoteSnapshot(db, "local-board", snapshot({
      columns: [{ id: "column-1", boardId: "remote_123", title: "Inbox", position: 0, revision: 2, updatedAt: "2026-08-28T00:00:00.000Z", deletedAt: null }],
      tasks: [{ id: "task-1", boardId: "remote_123", columnId: "column-1", title: "Gone", description: "", position: 0, completed: false, dueAt: null, assigneeId: null, participantIds: [], revision: 3, updatedAt: "2026-08-28T00:00:00.000Z", deletedAt: "2026-08-28T00:00:00.000Z" }],
    }))
    expect(sqlite.prepare("SELECT title, revision, sync_status FROM boards WHERE id = 'local-board'").get())
      .toEqual({ title: "Remote", revision: 3, sync_status: "synced" })
    expect(sqlite.prepare("SELECT deleted_at, dirty FROM board_tasks WHERE remote_id = 'task-1'").get())
      .toMatchObject({ dirty: 0 })
    sqlite.close()
  })

  it("preserves dirty local task changes as an explicit pull conflict", () => {
    const sqlite = testDatabase()
    const db = drizzle(sqlite, { schema })
    sqlite.exec(`
      INSERT INTO boards (id, title, kind, remote_origin, remote_board_id, sync_status)
      VALUES ('local-board', 'Remote', 'remote', 'https://crm.lan:3000', 'remote_123', 'synced');
      INSERT INTO board_columns (id, board_id, remote_id, title, revision) VALUES ('column-1', 'local-board', 'column-1', 'Inbox', 1);
      INSERT INTO board_tasks (id, board_id, remote_id, column_id, title, revision, dirty) VALUES ('task-1', 'local-board', 'task-1', 'column-1', 'Local', 1, 1);
    `)
    reconcileRemoteSnapshot(db, "local-board", snapshot({
      columns: [{ id: "column-1", boardId: "remote_123", title: "Inbox", position: 0, revision: 1, updatedAt: "2026-08-28T00:00:00.000Z", deletedAt: null }],
      tasks: [{ id: "task-1", boardId: "remote_123", columnId: "column-1", title: "Server", description: "", position: 0, completed: false, dueAt: null, assigneeId: null, participantIds: [], revision: 2, updatedAt: "2026-08-28T00:01:00.000Z", deletedAt: null }],
    }))
    expect(sqlite.prepare("SELECT title, conflict FROM board_tasks WHERE id = 'task-1'").get())
      .toEqual({ title: "Local", conflict: 1 })
    expect(sqlite.prepare("SELECT entity_type, entity_id FROM board_sync_conflicts").get())
      .toEqual({ entity_type: "task", entity_id: "task-1" })
    sqlite.close()
  })

  it("preserves an HTTP port and sends only contract headers", async () => {
    let request: { url: string; init?: RequestInit } | undefined
    const adapter = new BoardRemoteAdapter({
      fetch: async (url, init) => {
        request = { url: String(url), init }
        return new Response(JSON.stringify({
          protocol: 1,
          board: {
            id: "remote_123", title: "Remote", shareUrl: "https://crm.lan:3000/boards/v1/boards/remote_123",
            revision: 3, updatedAt: "2026-08-28T00:00:00.000Z", deletedAt: null,
          },
          columns: [], tasks: [], members: [], serverTime: "2026-08-28T00:00:00.000Z",
        }))
      },
    })
    const result = await adapter.pullSnapshot(
      { origin: "https://crm.lan:3000", boardId: "remote_123" },
      { bearerToken: "bearer-secret", accessToken: "access-secret" },
    )

    expect(result.status).toBe("success")
    expect(request?.url).toBe("https://crm.lan:3000/boards/v1/boards/remote_123")
    const headers = new Headers(request?.init?.headers)
    expect(headers.get("Accept")).toBe("application/json")
    expect(headers.get("X-Boards-Protocol")).toBe("1")
    expect(headers.get("Content-Type")).toBeNull()
    expect(headers.get("Authorization")).toBe("Bearer bearer-secret")
    expect(headers.get("X-Board-Access")).toBe("access-secret")
    expect(request?.init?.redirect).toBe("error")
    expect(JSON.stringify(result)).not.toContain("secret")
  })

  it("dequeues successful task delivery with contract payload and revision", async () => {
    const sqlite = testDatabase()
    const db = drizzle(sqlite, { schema })
    const store = credentials()
    await store.set("local-board", { bearerToken: "secret" })
    sqlite.exec(`
      INSERT INTO boards (id, title, kind, remote_origin, remote_board_id, sync_status) VALUES ('local-board', 'Remote', 'remote', 'https://crm.lan:3000', 'remote_123', 'synced');
      INSERT INTO board_columns (id, board_id, title) VALUES ('column-1', 'local-board', 'Inbox');
      INSERT INTO board_tasks (id, board_id, column_id, title, revision, completed) VALUES ('task-1', 'local-board', 'column-1', 'Local', 8, 1);
      INSERT INTO board_sync_outbox (id, board_id, task_id, entity_type, entity_id, operation, payload, base_revision) VALUES ('outbox-1', 'local-board', 'task-1', 'task', 'task-1', 'update', '{"id":"task-1","title":"Local","completed":1,"dueDate":null}', 7);
    `)
    let request: RequestInit | undefined
    const adapter = new BoardRemoteAdapter({
      fetch: async (_url, init) => {
        request = init
        return new Response(JSON.stringify({
          task: { id: "task-1", revision: 8, updatedAt: "2026-08-28T00:00:00.000Z" },
        }))
      },
    })

    await expect(processBoardOutbox({ db, credentialStore: store, adapter, boardId: "local-board" }))
      .resolves.toMatchObject({ delivered: 1, queued: 0 })
    expect(new Headers(request?.headers).get("If-Match-Revision")).toBe("7")
    expect(request?.body).toBe('{"title":"Local","completed":true,"dueAt":null}')
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM board_sync_outbox").get()).toEqual({ count: 0 })
    expect(sqlite.prepare("SELECT dirty, revision FROM board_tasks WHERE id = 'task-1'").get()).toEqual({ dirty: 0, revision: 8 })
    sqlite.close()
  })

  it("retains a revision conflict without overwriting local state", async () => {
    const sqlite = testDatabase()
    const db = drizzle(sqlite, { schema })
    const store = credentials()
    await store.set("local-board", {
      bearerToken: "bearer-secret",
      accessToken: "access-secret",
    })
    sqlite.exec(`
      INSERT INTO boards (id, title, kind, remote_origin, remote_board_id, sync_status) VALUES ('local-board', 'Remote', 'remote', 'https://crm.lan:3000', 'remote_123', 'synced');
      INSERT INTO board_columns (id, board_id, title) VALUES ('column-1', 'local-board', 'Inbox');
      INSERT INTO board_tasks (id, board_id, column_id, title, revision) VALUES ('task-1', 'local-board', 'column-1', 'Local', 8);
      INSERT INTO board_sync_outbox (id, board_id, task_id, entity_type, entity_id, operation, payload, base_revision) VALUES ('outbox-1', 'local-board', 'task-1', 'task', 'task-1', 'update', '{"title":"Local"}', 7);
    `)
    const adapter = new BoardRemoteAdapter({
      fetch: async () => new Response(JSON.stringify({
        error: {
          code: "REVISION_CONFLICT",
          message: "Task revision is stale bearer-secret",
          server: { title: "Server", note: "access-secret" },
        },
      }), { status: 409 }),
    })

    await expect(processBoardOutbox({ db, credentialStore: store, adapter, boardId: "local-board" }))
      .resolves.toMatchObject({ conflicts: 1 })
    expect(sqlite.prepare("SELECT status, attempts FROM board_sync_outbox WHERE id = 'outbox-1'").get())
      .toEqual({ status: "conflict", attempts: 1 })
    expect(sqlite.prepare("SELECT title, conflict FROM board_tasks WHERE id = 'task-1'").get())
      .toEqual({ title: "Local", conflict: 1 })
    expect(JSON.stringify(sqlite.prepare(`
      SELECT last_error FROM board_sync_outbox WHERE id = 'outbox-1'
    `).get())).not.toContain("bearer-secret")
    expect(JSON.stringify(sqlite.prepare(`
      SELECT server_version FROM board_sync_conflicts
    `).get())).not.toContain("access-secret")
    sqlite.close()
  })

  it("does not skip an earlier backoff item to deliver later mutations", async () => {
    const sqlite = testDatabase()
    const db = drizzle(sqlite, { schema })
    const store = credentials()
    sqlite.exec(`
      INSERT INTO boards (id, title, kind, remote_origin, remote_board_id, sync_status) VALUES ('local-board', 'Remote', 'remote', 'https://crm.lan:3000', 'remote_123', 'synced');
      INSERT INTO board_columns (id, board_id, title) VALUES ('column-1', 'local-board', 'Inbox');
      INSERT INTO board_tasks (id, board_id, column_id, title, revision) VALUES
        ('task-1', 'local-board', 'column-1', 'First', 2),
        ('task-2', 'local-board', 'column-1', 'Second', 2);
      INSERT INTO board_sync_outbox (id, board_id, task_id, entity_type, entity_id, operation, payload, base_revision, next_attempt_at) VALUES
        ('outbox-1', 'local-board', 'task-1', 'task', 'task-1', 'update', '{"title":"First"}', 1, 2000),
        ('outbox-2', 'local-board', 'task-2', 'task', 'task-2', 'update', '{"title":"Second"}', 1, NULL);
    `)
    let requests = 0
    const adapter = new BoardRemoteAdapter({
      fetch: async () => {
        requests += 1
        return new Response(JSON.stringify({ task: { id: "task-2", revision: 2, updatedAt: "2026-08-28T00:00:00.000Z" } }))
      },
    })

    await expect(processBoardOutbox({
      db, credentialStore: store, adapter, boardId: "local-board", now: new Date(1000),
    })).resolves.toMatchObject({ delivered: 0, queued: 2 })
    expect(requests).toBe(0)
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM board_sync_outbox").get()).toEqual({ count: 2 })
    sqlite.close()
  })

  it("uses durable insertion order when FIFO timestamps tie", async () => {
    const sqlite = testDatabase()
    const db = drizzle(sqlite, { schema })
    const store = credentials()
    sqlite.exec(`
      INSERT INTO boards (id, title, kind, remote_origin, remote_board_id, sync_status)
      VALUES ('local-board', 'Remote', 'remote', 'https://crm.lan:3000', 'remote_123', 'synced');
      INSERT INTO board_columns (id, board_id, title) VALUES ('column-1', 'local-board', 'Inbox');
      INSERT INTO board_tasks (id, board_id, column_id, title, revision) VALUES
        ('task-1', 'local-board', 'column-1', 'First', 2),
        ('task-2', 'local-board', 'column-1', 'Second', 2);
      INSERT INTO board_sync_outbox
        (id, board_id, task_id, entity_type, entity_id, operation, payload, base_revision, created_at)
      VALUES
        ('z-first', 'local-board', 'task-1', 'task', 'task-1', 'update', '{"title":"First"}', 1, 1000),
        ('a-second', 'local-board', 'task-2', 'task', 'task-2', 'update', '{"title":"Second"}', 1, 1000);
    `)
    const delivered: string[] = []
    const adapter = new BoardRemoteAdapter({
      fetch: async (url, init) => {
        const id = String(url).split("/").at(-1)!
        delivered.push(id)
        return new Response(JSON.stringify({
          task: { id, revision: 2, updatedAt: "2026-08-28T00:00:00.000Z" },
        }), { status: 200 })
      },
    })

    await expect(processBoardOutbox({
      db,
      credentialStore: store,
      adapter,
      boardId: "local-board",
    })).resolves.toMatchObject({ delivered: 2, queued: 0, status: "success" })
    expect(delivered).toEqual(["task-1", "task-2"])
    sqlite.close()
  })

  it("pushes pending edits before pulling and reconciling the snapshot", async () => {
    const sqlite = testDatabase()
    const db = drizzle(sqlite, { schema })
    const store = credentials()
    sqlite.exec(`
      INSERT INTO boards (id, title, kind, remote_origin, remote_board_id, sync_status)
      VALUES ('local-board', 'Remote', 'remote', 'https://crm.lan:3000', 'remote_123', 'synced');
      INSERT INTO board_columns (id, board_id, remote_id, title, revision)
      VALUES ('column-1', 'local-board', 'column-1', 'Inbox', 1);
      INSERT INTO board_tasks (id, board_id, remote_id, column_id, title, revision, dirty)
      VALUES ('task-1', 'local-board', 'task-1', 'column-1', 'Local edit', 2, 1);
      INSERT INTO board_sync_outbox
        (id, board_id, task_id, entity_type, entity_id, operation, payload, base_revision)
      VALUES
        ('outbox-1', 'local-board', 'task-1', 'task', 'task-1', 'update', '{"title":"Local edit"}', 1);
    `)
    const methods: string[] = []
    const adapter = new BoardRemoteAdapter({
      fetch: async (_url, init) => {
        methods.push(init?.method ?? "GET")
        if (init?.method === "PATCH") {
          return new Response(JSON.stringify({
            task: { id: "task-1", revision: 2, updatedAt: "2026-08-28T00:01:00.000Z" },
          }))
        }
        return new Response(JSON.stringify(snapshot({
          columns: [{
            id: "column-1", boardId: "remote_123", title: "Inbox", position: 0,
            revision: 1, updatedAt: "2026-08-28T00:00:00.000Z", deletedAt: null,
          }],
          tasks: [{
            id: "task-1", boardId: "remote_123", columnId: "column-1",
            title: "Local edit", description: "", position: 0, completed: false,
            dueAt: null, assigneeId: null, participantIds: [], revision: 2,
            updatedAt: "2026-08-28T00:01:00.000Z", deletedAt: null,
          }],
        })))
      },
    })

    await expect(synchronizeRemoteBoard({
      db,
      credentialStore: store,
      adapter,
      boardId: "local-board",
    })).resolves.toMatchObject({ status: "synced", retryable: false })
    expect(methods).toEqual(["PATCH", "GET"])
    expect(sqlite.prepare("SELECT title, revision, dirty FROM board_tasks WHERE id = 'task-1'").get())
      .toEqual({ title: "Local edit", revision: 2, dirty: 0 })
    sqlite.close()
  })

  it("treats HTTP 412 as an explicit revision conflict and redacts echoed credentials", async () => {
    const adapter = new BoardRemoteAdapter({
      fetch: async () => new Response(JSON.stringify({
        error: {
          message: "stale bearer-secret access-secret",
          server: { id: "task-1", note: "bearer-secret" },
        },
      }), { status: 412 }),
    })

    const result = await adapter.deliver(
      { origin: "https://crm.lan:3000", boardId: "remote_123" },
      { bearerToken: "bearer-secret", accessToken: "access-secret" },
      {
        entityType: "task",
        entityId: "task-1",
        operation: "update",
        baseRevision: 1,
        payload: '{"title":"Local"}',
      },
    )

    expect(result.status).toBe("conflict")
    expect(JSON.stringify(result)).not.toContain("bearer-secret")
    expect(JSON.stringify(result)).not.toContain("access-secret")
  })

  it("caps server retry hints so one response cannot starve a board indefinitely", async () => {
    const adapter = new BoardRemoteAdapter({
      fetch: async () => new Response(JSON.stringify({
        error: { message: "slow down" },
      }), {
        status: 429,
        headers: { "Retry-After": "1000000" },
      }),
    })

    await expect(adapter.pullSnapshot(
      { origin: "https://crm.lan:3000", boardId: "remote_123" },
      null,
    )).resolves.toMatchObject({
      status: "rateLimited",
      retryAfterMs: 15 * 60 * 1000,
    })
  })

  it("keeps a blocked FIFO head as a durable barrier on later runs", async () => {
    const sqlite = testDatabase()
    const db = drizzle(sqlite, { schema })
    const store = credentials()
    sqlite.exec(`
      INSERT INTO boards (id, title, kind, remote_origin, remote_board_id, sync_status)
      VALUES ('local-board', 'Remote', 'remote', 'https://crm.lan:3000', 'remote_123', 'synced');
      INSERT INTO board_columns (id, board_id, title) VALUES ('column-1', 'local-board', 'Inbox');
      INSERT INTO board_tasks (id, board_id, column_id, title) VALUES
        ('task-1', 'local-board', 'column-1', 'First'),
        ('task-2', 'local-board', 'column-1', 'Second');
      INSERT INTO board_sync_outbox
        (id, board_id, task_id, entity_type, entity_id, operation, payload, base_revision, created_at)
      VALUES
        ('first', 'local-board', 'task-1', 'task', 'task-1', 'update', '{"title":"First"}', 1, 1000),
        ('second', 'local-board', 'task-2', 'task', 'task-2', 'update', '{"title":"Second"}', 1, 1000);
    `)
    let requests = 0
    const adapter = new BoardRemoteAdapter({
      fetch: async () => {
        requests += 1
        return new Response(JSON.stringify({
          error: { message: "invalid first mutation" },
        }), { status: 400 })
      },
    })

    await expect(processBoardOutbox({
      db, credentialStore: store, adapter, boardId: "local-board",
    })).resolves.toMatchObject({ status: "validation", blocked: 1 })
    await expect(processBoardOutbox({
      db, credentialStore: store, adapter, boardId: "local-board",
    })).resolves.toMatchObject({ status: "blocked", blocked: 1 })
    expect(requests).toBe(1)
    expect(sqlite.prepare("SELECT status FROM board_sync_outbox WHERE id = 'second'").get())
      .toEqual({ status: "pending" })
    sqlite.close()
  })

  it("clears dirty tombstones when an idempotent remote delete is already gone", async () => {
    const sqlite = testDatabase()
    const db = drizzle(sqlite, { schema })
    const store = credentials()
    sqlite.exec(`
      INSERT INTO boards (id, title, kind, remote_origin, remote_board_id, sync_status)
      VALUES ('local-board', 'Remote', 'remote', 'https://crm.lan:3000', 'remote_123', 'synced');
      INSERT INTO board_columns (id, board_id, title) VALUES ('column-1', 'local-board', 'Inbox');
      INSERT INTO board_tasks
        (id, board_id, remote_id, column_id, title, revision, dirty, deleted_at)
      VALUES ('task-1', 'local-board', 'remote-task', 'column-1', 'Gone', 2, 1, 1000);
      INSERT INTO board_sync_outbox
        (id, board_id, task_id, entity_type, entity_id, operation, payload, base_revision)
      VALUES ('delete-1', 'local-board', 'task-1', 'task', 'task-1', 'delete', '{}', 1);
    `)
    const adapter = new BoardRemoteAdapter({
      fetch: async () => new Response(JSON.stringify({
        error: { message: "already gone" },
      }), { status: 404 }),
    })

    await expect(processBoardOutbox({
      db, credentialStore: store, adapter, boardId: "local-board",
    })).resolves.toMatchObject({ delivered: 1, queued: 0 })
    expect(sqlite.prepare("SELECT dirty, deleted_at FROM board_tasks WHERE id = 'task-1'").get())
      .toMatchObject({ dirty: 0 })
    sqlite.close()
  })

  it("maps board-scoped remote IDs without cross-board primary-key collisions", () => {
    const sqlite = testDatabase()
    const db = drizzle(sqlite, { schema })
    sqlite.exec(`
      INSERT INTO boards (id, title, kind, remote_origin, remote_board_id, sync_status) VALUES
        ('local-a', 'A', 'remote', 'https://crm.lan:3000', 'remote-a', 'configured'),
        ('local-b', 'B', 'remote', 'https://crm.lan:3000', 'remote-b', 'configured');
    `)
    const scopedSnapshot = (boardId: string) => snapshot({
      boardId,
      members: [{
        id: "shared-user", displayName: "Owner", isMe: true, role: "owner",
      }],
      columns: [{
        id: "shared-column", boardId, title: "Inbox", position: 0,
        revision: 1, updatedAt: "2026-08-28T00:00:00.000Z", deletedAt: null,
      }],
      tasks: [{
        id: "shared-task", boardId, columnId: "shared-column", title: boardId,
        description: "", position: 0, completed: false, dueAt: null,
        assigneeId: "shared-user", participantIds: ["shared-user"],
        revision: 1, updatedAt: "2026-08-28T00:00:00.000Z", deletedAt: null,
      }],
    })

    reconcileRemoteSnapshot(db, "local-a", scopedSnapshot("remote-a"))
    reconcileRemoteSnapshot(db, "local-b", scopedSnapshot("remote-b"))

    expect(sqlite.prepare(`
      SELECT COUNT(*) AS count, COUNT(DISTINCT id) AS local_ids
      FROM board_columns WHERE remote_id = 'shared-column'
    `).get()).toEqual({ count: 2, local_ids: 2 })
    expect(sqlite.prepare(`
      SELECT COUNT(*) AS count, COUNT(DISTINCT id) AS local_ids
      FROM board_tasks WHERE remote_id = 'shared-task'
    `).get()).toEqual({ count: 2, local_ids: 2 })
    expect(sqlite.prepare(`
      SELECT COUNT(*) AS count, COUNT(DISTINCT id) AS local_ids
      FROM board_members WHERE member_key = 'shared-user'
    `).get()).toEqual({ count: 2, local_ids: 2 })
    expect(sqlite.prepare(`
      SELECT COUNT(*) AS count
      FROM board_tasks task
      JOIN board_members member ON member.id = task.assignee_id
      WHERE task.board_id = member.board_id
    `).get()).toEqual({ count: 2 })
    sqlite.close()
  })

  it("translates local mapped references back to remote IDs during delivery", async () => {
    const sqlite = testDatabase()
    const db = drizzle(sqlite, { schema })
    const store = credentials()
    sqlite.exec(`
      INSERT INTO boards (id, title, kind, remote_origin, remote_board_id, sync_status)
      VALUES ('local-board', 'Remote', 'remote', 'https://crm.lan:3000', 'remote_123', 'synced');
      INSERT INTO board_members (id, board_id, member_key, display_name)
      VALUES ('local-member', 'local-board', 'remote-member', 'Member');
      INSERT INTO board_columns (id, board_id, remote_id, title)
      VALUES ('local-column', 'local-board', 'remote-column', 'Inbox');
      INSERT INTO board_tasks
        (id, board_id, remote_id, column_id, title, revision, dirty, assignee_id, participant_ids)
      VALUES
        ('local-task', 'local-board', 'remote-task', 'local-column', 'Mapped', 2, 1,
         'local-member', '["local-member"]');
      INSERT INTO board_sync_outbox
        (id, board_id, task_id, entity_type, entity_id, operation, payload, base_revision)
      VALUES
        ('mapped', 'local-board', 'local-task', 'task', 'local-task', 'update',
         '{"columnId":"local-column","title":"Mapped","assigneeId":"local-member","participantIds":"[\\"local-member\\"]"}', 1);
    `)
    let request: { url: string; body?: BodyInit | null } | undefined
    const adapter = new BoardRemoteAdapter({
      fetch: async (url, init) => {
        request = { url: String(url), body: init?.body }
        return new Response(JSON.stringify({
          task: {
            id: "remote-task",
            revision: 2,
            updatedAt: "2026-08-28T00:00:00.000Z",
          },
        }))
      },
    })

    await expect(processBoardOutbox({
      db, credentialStore: store, adapter, boardId: "local-board",
    })).resolves.toMatchObject({ delivered: 1 })
    expect(request?.url).toMatch(/\/tasks\/remote-task$/)
    expect(JSON.parse(String(request?.body))).toMatchObject({
      columnId: "remote-column",
      assigneeId: "remote-member",
      participantIds: ["remote-member"],
    })
    sqlite.close()
  })

  it("settles a keep-local resolution once delivered so the next pull records no phantom conflict", async () => {
    const sqlite = testDatabase()
    const db = drizzle(sqlite, { schema })
    const store = credentials()
    // State produced by "keep local": local revision == server revision == base.
    sqlite.exec(`
      INSERT INTO boards (id, title, kind, remote_origin, remote_board_id, sync_status) VALUES ('local-board', 'Remote', 'remote', 'https://crm.lan:3000', 'remote_123', 'conflict');
      INSERT INTO board_columns (id, board_id, remote_id, title, revision) VALUES ('column-1', 'local-board', 'column-1', 'Inbox', 1);
      INSERT INTO board_tasks (id, board_id, remote_id, column_id, title, description, revision, dirty) VALUES ('task-1', 'local-board', 'task-1', 'column-1', 'Local', '', 5, 1);
      INSERT INTO board_sync_outbox (id, board_id, task_id, entity_type, entity_id, operation, payload, base_revision) VALUES ('outbox-1', 'local-board', 'task-1', 'task', 'task-1', 'update', '{"id":"task-1","title":"Local"}', 5);
    `)
    const remoteTask = {
      id: "task-1", boardId: "remote_123", columnId: "column-1", title: "Local", description: "",
      position: 0, completed: false, dueAt: null, assigneeId: null, participantIds: [],
      revision: 6, updatedAt: "2026-08-28T00:02:00.000Z", deletedAt: null,
    }
    const remoteColumn = {
      id: "column-1", boardId: "remote_123", title: "Inbox", position: 0,
      revision: 1, updatedAt: "2026-08-28T00:00:00.000Z", deletedAt: null,
    }
    const adapter = new BoardRemoteAdapter({
      fetch: async (_url, init) => new Response(JSON.stringify(
        init?.method === "PATCH"
          ? { task: remoteTask }
          : snapshot({ columns: [remoteColumn], tasks: [remoteTask] }),
      )),
    })

    const result = await synchronizeRemoteBoard({ db, credentialStore: store, adapter, boardId: "local-board" })
    expect(result.status).toBe("synced")
    expect(sqlite.prepare("SELECT dirty, conflict, revision FROM board_tasks WHERE id = 'task-1'").get())
      .toEqual({ dirty: 0, conflict: 0, revision: 6 })
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM board_sync_conflicts").get()).toEqual({ count: 0 })
    sqlite.close()
  })

  it("rebases an edit coalesced into an in-flight delivery instead of dropping it", async () => {
    const sqlite = testDatabase()
    const db = drizzle(sqlite, { schema })
    const store = credentials()
    sqlite.exec(`
      INSERT INTO boards (id, title, kind, remote_origin, remote_board_id, sync_status) VALUES ('local-board', 'Remote', 'remote', 'https://crm.lan:3000', 'remote_123', 'synced');
      INSERT INTO board_columns (id, board_id, title) VALUES ('column-1', 'local-board', 'Inbox');
      INSERT INTO board_tasks (id, board_id, column_id, title, revision, dirty) VALUES ('task-1', 'local-board', 'column-1', 'First', 8, 1);
      INSERT INTO board_sync_outbox (id, board_id, task_id, entity_type, entity_id, operation, payload, base_revision) VALUES ('outbox-1', 'local-board', 'task-1', 'task', 'task-1', 'update', '{"id":"task-1","title":"First"}', 7);
    `)
    const adapter = new BoardRemoteAdapter({
      fetch: async () => {
        // A second local edit is coalesced while the request is in flight.
        sqlite.exec(`
          UPDATE board_sync_outbox SET payload = '{"id":"task-1","title":"Second"}' WHERE id = 'outbox-1';
          UPDATE board_tasks SET title = 'Second', revision = 9 WHERE id = 'task-1';
        `)
        return new Response(JSON.stringify({
          task: { id: "task-1", revision: 8, updatedAt: "2026-08-28T00:00:00.000Z" },
        }))
      },
    })

    await processBoardOutbox({ db, credentialStore: store, adapter, boardId: "local-board" })
    expect(sqlite.prepare("SELECT operation, base_revision, payload, status FROM board_sync_outbox").get()).toEqual({
      operation: "update", base_revision: 8, payload: '{"id":"task-1","title":"Second"}', status: "pending",
    })
    expect(sqlite.prepare("SELECT dirty FROM board_tasks WHERE id = 'task-1'").get()).toEqual({ dirty: 1 })
    sqlite.close()
  })
})
