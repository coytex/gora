CREATE TABLE space_entry_metadata (entry_id text PRIMARY KEY NOT NULL, parent_entry_id text, last_opened_at integer, updated_at integer NOT NULL);
--> statement-breakpoint
CREATE TABLE space_comments (id text PRIMARY KEY NOT NULL, entry_id text NOT NULL, body text NOT NULL, quote text, from_offset integer, to_offset integer, revision integer NOT NULL, resolved integer DEFAULT 0 NOT NULL, deleted_at integer, created_at integer NOT NULL, updated_at integer NOT NULL);
--> statement-breakpoint
CREATE TABLE space_sources (id text PRIMARY KEY NOT NULL, space_id text NOT NULL, name text NOT NULL, kind text NOT NULL, mime_type text DEFAULT 'application/octet-stream' NOT NULL, size integer DEFAULT 0 NOT NULL, url text, local_path text, content_text text, extraction_status text NOT NULL, deleted_at integer, created_at integer NOT NULL, updated_at integer NOT NULL);
--> statement-breakpoint
CREATE INDEX space_sources_space_idx ON space_sources(space_id);
