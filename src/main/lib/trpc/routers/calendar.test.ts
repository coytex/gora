import Database from "better-sqlite3"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { drizzle } from "drizzle-orm/better-sqlite3"
import * as schema from "../../db/schema"

vi.mock("electron", () => ({
  app: {},
  BrowserWindow: class BrowserWindow {},
}))

const { createCalendarRouter } = await import("./calendar")

function createTestDatabase() {
  const sqlite = new Database(":memory:")
  sqlite.exec(`
    CREATE TABLE calendar_events (
      id text PRIMARY KEY NOT NULL, title text NOT NULL, description text,
      start_at integer NOT NULL, end_at integer, all_day integer NOT NULL DEFAULT 0,
      recurrence text, color text, completed integer NOT NULL DEFAULT 0,
      alert_minutes integer, created_at integer, updated_at integer
    );
    CREATE TABLE boards (
      id text PRIMARY KEY NOT NULL, title text NOT NULL, color text, archived_at integer, deleted_at integer
    );
    CREATE TABLE board_columns (
      id text PRIMARY KEY NOT NULL, board_id text NOT NULL, title text NOT NULL, deleted_at integer
    );
    CREATE TABLE board_members (
      id text PRIMARY KEY NOT NULL, board_id text NOT NULL, is_me integer NOT NULL DEFAULT 0,
      archived integer NOT NULL DEFAULT 0
    );
    CREATE TABLE board_tasks (
      id text PRIMARY KEY NOT NULL, board_id text NOT NULL, column_id text NOT NULL,
      title text NOT NULL, description text, due_date integer, completed integer NOT NULL DEFAULT 0,
      deleted_at integer, assignee_id text
    );
  `)
  return sqlite
}

describe("calendar entriesList", () => {
  let sqlite: Database.Database
  let caller: ReturnType<ReturnType<typeof createCalendarRouter>["createCaller"]>

  beforeEach(() => {
    sqlite = createTestDatabase()
    const db = drizzle(sqlite, { schema })
    caller = createCalendarRouter({
      getDatabase: () => db,
    }).createCaller({ getWindow: () => null, identity: { kind: "internal", source: "test" } })
  })

  afterEach(() => sqlite.close())

  it("projects in-range active tasks that are unassigned or assigned to the owner", async () => {
    sqlite.exec(`
      INSERT INTO calendar_events (id, title, start_at) VALUES ('event', 'Native event', 2);
      INSERT INTO boards (id, title, color, archived_at, deleted_at) VALUES
        ('active', 'Home', '#498370', NULL, NULL), ('deleted', 'Old', NULL, NULL, 1),
        ('archived-board', 'Shelf', NULL, 1, NULL);
      INSERT INTO board_columns (id, board_id, title, deleted_at) VALUES
        ('todo', 'active', 'Сделать', NULL), ('gone', 'active', 'Старое', 1),
        ('old-todo', 'deleted', 'Сделать', NULL), ('shelf-todo', 'archived-board', 'Сделать', NULL);
      INSERT INTO board_members (id, board_id, is_me, archived) VALUES
        ('me', 'active', 1, 0), ('other', 'active', 0, 0), ('archived-me', 'active', 1, 1),
        ('deleted-me', 'deleted', 1, 0);
      INSERT INTO board_tasks (id, board_id, column_id, title, description, due_date, assignee_id) VALUES
        ('mine', 'active', 'todo', 'Mine', 'Notes', 2, 'me'),
        ('other', 'active', 'todo', 'Other', NULL, 2, 'other'),
        ('unassigned', 'active', 'todo', 'Unassigned', NULL, 2, NULL),
        ('no-due', 'active', 'todo', 'No due date', NULL, NULL, NULL),
        ('archived', 'active', 'todo', 'Archived member', NULL, 2, 'archived-me'),
        ('dead-column', 'active', 'gone', 'Deleted column', NULL, 2, NULL),
        ('deleted-board', 'deleted', 'old-todo', 'Deleted board', NULL, 2, 'deleted-me'),
        ('archived-board', 'archived-board', 'shelf-todo', 'Archived board', NULL, 2, NULL),
        ('out-of-range', 'active', 'todo', 'Later', NULL, 3, 'me');
      INSERT INTO board_tasks
        (id, board_id, column_id, title, due_date, assignee_id, deleted_at)
      VALUES ('deleted-task', 'active', 'todo', 'Deleted task', 2, 'me', 1);
    `)
    const before = sqlite.prepare("SELECT COUNT(*) AS count FROM calendar_events").get()

    const entries = await caller.entriesList({ from: 1000, to: 2500 })

    expect(entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "event", sourceId: "event", title: "Native event" }),
      expect.objectContaining({
        kind: "boardTask", sourceId: "mine", boardId: "active", title: "Mine",
        boardTitle: "Home", boardColor: "#498370", columnId: "todo", columnTitle: "Сделать",
        description: "Notes",
      }),
      expect.objectContaining({ kind: "boardTask", sourceId: "unassigned" }),
    ]))
    expect(entries.filter((entry) => entry.kind === "boardTask").map((entry) => entry.sourceId).sort())
      .toEqual(["mine", "unassigned"])
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM calendar_events").get()).toEqual(before)
  })
})
