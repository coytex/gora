CREATE TABLE IF NOT EXISTS vault (
  id TEXT PRIMARY KEY,
  suite INTEGER NOT NULL,
  format INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  vrk_check TEXT NOT NULL,
  head_revision INTEGER NOT NULL,
  head_hash TEXT NOT NULL,
  quota_limit_bytes INTEGER
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS vault_envelopes (
  envelope_id TEXT PRIMARY KEY,
  vault_id TEXT NOT NULL REFERENCES VAULT(ID),
  type INTEGER NOT NULL,
  bytes BLOB NOT NULL,
  created_at INTEGER NOT NULL,
  superseded_by TEXT,
  revoked_at INTEGER
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS vault_roots (
  vault_id TEXT NOT NULL REFERENCES VAULT(ID),
  revision INTEGER NOT NULL,
  header BLOB NOT NULL,
  ct BLOB,
  ct_sha256 TEXT NOT NULL,
  head_hash TEXT NOT NULL,
  device_id TEXT NOT NULL,
  committed_at INTEGER NOT NULL,
  PRIMARY KEY (vault_id, revision)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS vault_manifest_objects (
  vault_id TEXT NOT NULL REFERENCES VAULT(ID),
  object_id TEXT NOT NULL,
  kind INTEGER NOT NULL,
  first_revision INTEGER NOT NULL,
  superseded_at_revision INTEGER,
  PRIMARY KEY (vault_id, object_id)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS vault_upload_sessions (
  session_id TEXT PRIMARY KEY,
  vault_id TEXT NOT NULL REFERENCES VAULT(ID),
  version_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  declared_json TEXT NOT NULL,
  state INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  last_activity_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS vault_objects (
  vault_id TEXT NOT NULL REFERENCES VAULT(ID),
  object_id TEXT NOT NULL,
  kind INTEGER NOT NULL,
  byte_length INTEGER NOT NULL,
  state INTEGER NOT NULL,
  session_id TEXT,
  created_at INTEGER NOT NULL,
  published_at INTEGER,
  PRIMARY KEY (vault_id, object_id)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS vault_versions (
  vault_id TEXT NOT NULL REFERENCES VAULT(ID),
  version_id TEXT NOT NULL,
  vrec_object_id TEXT NOT NULL,
  ct_bytes INTEGER NOT NULL,
  state INTEGER NOT NULL,
  referenced_at_revision INTEGER,
  retired_at_revision INTEGER,
  device_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (vault_id, version_id)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS vault_version_segments (
  vault_id TEXT NOT NULL REFERENCES VAULT(ID),
  version_id TEXT NOT NULL,
  stream_kind INTEGER NOT NULL,
  idx INTEGER NOT NULL,
  object_id TEXT NOT NULL,
  ct_len INTEGER NOT NULL,
  PRIMARY KEY (vault_id, version_id, stream_kind, idx)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS vault_backup_sets (
  id TEXT PRIMARY KEY,
  vault_id TEXT NOT NULL REFERENCES VAULT(ID),
  root_revision INTEGER NOT NULL,
  path TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  verified_at INTEGER
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS vault_disclosure_grants (
  grant_id TEXT PRIMARY KEY,
  vault_id TEXT NOT NULL REFERENCES VAULT(ID),
  run_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  agent_lineage TEXT NOT NULL,
  device_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  ended_reason TEXT
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS vault_disclosure_files (
  grant_id TEXT NOT NULL REFERENCES VAULT_DISCLOSURE_GRANTS(GRANT_ID),
  version_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  plain_length INTEGER NOT NULL,
  plain_hash TEXT NOT NULL,
  state INTEGER NOT NULL,
  received_at INTEGER,
  PRIMARY KEY (grant_id, version_id)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS vault_leases (
  id TEXT PRIMARY KEY,
  vault_id TEXT NOT NULL REFERENCES VAULT(ID),
  kind TEXT NOT NULL,
  holder TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS vault_audit (
  id TEXT PRIMARY KEY,
  vault_id TEXT NOT NULL REFERENCES VAULT(ID),
  kind TEXT NOT NULL,
  device_id TEXT,
  grant_id TEXT,
  revision INTEGER,
  details_json TEXT NOT NULL,
  at INTEGER NOT NULL
);
