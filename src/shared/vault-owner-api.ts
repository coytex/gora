import type { CatalogNode, VaultQuota } from "./vault/types"

export interface VaultRuntimeIdentity {
  serverId: string
  profileId: string
  vaultId: string | null
}
export interface VaultDisclosureRecipient {
  requestId: string
  serverId: string
  profileId: string
  taskId: string
  runId: string
  providerId: string
  agentLineage: string[]
  recipient: string
  expiresAt: number
}
export interface VaultDisclosureReceipt {
  id: string
  requestId: string
  taskId: string
  runId: string
  providerId: string
  recipient: string
  files: Array<{
    fileId: string
    versionId: string
    name: string
    size: number
  }>
  createdAt: number
  expiresAt: number
  state: "active" | "expired" | "revoked"
  cleanupPending?: boolean
}
export interface VaultOwnerState {
  state: "locked" | "unlocked"
  vaultId: string | null
  runtime: VaultRuntimeIdentity
  privateViewBlocked?: boolean
  /** A separately opened owner backup; mutation, mounting and disclosure are disabled. */
  readOnly?: boolean
  needsHeadTrust: boolean
  recoveryVerified: boolean
  notices: string[]
  head: { revision: number; hash: string } | null
  files: CatalogNode[]
  quota: VaultQuota | null
  privateVolume: {
    state: string
    safeForBroadControl: boolean
    pendingRequests: number
    queuedWrites?: number
    uploading?: string | null
    cacheNotice: string
    message?: string
  } | null
  disclosures: VaultDisclosureReceipt[]
  broadControlBlocked: boolean
  /** Signed in on this Mac: the next launch opens the cloud without the password. */
  autoUnlock?: boolean
}
export type VaultOwnerCommand =
  | {
      action:
        | "create"
        | "unlock"
        | "recover"
        | "lock"
        | "refresh"
        | "verify-recovery"
        | "change-password"
        | "rotate-recovery"
        | "backup-export"
        | "backup-restore"
        | "mount"
        | "unmount"
        | "resume-mount"
        | "accept-head"
        | "reindex"
        | "sign-out"
        | "open-finder"
    }
  | { action: "folder"; name: string; parent: string | null }
  | { action: "rename"; id: string; name: string }
  | { action: "move"; id: string; parent: string | null; name: string }
  | { action: "trash" | "restore" | "purge"; id: string }
  | {
      action: "version-current" | "version-purge"
      id: string
      versionId: string
      expectedVersion: string
    }
  | {
      action: "import"
      parent: string | null
      fileId?: string
      expectedVersion?: string
    }
  | { action: "export"; id: string; versionId: string }
  | { action: "convenience"; enabled: boolean }
  | { action: "revoke-disclosure"; id: string }
export interface VaultOwnerPreview {
  kind: "text" | "image" | "unsupported"
  text?: string
  dataUrl?: string
  truncated?: boolean
  notice: string
}
export interface VaultOwnerApi {
  /** Synchronous renderer clear is acknowledged before main admits broad control. */
  onPurge(callback: () => void): () => void
  getState(): Promise<VaultOwnerState>
  command(input: VaultOwnerCommand): Promise<VaultOwnerState>
  search(query: string): Promise<
    Array<{
      fileId: string
      name: string
      path: string
      mime: string
      modifiedAt: number
    }>
  >
  preview(input: { id: string; versionId: string }): Promise<VaultOwnerPreview>
  disclosureRequest(requestId: string): Promise<VaultDisclosureRecipient>
  disclose(input: {
    requestId: string
    files: Array<{ fileId: string; versionId: string }>
    durationMs: number
  }): Promise<VaultOwnerState>
}
