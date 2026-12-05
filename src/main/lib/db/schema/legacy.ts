/**
 * Tables that exist in every profile database but have no code left. They
 * are described here exactly as their migrations created them so Drizzle is
 * the one schema (schema-matches-migrations.test.ts) and `drizzle-kit
 * generate` stays silent. Nothing reads or writes them through Drizzle:
 *
 *  - hub_runtime (0019): the key/value store behind src/main/lib/db/kv.ts;
 *    kept raw so the helper owns every statement.
 *  - notes / note_folders / note_templates (0012, 0017): retired; migration
 *    0053 copied the notes into the diary space «Заметки». The originals stay.
 *  - workspace_objects (0021): the workspace-objects feature was removed and
 *    the table is empty, but workspace_suggestions.target_object_id,
 *    workspace_activity.object_id and the sub_chats guard trigger still name
 *    it, so the startup drop (src/main/lib/db/legacy-tables.ts) keeps it until
 *    those are rebuilt without the references.
 *
 * The other dead tables (workspace boards, workspace memory mapping, the
 * autonomous orchestrator, claude_code_credentials) are dropped by that
 * startup step once empty and have no Drizzle definition any more.
 */
import {
  check,
  index,
  integer,
  real,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core"
import { sql } from "drizzle-orm"
import { chats, subChats } from "./index"

// ============ HUB RUNTIME KEY/VALUE (0019) ============
export const hubRuntime = sqliteTable("hub_runtime", {
  key: text("key").primaryKey(),
  value: text("value"),
})

// ============ NOTES (retired, 0012 + 0017) ============
export const noteFolders = sqliteTable("note_folders", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  parentId: text("parent_id"),
  position: integer("position").notNull().default(0),
  createdAt: integer("created_at"),
  updatedAt: integer("updated_at"),
})

export const noteTemplates = sqliteTable("note_templates", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  title: text("title").notNull().default(""),
  content: text("content").notNull().default(""),
  contentHtml: text("content_html"),
  createdAt: integer("created_at"),
  updatedAt: integer("updated_at"),
})

export const notes = sqliteTable("notes", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  content: text("content").notNull().default(""),
  category: text("category"),
  tags: text("tags").notNull().default("[]"),
  isImportant: integer("is_important").notNull().default(0),
  createdAt: integer("created_at"),
  updatedAt: integer("updated_at"),
  contentHtml: text("content_html"),
  folderId: text("folder_id").references(() => noteFolders.id, { onDelete: "set null" }),
  deletedAt: integer("deleted_at"),
  isPinned: integer("is_pinned").notNull().default(0),
  mood: integer("mood"),
  moodEnergy: integer("mood_energy"),
  moodStress: integer("mood_stress"),
  noteDate: text("note_date"),
}, table => [
  index("notes_deleted_at_idx").on(table.deletedAt),
  index("notes_folder_id_idx").on(table.folderId),
  index("notes_note_date_idx").on(table.noteDate),
])

// ============ WORKSPACE OBJECTS (removed feature, 0021; still referenced) ============
export const workspaceObjects = sqliteTable("workspace_objects", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => chats.id, { onDelete: "cascade" }),
  type: text("type").notNull(),
  status: text("status").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull().default(""),
  data: text("data").notNull().default("{}"),
  sourceSubChatId: text("source_sub_chat_id").references(() => subChats.id, { onDelete: "set null" }),
  sourceTurnId: text("source_turn_id"),
  sourceToolResultId: text("source_tool_result_id"),
  sourceExcerpt: text("source_excerpt"),
  confidence: real("confidence"),
  revision: integer("revision").notNull().default(1),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
}, table => [
  index("workspace_objects_workspace_type_idx").on(table.workspaceId, table.type),
  index("workspace_objects_workspace_status_idx").on(table.workspaceId, table.status),
  index("workspace_objects_source_sub_chat_idx").on(table.sourceSubChatId),
  check(
    "workspace_objects_type_status_check",
    sql`(${table.type} = 'task' AND ${table.status} IN ('open', 'in_progress', 'blocked', 'done', 'archived')) OR
		(${table.type} = 'decision' AND ${table.status} IN ('proposed', 'accepted', 'superseded', 'archived')) OR
		(${table.type} = 'risk' AND ${table.status} IN ('open', 'mitigated', 'accepted', 'archived')) OR
		(${table.type} = 'milestone' AND ${table.status} IN ('planned', 'reached', 'missed', 'archived')) OR
		(${table.type} = 'note' AND ${table.status} IN ('active', 'archived')) OR
		(${table.type} = 'file' AND ${table.status} IN ('active', 'missing', 'archived')) OR
		(${table.type} = 'link' AND ${table.status} IN ('active', 'archived')) OR
		(${table.type} = 'next_action' AND ${table.status} IN ('pending', 'in_progress', 'done', 'archived')) OR
		(${table.type} = 'agent_output' AND ${table.status} IN ('available', 'archived'))`,
  ),
])
