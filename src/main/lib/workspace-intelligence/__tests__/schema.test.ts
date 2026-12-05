import Database from "better-sqlite3"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "fs"
import { join, resolve } from "path"
import { tmpdir } from "os"

const migrationPath = resolve(
  process.cwd(),
  "drizzle/0021_workspace_intelligence.sql",
)

function applyMigration(sqlite: Database.Database): void {
  expect(existsSync(migrationPath), "workspace intelligence migration").toBe(true)
  const sql = readFileSync(migrationPath, "utf8")
  for (const statement of sql.split("--> statement-breakpoint")) {
    if (statement.trim()) sqlite.exec(statement)
  }
}

function createParentSchema(sqlite: Database.Database): void {
  sqlite.exec("PRAGMA foreign_keys = ON")
  sqlite.exec(`
    CREATE TABLE projects (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      path TEXT NOT NULL
    );
    CREATE TABLE chats (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE TABLE sub_chats (
      id TEXT PRIMARY KEY NOT NULL,
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE
    );
  `)
}

function seedWorkspace(
  sqlite: Database.Database,
  workspaceId: string,
  subChatId: string,
): void {
  sqlite
    .prepare("INSERT OR IGNORE INTO projects (id, name, path) VALUES (?, ?, ?)")
    .run("project", "Project", "/tmp/project")
  sqlite
    .prepare("INSERT INTO chats (id, project_id) VALUES (?, ?)")
    .run(workspaceId, "project")
  sqlite
    .prepare("INSERT INTO sub_chats (id, chat_id) VALUES (?, ?)")
    .run(subChatId, workspaceId)
}

function insertObject(
  sqlite: Database.Database,
  input: {
    id: string
    workspaceId: string
    subChatId?: string | null
    type?: string
    status?: string
  },
): void {
  sqlite
    .prepare(
      `INSERT INTO workspace_objects (
        id, workspace_id, type, status, title, body, data,
        source_sub_chat_id, source_turn_id, confidence, revision,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, '', '{}', ?, ?, 0.9, 1, 1000, 1000)`,
    )
    .run(
      input.id,
      input.workspaceId,
      input.type ?? "task",
      input.status ?? "open",
      input.id,
      input.subChatId ?? null,
      input.subChatId ? `turn-${input.id}` : null,
    )
}

function insertSuggestion(
  sqlite: Database.Database,
  input: {
    id: string
    workspaceId: string
    subChatId: string
    targetObjectId?: string | null
  },
): void {
  sqlite
    .prepare(
      `INSERT INTO workspace_suggestions (
        id, workspace_id, type, status, title, body, data, target_object_id,
        source_sub_chat_id, source_turn_id, source_excerpt, confidence,
        revision, created_at, updated_at
      ) VALUES (
        ?, ?, 'task', 'pending', ?, '', '{}', ?,
        ?, ?, 'inspectable excerpt', 0.8, 1, 1000, 1000
      )`,
    )
    .run(
      input.id,
      input.workspaceId,
      input.id,
      input.targetObjectId ?? null,
      input.subChatId,
      `turn-${input.id}`,
    )
}

function insertJob(
  sqlite: Database.Database,
  id: string,
  workspaceId: string,
  subChatId: string,
): void {
  sqlite
    .prepare(
      `INSERT INTO workspace_extraction_jobs (
        id, workspace_id, source_sub_chat_id, source_turn_id,
        idempotency_key, status, attempts, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'queued', 0, 1000, 1000)`,
    )
    .run(id, workspaceId, subChatId, `turn-${id}`, `key-${id}`)
}

function insertActivity(
  sqlite: Database.Database,
  input: {
    id: string
    workspaceId: string
    subChatId?: string | null
    objectId?: string | null
    suggestionId?: string | null
  },
): void {
  sqlite
    .prepare(
      `INSERT INTO workspace_activity (
        id, workspace_id, action, actor, object_id, suggestion_id,
        source_sub_chat_id, source_turn_id, detail, created_at
      ) VALUES (?, ?, 'object.updated', 'user', ?, ?, ?, ?, '{}', 1000)`,
    )
    .run(
      input.id,
      input.workspaceId,
      input.objectId ?? null,
      input.suggestionId ?? null,
      input.subChatId ?? null,
      input.subChatId ? `turn-${input.id}` : null,
    )
}

describe("workspace intelligence SQLite migration", () => {
  let directory: string
  let sqlite: Database.Database

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "gora-workspace-intelligence-"))
    sqlite = new Database(join(directory, "test.db"))
    createParentSchema(sqlite)
    applyMigration(sqlite)
  })

  afterEach(() => {
    sqlite?.close()
    rmSync(directory, { recursive: true, force: true })
  })

  it("creates the exact table and index contract", () => {
    const tables = sqlite
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'table' AND name LIKE 'workspace_%'
         ORDER BY name`,
      )
      .all()
      .map((row: unknown) => (row as { name: string }).name)
    expect(tables).toEqual([
      "workspace_activity",
      "workspace_extraction_jobs",
      "workspace_objects",
      "workspace_suggestions",
    ])

    const indexes = sqlite
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'index' AND name LIKE 'workspace_%'
         ORDER BY name`,
      )
      .all()
      .map((row: unknown) => (row as { name: string }).name)
    expect(indexes).toEqual([
      "workspace_activity_object_idx",
      "workspace_activity_source_sub_chat_idx",
      "workspace_activity_suggestion_idx",
      "workspace_activity_workspace_action_idx",
      "workspace_activity_workspace_created_at_idx",
      "workspace_extraction_jobs_idempotency_idx",
      "workspace_extraction_jobs_source_sub_chat_idx",
      "workspace_extraction_jobs_workspace_status_idx",
      "workspace_objects_source_sub_chat_idx",
      "workspace_objects_workspace_status_idx",
      "workspace_objects_workspace_type_idx",
      "workspace_suggestions_source_sub_chat_idx",
      "workspace_suggestions_target_object_idx",
      "workspace_suggestions_workspace_status_idx",
      "workspace_suggestions_workspace_type_idx",
    ])
  })

  it("enforces workspace and source foreign keys on all four tables", () => {
    seedWorkspace(sqlite, "workspace-a", "thread-a")

    expect(() =>
      insertObject(sqlite, {
        id: "object-invalid-workspace",
        workspaceId: "missing",
        subChatId: "thread-a",
      }),
    ).toThrow()
    expect(() =>
      insertSuggestion(sqlite, {
        id: "suggestion-invalid-workspace",
        workspaceId: "missing",
        subChatId: "thread-a",
      }),
    ).toThrow()
    expect(() =>
      insertJob(sqlite, "job-invalid-workspace", "missing", "thread-a"),
    ).toThrow()
    expect(() =>
      insertActivity(sqlite, {
        id: "activity-invalid-workspace",
        workspaceId: "missing",
        subChatId: "thread-a",
      }),
    ).toThrow()

    expect(() =>
      insertObject(sqlite, {
        id: "object-invalid-source",
        workspaceId: "workspace-a",
        subChatId: "missing",
      }),
    ).toThrow()
    expect(() =>
      insertSuggestion(sqlite, {
        id: "suggestion-invalid-source",
        workspaceId: "workspace-a",
        subChatId: "missing",
      }),
    ).toThrow()
    expect(() =>
      insertJob(sqlite, "job-invalid-source", "workspace-a", "missing"),
    ).toThrow()
    expect(() =>
      insertActivity(sqlite, {
        id: "activity-invalid-source",
        workspaceId: "workspace-a",
        subChatId: "missing",
      }),
    ).toThrow()
  })

  it("rejects cross-workspace source threads on all four tables", () => {
    seedWorkspace(sqlite, "workspace-a", "thread-a")
    seedWorkspace(sqlite, "workspace-b", "thread-b")

    expect(() =>
      insertObject(sqlite, {
        id: "object-cross-source",
        workspaceId: "workspace-a",
        subChatId: "thread-b",
      }),
    ).toThrow(/workspace/i)
    expect(() =>
      insertSuggestion(sqlite, {
        id: "suggestion-cross-source",
        workspaceId: "workspace-a",
        subChatId: "thread-b",
      }),
    ).toThrow(/workspace/i)
    expect(() =>
      insertJob(sqlite, "job-cross-source", "workspace-a", "thread-b"),
    ).toThrow(/workspace/i)
    expect(() =>
      insertActivity(sqlite, {
        id: "activity-cross-source",
        workspaceId: "workspace-a",
        subChatId: "thread-b",
      }),
    ).toThrow(/workspace/i)
  })

  it("rejects cross-workspace object and suggestion targets", () => {
    seedWorkspace(sqlite, "workspace-a", "thread-a")
    seedWorkspace(sqlite, "workspace-b", "thread-b")
    insertObject(sqlite, {
      id: "object-b",
      workspaceId: "workspace-b",
      subChatId: "thread-b",
    })
    insertSuggestion(sqlite, {
      id: "suggestion-b",
      workspaceId: "workspace-b",
      subChatId: "thread-b",
    })

    expect(() =>
      insertSuggestion(sqlite, {
        id: "suggestion-cross-target",
        workspaceId: "workspace-a",
        subChatId: "thread-a",
        targetObjectId: "object-b",
      }),
    ).toThrow(/workspace/i)
    expect(() =>
      insertActivity(sqlite, {
        id: "activity-cross-object",
        workspaceId: "workspace-a",
        subChatId: "thread-a",
        objectId: "object-b",
      }),
    ).toThrow(/workspace/i)
    expect(() =>
      insertActivity(sqlite, {
        id: "activity-cross-suggestion",
        workspaceId: "workspace-a",
        subChatId: "thread-a",
        suggestionId: "suggestion-b",
      }),
    ).toThrow(/workspace/i)
  })

  it("prevents moving a targeted object to another workspace", () => {
    seedWorkspace(sqlite, "workspace-a", "thread-a")
    seedWorkspace(sqlite, "workspace-b", "thread-b")
    insertObject(sqlite, {
      id: "object-a",
      workspaceId: "workspace-a",
    })
    insertSuggestion(sqlite, {
      id: "suggestion-a",
      workspaceId: "workspace-a",
      subChatId: "thread-a",
      targetObjectId: "object-a",
    })
    insertActivity(sqlite, {
      id: "activity-a",
      workspaceId: "workspace-a",
      objectId: "object-a",
    })

    expect(() =>
      sqlite
        .prepare(
          "UPDATE workspace_objects SET workspace_id = ? WHERE id = ?",
        )
        .run("workspace-b", "object-a"),
    ).toThrow(/workspace/i)
    expect(
      sqlite
        .prepare("SELECT workspace_id FROM workspace_objects WHERE id = ?")
        .get("object-a"),
    ).toEqual({ workspace_id: "workspace-a" })
  })

  it("prevents moving a targeted suggestion to another workspace", () => {
    seedWorkspace(sqlite, "workspace-a", "thread-a")
    seedWorkspace(sqlite, "workspace-b", "thread-b")
    insertSuggestion(sqlite, {
      id: "suggestion-a",
      workspaceId: "workspace-a",
      subChatId: "thread-a",
    })
    insertActivity(sqlite, {
      id: "activity-a",
      workspaceId: "workspace-a",
      suggestionId: "suggestion-a",
    })

    expect(() =>
      sqlite
        .prepare(
          `UPDATE workspace_suggestions
           SET workspace_id = ?, source_sub_chat_id = ?
           WHERE id = ?`,
        )
        .run("workspace-b", "thread-b", "suggestion-a"),
    ).toThrow(/workspace/i)
    expect(
      sqlite
        .prepare("SELECT workspace_id FROM workspace_suggestions WHERE id = ?")
        .get("suggestion-a"),
    ).toEqual({ workspace_id: "workspace-a" })
  })

  it("keeps activity and extraction-job workspace identities immutable", () => {
    seedWorkspace(sqlite, "workspace-a", "thread-a")
    seedWorkspace(sqlite, "workspace-b", "thread-b")
    insertActivity(sqlite, {
      id: "activity-a",
      workspaceId: "workspace-a",
    })
    insertJob(sqlite, "job-a", "workspace-a", "thread-a")

    expect(() =>
      sqlite
        .prepare("UPDATE workspace_activity SET workspace_id = ? WHERE id = ?")
        .run("workspace-b", "activity-a"),
    ).toThrow(/workspace/i)
    expect(() =>
      sqlite
        .prepare(
          `UPDATE workspace_extraction_jobs
           SET workspace_id = ?, source_sub_chat_id = ?
           WHERE id = ?`,
        )
        .run("workspace-b", "thread-b", "job-a"),
    ).toThrow(/workspace/i)
  })

  it("rejects a source-thread parent move only while references would mismatch", () => {
    seedWorkspace(sqlite, "workspace-a", "thread-a")
    seedWorkspace(sqlite, "workspace-b", "thread-b")
    sqlite
      .prepare("INSERT INTO sub_chats (id, chat_id) VALUES (?, ?)")
      .run("thread-unreferenced", "workspace-a")
    insertObject(sqlite, {
      id: "object-a",
      workspaceId: "workspace-a",
      subChatId: "thread-a",
    })
    insertSuggestion(sqlite, {
      id: "suggestion-a",
      workspaceId: "workspace-a",
      subChatId: "thread-a",
    })
    insertJob(sqlite, "job-a", "workspace-a", "thread-a")
    insertActivity(sqlite, {
      id: "activity-a",
      workspaceId: "workspace-a",
      subChatId: "thread-a",
    })

    expect(() =>
      sqlite
        .prepare("UPDATE sub_chats SET chat_id = ? WHERE id = ?")
        .run("workspace-b", "thread-a"),
    ).toThrow(/workspace/i)
    expect(() =>
      sqlite
        .prepare("UPDATE sub_chats SET chat_id = ? WHERE id = ?")
        .run("workspace-b", "thread-unreferenced"),
    ).not.toThrow()
  })

  it("requires suggestion source turn ID and inspectable excerpt", () => {
    seedWorkspace(sqlite, "workspace-a", "thread-a")
    const insert = sqlite.prepare(
      `INSERT INTO workspace_suggestions (
        id, workspace_id, type, status, title, body, data,
        source_sub_chat_id, source_turn_id, source_excerpt, confidence,
        revision, created_at, updated_at
      ) VALUES (?, 'workspace-a', 'task', 'pending', 'Title', '', '{}',
        'thread-a', ?, ?, 0.8, 1, 1000, 1000)`,
    )

    expect(() => insert.run("missing-turn", null, "excerpt")).toThrow()
    expect(() => insert.run("missing-excerpt", "turn", null)).toThrow()
    expect(() => insert.run("empty-excerpt", "turn", "   ")).toThrow()
  })

  it("requires a status valid for the object discriminator", () => {
    seedWorkspace(sqlite, "workspace-a", "thread-a")
    expect(() =>
      sqlite
        .prepare(
          `INSERT INTO workspace_objects (
            id, workspace_id, type, title, body, data,
            revision, created_at, updated_at
          ) VALUES (
            'missing-status', 'workspace-a', 'decision', 'Decision',
            '', '{}', 1, 1000, 1000
          )`,
        )
        .run(),
    ).toThrow()
    expect(() =>
      insertObject(sqlite, {
        id: "invalid-status",
        workspaceId: "workspace-a",
        type: "decision",
        status: "open",
      }),
    ).toThrow()
    expect(() =>
      insertObject(sqlite, {
        id: "valid-status",
        workspaceId: "workspace-a",
        type: "decision",
        status: "accepted",
      }),
    ).not.toThrow()
  })

  it("cascades all intelligence rows when a workspace is deleted", () => {
    seedWorkspace(sqlite, "workspace-a", "thread-a")
    insertObject(sqlite, {
      id: "object-a",
      workspaceId: "workspace-a",
      subChatId: "thread-a",
    })
    insertSuggestion(sqlite, {
      id: "suggestion-a",
      workspaceId: "workspace-a",
      subChatId: "thread-a",
      targetObjectId: "object-a",
    })
    insertJob(sqlite, "job-a", "workspace-a", "thread-a")
    insertActivity(sqlite, {
      id: "activity-a",
      workspaceId: "workspace-a",
      subChatId: "thread-a",
      objectId: "object-a",
      suggestionId: "suggestion-a",
    })

    sqlite.prepare("DELETE FROM chats WHERE id = ?").run("workspace-a")

    for (const table of [
      "workspace_objects",
      "workspace_suggestions",
      "workspace_extraction_jobs",
      "workspace_activity",
    ]) {
      const row = sqlite
        .prepare(`SELECT COUNT(*) AS count FROM ${table}`)
        .get() as { count: number }
      expect(row.count, table).toBe(0)
    }
  })

  it("returns only objects owned by the requested workspace", () => {
    seedWorkspace(sqlite, "workspace-a", "thread-a")
    seedWorkspace(sqlite, "workspace-b", "thread-b")
    insertObject(sqlite, {
      id: "object-a",
      workspaceId: "workspace-a",
      subChatId: "thread-a",
    })
    insertObject(sqlite, {
      id: "object-b",
      workspaceId: "workspace-b",
      subChatId: "thread-b",
    })

    const ids = sqlite
      .prepare(
        "SELECT id FROM workspace_objects WHERE workspace_id = ? ORDER BY id",
      )
      .all("workspace-a")
      .map((row: unknown) => (row as { id: string }).id)

    expect(ids).toEqual(["object-a"])
  })
})
