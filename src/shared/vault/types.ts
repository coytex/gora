/** Vault v1 wire contracts. Everything in VaultTransport is opaque ciphertext or public bookkeeping. */
export type HexId = string
export type ObjectId = string
export type StreamKind = 0 | 1 | 2
export type ObjectKind = 1 | 2 | 3 | 4
export interface EnvelopeInfo {
  envelope_id: HexId
  type: 1 | 2 | 3
  created_at: number
  superseded_by: HexId | null
  revoked_at: number | null
}
export interface VaultDescriptor {
  vault_id: HexId
  suite: 1
  format: 1
  created_at: number
  vrk_check: string
  envelopes: EnvelopeInfo[]
  head_revision: number
  head_hash: string
  recovery_verified_at: number | null
}
export interface TrustedHead {
  version: 1
  vault_id: HexId
  revision: number
  head_hash: string
  updated_at: number
  source: "commit" | "fetch" | "pairing" | "recovery" | "owner-accepted"
}
export interface RootProof {
  header: Uint8Array
  ct_sha256: string
}
export interface RootRecord extends RootProof {
  ct: Uint8Array | null
  head_hash: string
  device_id: string
  committed_at: number
}
export interface CommitRefs {
  add_versions: HexId[]
  retire_versions: HexId[]
  manifest_objects: ObjectId[]
}
export interface UploadDeclaration {
  version_id: HexId
  streams: Array<{ kind: StreamKind; segment_count: number; ct_bytes: number }>
}
export interface UploadSession {
  session_id: HexId
  expires_at: number
  received: ObjectId[]
}
export interface PublishVersion {
  version_id: HexId
  session_id: HexId
  vrec: ObjectId
  streams: Array<{ kind: StreamKind; segments: ObjectId[] }>
}
export interface StoredVersion {
  version_id: HexId
  vrec: ObjectId
  streams: Array<{ kind: StreamKind; segments: ObjectId[] }>
  state: 1 | 2 | 3
}
export interface VaultQuota {
  used_bytes: number
  staged_bytes: number
  object_count: number
  limit_bytes: number | null
}
export interface CreateVaultRequest {
  vault_id: HexId
  created_at: number
  vrk_check: string
  envelopes: Uint8Array[]
  root: Uint8Array
  snapshot: Uint8Array
}
export type CommitResult =
  { accepted: true; root: RootRecord } | { accepted: false; root: RootRecord }
export interface VaultBackup {
  descriptor: VaultDescriptor
  envelopes: Uint8Array[]
  roots: RootRecord[]
  objects: Array<{ id: ObjectId; kind: ObjectKind; bytes: Uint8Array }>
  manifest: {
    vault_id: HexId
    root_revision: number
    head_hash: string
    objects: Array<{ id: ObjectId; kind: ObjectKind; bytes: number }>
    created_at: number
  }
}
/** Ciphertext inventory only. The bounded export lease protects objects during transfer. */
export type VaultBackupManifest = Omit<VaultBackup, "objects"> & {
  lease_expires_at: number
}
export interface VaultTransport {
  listVaults(): Promise<VaultDescriptor[]>
  createVault(input: CreateVaultRequest): Promise<VaultDescriptor>
  descriptor(vaultId: HexId): Promise<VaultDescriptor>
  envelope(vaultId: HexId, envelopeId: HexId): Promise<Uint8Array>
  putEnvelope(
    vaultId: HexId,
    bytes: Uint8Array,
    supersedes?: HexId,
  ): Promise<void>
  revokeEnvelope(vaultId: HexId, envelopeId: HexId): Promise<void>
  markRecoveryVerified(vaultId: HexId): Promise<void>
  beginUpload(vaultId: HexId, input: UploadDeclaration): Promise<UploadSession>
  putObject(
    vaultId: HexId,
    sessionId: HexId,
    id: ObjectId,
    bytes: Uint8Array,
    kind: 1 | 2,
  ): Promise<void>
  uploadStatus(vaultId: HexId, sessionId: HexId): Promise<UploadSession>
  uploadObject(
    vaultId: HexId,
    sessionId: HexId,
    objectId: ObjectId,
  ): Promise<Uint8Array>
  abortUpload(vaultId: HexId, sessionId: HexId): Promise<void>
  publishVersion(vaultId: HexId, input: PublishVersion): Promise<void>
  putManifest(
    vaultId: HexId,
    id: ObjectId,
    bytes: Uint8Array,
    kind: 3 | 4,
  ): Promise<void>
  object(vaultId: HexId, objectId: ObjectId): Promise<Uint8Array>
  version(vaultId: HexId, versionId: HexId): Promise<StoredVersion>
  root(vaultId: HexId): Promise<RootRecord>
  roots(vaultId: HexId, from: number, to: number): Promise<RootProof[]>
  commitRoot(
    vaultId: HexId,
    input: { root: Uint8Array; expected_revision: number; refs: CommitRefs },
  ): Promise<CommitResult>
  quota(vaultId: HexId): Promise<VaultQuota>
  backup?(vaultId: HexId): Promise<VaultBackup>
  backupManifest?(vaultId: HexId): Promise<VaultBackupManifest>
}
export interface VersionInfo {
  id: HexId
  size: number
  created_at: number
  device_id: HexId
  vrec: ObjectId
  ct_bytes: number
  conflict_of: HexId | null
  source_changed: boolean
}
export interface CatalogNode {
  id: HexId
  kind: "folder" | "file"
  parent: HexId | null
  name: string
  created_at: number
  modified_at: number
  trashed_at: number | null
  trash_origin: { parent: HexId | null; name: string } | null
  mime?: string
  size?: number
  current_version?: HexId
  versions?: VersionInfo[]
}
export interface Catalog {
  v: 1
  revision: number
  nodes: CatalogNode[]
  counters: Record<string, number>
}
export type CatalogOp =
  | { op: "upsert_node"; node: CatalogNode }
  | { op: "move"; node: HexId; parent: HexId | null; name: string }
  | { op: "add_version"; file: HexId; version: VersionInfo }
  | { op: "set_current"; file: HexId; version: HexId }
  | { op: "set_vrec"; file: HexId; version: HexId; vrec: ObjectId }
  | { op: "trash"; node: HexId; at: number }
  | { op: "restore" | "purge_node"; node: HexId }
  | { op: "purge_version"; file: HexId; version: HexId }
  | { op: "set_index"; generation: HexId; vrec: ObjectId }
export interface RootBody {
  v: 1
  snapshot: { id: ObjectId; revision: number }
  deltas: ObjectId[]
  index: { generation: HexId; vrec: ObjectId } | null
  device_id: HexId
  created_at: number
  note: string
}
export interface DeltaBody {
  v: 1
  revision: number
  base_revision: number
  ops: CatalogOp[]
}
export interface StreamRecord {
  kind: StreamKind
  wdk: string
  segment_size: number
  length: number
  plain_hash: string
  segments: Array<{ id: ObjectId; ct_len: number }>
}
export interface VersionRecord {
  v: 1
  created_at: number
  device_id: HexId
  source: { mime: string; name: string; mtime: number | null }
  streams: StreamRecord[]
  source_changed_during_upload: boolean
}
export interface SourceFingerprint {
  size: number
  mtime_ns: string
  ctime_ns: string
  inode: string
  dev: string
}
export interface ResumeState {
  v: 1
  vault_id: HexId
  version_id: HexId
  file_id: HexId
  device_id: HexId
  session_id: HexId
  dk: string
  np: string
  length: number
  segment_size: number
  hwm: number
  objects: Array<{ id: ObjectId; ct_len: number }>
  fingerprint: SourceFingerprint
}
