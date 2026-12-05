import {
  sqliteTable,
  text,
  integer,
  blob,
  primaryKey,
} from "drizzle-orm/sqlite-core"
// Public ciphertext bookkeeping only. Plaintext lives exclusively in owner-disclosed staging.
// Every `vault_id` references vault(id) exactly as migration 0043 wrote it (no ON DELETE action).
export const vault = sqliteTable("vault", {
  id: text("id").primaryKey(),
  suite: integer("suite").notNull(),
  format: integer("format").notNull(),
  createdAt: integer("created_at").notNull(),
  vrkCheck: text("vrk_check").notNull(),
  headRevision: integer("head_revision").notNull(),
  headHash: text("head_hash").notNull(),
  quotaLimitBytes: integer("quota_limit_bytes"),
})
export const vaultEnvelopes = sqliteTable("vault_envelopes", {
  envelopeId: text("envelope_id").primaryKey(),
  vaultId: text("vault_id").notNull().references(() => vault.id),
  type: integer("type").notNull(),
  bytes: blob("bytes", { mode: "buffer" }).notNull(),
  createdAt: integer("created_at").notNull(),
  supersededBy: text("superseded_by"),
  revokedAt: integer("revoked_at"),
})
export const vaultRoots = sqliteTable(
  "vault_roots",
  {
    vaultId: text("vault_id").notNull().references(() => vault.id),
    revision: integer("revision").notNull(),
    header: blob("header", { mode: "buffer" }).notNull(),
    ct: blob("ct", { mode: "buffer" }),
    ctSha256: text("ct_sha256").notNull(),
    headHash: text("head_hash").notNull(),
    deviceId: text("device_id").notNull(),
    committedAt: integer("committed_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.vaultId, t.revision] })],
)
export const vaultManifestObjects = sqliteTable(
  "vault_manifest_objects",
  {
    vaultId: text("vault_id").notNull().references(() => vault.id),
    objectId: text("object_id").notNull(),
    kind: integer("kind").notNull(),
    firstRevision: integer("first_revision").notNull(),
    supersededAtRevision: integer("superseded_at_revision"),
  },
  (t) => [primaryKey({ columns: [t.vaultId, t.objectId] })],
)
export const vaultUploadSessions = sqliteTable("vault_upload_sessions", {
  sessionId: text("session_id").primaryKey(),
  vaultId: text("vault_id").notNull().references(() => vault.id),
  versionId: text("version_id").notNull(),
  deviceId: text("device_id").notNull(),
  declaredJson: text("declared_json").notNull(),
  state: integer("state").notNull(),
  createdAt: integer("created_at").notNull(),
  lastActivityAt: integer("last_activity_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
})
export const vaultObjects = sqliteTable(
  "vault_objects",
  {
    vaultId: text("vault_id").notNull().references(() => vault.id),
    objectId: text("object_id").notNull(),
    kind: integer("kind").notNull(),
    byteLength: integer("byte_length").notNull(),
    state: integer("state").notNull(),
    sessionId: text("session_id"),
    createdAt: integer("created_at").notNull(),
    publishedAt: integer("published_at"),
  },
  (t) => [primaryKey({ columns: [t.vaultId, t.objectId] })],
)
export const vaultVersions = sqliteTable(
  "vault_versions",
  {
    vaultId: text("vault_id").notNull().references(() => vault.id),
    versionId: text("version_id").notNull(),
    vrecObjectId: text("vrec_object_id").notNull(),
    ctBytes: integer("ct_bytes").notNull(),
    state: integer("state").notNull(),
    referencedAtRevision: integer("referenced_at_revision"),
    retiredAtRevision: integer("retired_at_revision"),
    deviceId: text("device_id").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.vaultId, t.versionId] })],
)
export const vaultVersionSegments = sqliteTable(
  "vault_version_segments",
  {
    vaultId: text("vault_id").notNull().references(() => vault.id),
    versionId: text("version_id").notNull(),
    streamKind: integer("stream_kind").notNull(),
    idx: integer("idx").notNull(),
    objectId: text("object_id").notNull(),
    ctLen: integer("ct_len").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.vaultId, t.versionId, t.streamKind, t.idx] }),
  ],
)
export const vaultBackupSets = sqliteTable("vault_backup_sets", {
  id: text("id").primaryKey(),
  vaultId: text("vault_id").notNull().references(() => vault.id),
  rootRevision: integer("root_revision").notNull(),
  path: text("path").notNull(),
  createdAt: integer("created_at").notNull(),
  expiresAt: integer("expires_at"),
  verifiedAt: integer("verified_at"),
})
export const vaultDisclosureGrants = sqliteTable("vault_disclosure_grants", {
  grantId: text("grant_id").primaryKey(),
  vaultId: text("vault_id").notNull().references(() => vault.id),
  runId: text("run_id").notNull(),
  taskId: text("task_id").notNull(),
  providerId: text("provider_id").notNull(),
  agentLineage: text("agent_lineage").notNull(),
  deviceId: text("device_id").notNull(),
  createdAt: integer("created_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
  revokedAt: integer("revoked_at"),
  endedReason: text("ended_reason"),
})
export const vaultDisclosureFiles = sqliteTable(
  "vault_disclosure_files",
  {
    grantId: text("grant_id").notNull().references(() => vaultDisclosureGrants.grantId),
    versionId: text("version_id").notNull(),
    displayName: text("display_name").notNull(),
    plainLength: integer("plain_length").notNull(),
    plainHash: text("plain_hash").notNull(),
    state: integer("state").notNull(),
    receivedAt: integer("received_at"),
  },
  (t) => [primaryKey({ columns: [t.grantId, t.versionId] })],
)
export const vaultLeases = sqliteTable("vault_leases", {
  id: text("id").primaryKey(),
  vaultId: text("vault_id").notNull().references(() => vault.id),
  kind: text("kind").notNull(),
  holder: text("holder").notNull(),
  expiresAt: integer("expires_at").notNull(),
})
export const vaultAudit = sqliteTable("vault_audit", {
  id: text("id").primaryKey(),
  vaultId: text("vault_id").notNull().references(() => vault.id),
  kind: text("kind").notNull(),
  deviceId: text("device_id"),
  grantId: text("grant_id"),
  revision: integer("revision"),
  detailsJson: text("details_json").notNull(),
  at: integer("at").notNull(),
})
