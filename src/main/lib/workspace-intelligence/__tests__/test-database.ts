import Database from "better-sqlite3"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

export function createWorkspaceIntelligenceTestDatabase(): Database.Database {
  const sqlite = new Database(":memory:")
  sqlite.exec("PRAGMA foreign_keys = ON")
  sqlite.exec(`
    CREATE TABLE projects (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      path TEXT NOT NULL
    );
    CREATE TABLE chats (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind TEXT NOT NULL DEFAULT 'workspace',
      archived_at INTEGER
    );
    CREATE TABLE sub_chats (
      id TEXT PRIMARY KEY NOT NULL,
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      messages TEXT NOT NULL DEFAULT '[]',
      updated_at INTEGER
    );
  `)

  for (const filename of [
    "0021_workspace_intelligence.sql",
    "0022_workspace_boards.sql",
    "0023_parallel_blacklash.sql",
    "0027_workspace_runtime_hardening.sql",
  ]) {
    const migration = readFileSync(
      resolve(process.cwd(), "drizzle", filename),
      "utf8",
    )
    for (const statement of migration.split("--> statement-breakpoint")) {
      if (statement.trim()) sqlite.exec(statement)
    }
  }

  sqlite
    .prepare("INSERT INTO projects (id, name, path) VALUES (?, ?, ?)")
    .run("project", "Project", "/tmp/project")
  return sqlite
}

export function seedWorkspace(
  sqlite: Database.Database,
  workspaceId: string,
  subChatId: string,
): void {
  sqlite
    .prepare("INSERT INTO chats (id, project_id) VALUES (?, ?)")
    .run(workspaceId, "project")
  sqlite
    .prepare("INSERT INTO sub_chats (id, chat_id) VALUES (?, ?)")
    .run(subChatId, workspaceId)
}
