-- Tables that their modules used to create on first use (CREATE TABLE IF NOT
-- EXISTS at runtime): the voice settings/clones/vocabulary and the server's
-- agent and lock-screen token stores. The DDL is the one the modules ran, so
-- a database that already has a table keeps it (and its rows) unchanged.
-- Timestamps are Unix milliseconds.
CREATE TABLE IF NOT EXISTS voice_settings (
  id TEXT PRIMARY KEY NOT NULL,
  settings TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS voice_clones (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  gender TEXT NOT NULL,
  pitch_hz REAL,
  duration_sec REAL,
  consent INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS voice_vocabulary (
  id TEXT PRIMARY KEY NOT NULL,
  term TEXT NOT NULL,
  aliases TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS api_agent_tokens (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  scopes TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  last_seen_at INTEGER,
  revoked_at INTEGER
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS api_locked_assistant_tokens (
  id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL,
  sub_chat_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER,
  revoked_at INTEGER
);
