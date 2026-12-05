CREATE TABLE IF NOT EXISTS content_spaces (id text PRIMARY KEY NOT NULL, name text NOT NULL, description text NOT NULL DEFAULT '', instructions text NOT NULL DEFAULT '', created_at integer, updated_at integer);
--> statement-breakpoint
INSERT OR IGNORE INTO content_spaces(id,name,created_at,updated_at) VALUES ('diary-default','Дневник',unixepoch(),unixepoch());
--> statement-breakpoint
ALTER TABLE diary_entries ADD COLUMN space_id text NOT NULL DEFAULT 'diary-default';
--> statement-breakpoint
ALTER TABLE diary_entries ADD COLUMN content_markdown text;
--> statement-breakpoint
ALTER TABLE diary_entries ADD COLUMN content_format text;
--> statement-breakpoint
ALTER TABLE diary_entries ADD COLUMN revision integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE diary_entries ADD COLUMN deleted_at integer;
--> statement-breakpoint
ALTER TABLE diary_folders ADD COLUMN space_id text NOT NULL DEFAULT 'diary-default';
--> statement-breakpoint
ALTER TABLE chats ADD COLUMN document_space_id text;
--> statement-breakpoint
CREATE TABLE diary_history (id text PRIMARY KEY NOT NULL, entry_id text NOT NULL, revision integer NOT NULL, snapshot text NOT NULL, actor text NOT NULL DEFAULT 'user', created_at integer);
--> statement-breakpoint
CREATE INDEX diary_history_entry_idx ON diary_history(entry_id, revision);
--> statement-breakpoint
CREATE TABLE diary_ai_operations (id text PRIMARY KEY NOT NULL, request_hash text NOT NULL, result text NOT NULL, created_at integer);

--> statement-breakpoint
ALTER TABLE diary_folders ADD COLUMN revision integer NOT NULL DEFAULT 0;

--> statement-breakpoint
ALTER TABLE diary_folders ADD COLUMN deleted_at integer;

--> statement-breakpoint
ALTER TABLE content_spaces ADD COLUMN deleted_at integer;
