// @ts-expect-error Node 24 SQLite fixture
import { DatabaseSync } from "node:sqlite"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import * as schema from "../../db/schema"

/** Statements of the real migration that create `gora_agents` (the ALTERs of other tables are skipped). */
function agentTableStatements(): string[] {
  const file = readFileSync(join(__dirname, "../../../../../drizzle/0067_gora_agents.sql"), "utf8")
  return file.split("--> statement-breakpoint").map((part) => part.trim()).filter((part) => /gora_agents/.test(part) && !/^ALTER/.test(part))
}

/** An in-memory profile database with the system-agent tables and the minimal chat tables. */
export function createAgentsDb(extraSql = "") {
  const sqlite = new DatabaseSync(":memory:")
  sqlite.exec(`CREATE TABLE hub_runtime(key text primary key, value text);
 CREATE TABLE projects(id text primary key,name text not null,path text not null unique,created_at integer,updated_at integer,git_remote_url text,git_provider text,git_owner text,git_repo text,icon_path text,icon_asset_id text,visibility text not null default 'normal',access text not null default 'owner');
 CREATE TABLE chats(id text primary key,name text,project_id text,created_at integer,updated_at integer,archived_at integer,deleted_at integer,kind text not null default 'workspace',document_space_id text,agent_id text,parent_chat_id text,worktree_path text,branch text,base_branch text,pr_url text,pr_number integer);
 CREATE TABLE sub_chats(id text primary key,name text,chat_id text,session_id text,stream_id text,mode text default 'agent',messages text default '[]',message_revision integer default 0,working_dir text,provider text,model text,created_at integer,updated_at integer);`)
  for (const statement of agentTableStatements()) sqlite.exec(statement)
  if (extraSql) sqlite.exec(extraSql)
  const adapter = {
    // better-sqlite3's `transaction(fn)`: a function with one variant per locking behaviour.
    transaction: (fn: (...args: any[]) => any) => {
      const run = (...args: any[]) => {
        sqlite.exec("BEGIN")
        try { const result = fn(...args); sqlite.exec("COMMIT"); return result } catch (error) { sqlite.exec("ROLLBACK"); throw error }
      }
      return Object.assign(run, { default: run, deferred: run, immediate: run, exclusive: run })
    },
    prepare: (query: string) => {
      const stmt = sqlite.prepare(query)
      return {
        run: (...args: any[]) => stmt.run(...args),
        get: (...args: any[]) => stmt.get(...args),
        all: (...args: any[]) => stmt.all(...args),
        raw: () => ({
          get: (...args: any[]) => { stmt.setReturnArrays(true); return stmt.get(...args) },
          all: (...args: any[]) => { stmt.setReturnArrays(true); return stmt.all(...args) },
        }),
      }
    },
  }
  return { db: drizzle(adapter as any, { schema }), sqlite }
}
