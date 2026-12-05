import { basename } from "node:path"
import { z } from "zod"
import { tm } from "../i18n"
import type { VaultClient } from "../vault/client"
import type { PrivateFinderService } from "../finder/private-volume"
import { PRIVATE_CACHE_NOTICE } from "../finder/private-volume"
import { openVaultBackup, writeVaultBackup } from "../vault/recovery"
import { mimeFromName } from "../assets/mime"
import { VaultError } from "../../../shared/vault/errors"
import type { CatalogNode, VaultBackup } from "../../../shared/vault/types"
import type {
  VaultDisclosureRecipient,
  VaultDisclosureReceipt,
  VaultOwnerApi,
  VaultOwnerCommand,
  VaultOwnerPreview,
  VaultOwnerState,
  VaultRuntimeIdentity,
} from "../../../shared/vault-owner-api"

export interface VaultOwnerNative {
  secret(
    purpose:
      | "create"
      | "unlock"
      | "recover"
      | "verify-recovery"
      | "change-password"
      | "backup-restore",
  ): Promise<string | null>
  confirm(title: string, detail: string): Promise<boolean>
  /** Show only in native owner UI, then return the owner's re-entered key; null leaves it unverified. */
  recovery(recoveryKey: string, rotated: boolean): Promise<string | null>
  openFiles(): Promise<string[]>
  saveFile(name: string, kind: "export" | "backup"): Promise<string | null>
  openBackup(): Promise<string | null>
}
export interface VaultDisclosureTransfer {
  resolveRequest(requestId: string): Promise<VaultDisclosureRecipient>
  /** Trusted root integration: authenticated transport and isolated per-run staging.
   * readChunks yields ephemeral buffers; consume each before advancing. Revoke
   * must remove staged plaintext and deny future access, including on restart. */
  stage(input: {
    grant: VaultDisclosureRecipient & { expiresAt: number }
    files: Array<{
      fileId: string
      versionId: string
      name: string
      size: number
      readChunks: () => AsyncGenerator<Uint8Array>
    }>
  }): Promise<{ receiptId: string }>
  revoke(
    receiptId: string,
    reason: "expired" | "revoked" | "locked" | "shutdown" | "failed",
  ): Promise<void>
}
export interface VaultOwnerOptions {
  getClient(): Promise<VaultClient>
  getPrivateVolume(): PrivateFinderService | null
  getRuntimeIdentity(): VaultRuntimeIdentity
  getBroadGrant(): boolean | Promise<boolean>
  native: VaultOwnerNative
  disclosure?: VaultDisclosureTransfer
  getBackup?: () => Promise<VaultBackup>
  onVaultSelected?: (vaultId: string) => void | Promise<void>
  now?: () => number
}
const id = z.string().regex(/^[0-9a-f]{32}$/),
  name = z
    .string()
    .min(1)
    .max(255)
    .superRefine((value, ctx) => {
      if (value === "." || value === ".." || /[\x00-\x1f/\\]/.test(value))
        ctx.addIssue({ code: "custom", message: tm("srvVault.controller.nameInvalid") })
    }),
  parent = id.nullable()
const simpleActions = [
  "create",
  "unlock",
  "recover",
  "lock",
  "refresh",
  "verify-recovery",
  "change-password",
  "rotate-recovery",
  "backup-export",
  "backup-restore",
  "mount",
  "unmount",
  "resume-mount",
  "accept-head",
  "reindex",
  "sign-out",
  "open-finder",
] as const
const commandSchema = z.union([
  z.object({ action: z.enum(simpleActions) }).strict(),
  z.object({ action: z.literal("folder"), name, parent }).strict(),
  z.object({ action: z.literal("rename"), id, name }).strict(),
  z.object({ action: z.literal("move"), id, parent, name }).strict(),
  z.object({ action: z.enum(["trash", "restore", "purge"]), id }).strict(),
  z
    .object({
      action: z.enum(["version-current", "version-purge"]),
      id,
      versionId: id,
      expectedVersion: id,
    })
    .strict(),
  z
    .object({
      action: z.literal("import"),
      parent,
      fileId: id.optional(),
      expectedVersion: id.optional(),
    })
    .strict(),
  z.object({ action: z.literal("export"), id, versionId: id }).strict(),
  z.object({ action: z.literal("convenience"), enabled: z.boolean() }).strict(),
  z
    .object({
      action: z.literal("revoke-disclosure"),
      id: z.string().min(1).max(256),
    })
    .strict(),
])
const selectionSchema = z.object({ id, versionId: id }).strict()
const discloseSchema = z
  .object({
    requestId: z.string().min(1).max(256),
    files: z
      .array(z.object({ fileId: id, versionId: id }).strict())
      .min(1)
      .max(20),
    durationMs: z
      .number()
      .int()
      .min(1000)
      .max(60 * 60_000),
  })
  .strict()
const requestIdSchema = z.string().min(1).max(256)
const PREVIEW_LIMIT = 256 * 1024,
  IMAGE_PREVIEW_LIMIT = 1024 * 1024,
  MAX_DISCLOSURE_BYTES = 256 * 1024 * 1024
const RASTER_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif"]
/** Metadata and extensions are hints; never send an active format to the image view. */
function rasterMime(bytes: Uint8Array): string | null {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (
    data.length >= 33 &&
    data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    data.readUInt32BE(8) === 13 && data.toString("ascii", 12, 16) === "IHDR" &&
    data.readUInt32BE(16) > 0 && data.readUInt32BE(20) > 0
  ) return "image/png"
  if (data.length >= 4 && data[0] === 255 && data[1] === 216 && data[2] === 255)
    return "image/jpeg"
  if (
    data.length >= 13 && ["GIF87a", "GIF89a"].includes(data.toString("ascii", 0, 6)) &&
    data.readUInt16LE(6) > 0 && data.readUInt16LE(8) > 0
  ) return "image/gif"
  if (
    data.length >= 20 && data.toString("ascii", 0, 4) === "RIFF" &&
    data.readUInt32LE(4) + 8 === data.length &&
    data.toString("ascii", 8, 12) === "WEBP" &&
    ["VP8 ", "VP8L", "VP8X"].includes(data.toString("ascii", 12, 16))
  ) return "image/webp"
  return null
}
// Marked so callers can show this message as is (it is already in the owner's language).
const error = (message: string) => Object.assign(new Error(message), { userFacing: true })
const sameRecipient = (
  left: VaultDisclosureRecipient,
  right: VaultDisclosureRecipient,
) => JSON.stringify(left) === JSON.stringify(right)

/** Trusted-main owner facade. It returns catalog/display data, never passwords,
 * recovery/root keys, file paths, a client instance, or a plaintext export API. */
export function createVaultOwnerController(options: VaultOwnerOptions) {
  let chain: Promise<unknown> = Promise.resolve(),
    broadBarrier = false,
    disposed = false,
    securityEpoch = 0,
    privateViewBlocked = false
  let cachedClient: VaultClient | null = null
  let recoveryClient: VaultClient | null = null
  const getClient = async () => {
    const epoch = securityEpoch
    cachedClient = recoveryClient ?? (await options.getClient())
    if (disposed) {
      cachedClient.lock({ keepAutoUnlock: true })
      throw error(tm("srvVault.controller.aborted"))
    }
    if (epoch !== securityEpoch)
      throw error(tm("srvVault.controller.aborted"))
    return cachedClient
  }
  const receipts: VaultDisclosureReceipt[] = []
  const purgeListeners = new Set<() => Promise<void>>()
  const now = () => options.now?.() ?? Date.now()
  const serial = <T>(operation: () => Promise<T>): Promise<T> => {
    const next = chain.then(async () => {
      if (disposed) throw error(tm("srvVault.controller.closed"))
      return operation()
    })
    chain = next.catch(() => {})
    return next
  }
  function suppressPrivateView() {
    securityEpoch++
    privateViewBlocked = true
  }
  async function assertNoBroad() {
    const epoch = securityEpoch,
      broad = await options.getBroadGrant()
    if (disposed || epoch !== securityEpoch)
      throw error(tm("srvVault.controller.aborted"))
    if (broadBarrier || broad)
      throw error(
        tm("srvVault.controller.stopMacFirst"),
      )
  }
  async function nativeConfirm(title: string, detail: string) {
    const epoch = securityEpoch,
      approved = await options.native.confirm(title, detail)
    if (disposed || epoch !== securityEpoch)
      throw error(tm("srvVault.controller.aborted"))
    return approved
  }
  async function assertPrivateRead(epoch: number, client: VaultClient) {
    const broad = await options.getBroadGrant()
    if (
      disposed ||
      epoch !== securityEpoch ||
      privateViewBlocked ||
      broadBarrier ||
      broad
    )
      throw error(
        tm("srvVault.controller.viewPaused"),
      )
    client.assertUnlocked()
  }
  async function unlocked() {
    const epoch = securityEpoch
    await assertNoBroad()
    const client = await getClient()
    await assertPrivateRead(epoch, client)
    return client
  }
  async function revoke(
    receipt: VaultDisclosureReceipt,
    reason: "expired" | "revoked" | "locked" | "shutdown" | "failed",
  ) {
    receipt.state = reason === "expired" ? "expired" : "revoked"
    receipt.cleanupPending = true
    await options.disclosure?.revoke(receipt.id, reason)
    receipt.cleanupPending = false
  }
  const revoking = new Set<string>()
  async function expire() {
    for (const receipt of receipts)
      if (
        (receipt.state === "active" && receipt.expiresAt <= now()) ||
        receipt.cleanupPending
      ) {
        if (revoking.has(receipt.id)) continue
        revoking.add(receipt.id)
        try {
          await revoke(
            receipt,
            receipt.state === "expired" || receipt.expiresAt <= now()
              ? "expired"
              : "revoked",
          )
        } catch {
          /* Keep visible cleanupPending and deny active status. Retry next tick. */
        } finally {
          revoking.delete(receipt.id)
        }
      }
  }
  async function state(): Promise<VaultOwnerState> {
    const epoch = securityEpoch
    await expire()
    const client = await getClient()
    const initialStatus = client.status()
    const volume = await options.getPrivateVolume()?.status()
    const initiallyReady =
      initialStatus.state === "unlocked" &&
      !initialStatus.needsHeadTrust &&
      !privateViewBlocked &&
      !broadBarrier
    const quota = initiallyReady ? await client.getQuota() : null
    const broad = await options.getBroadGrant()
    // No await is permitted below this final security snapshot: emergency
    // lock, busy normal lock, or a pending broad grant must redact this reply.
    const status = client.status()
    const blocked = privateViewBlocked || broadBarrier || broad
    const ready =
      epoch === securityEpoch &&
      !disposed &&
      !blocked &&
      status.state === "unlocked" &&
      !status.needsHeadTrust
    return {
      state: status.state,
      vaultId: status.vaultId ?? options.getRuntimeIdentity().vaultId,
      runtime: options.getRuntimeIdentity(),
      privateViewBlocked: blocked,
      readOnly: status.readOnly ?? false,
      needsHeadTrust: status.needsHeadTrust,
      recoveryVerified: status.recoveryVerified,
      notices: status.notices,
      head: status.head
        ? { revision: status.head.revision, hash: status.head.head_hash }
        : null,
      files: ready ? client.list() : [],
      quota: ready ? quota : null,
      privateVolume: volume
        ? {
            state: volume.state,
            safeForBroadControl: volume.safeForBroadControl,
            pendingRequests: volume.pendingRequests,
            queuedWrites: volume.queuedWrites,
            uploading: volume.uploading,
            cacheNotice: volume.cacheNotice,
            ...(volume.message ? { message: volume.message } : {}),
          }
        : null,
      disclosures: ready
        ? structuredClone(receipts)
        : receipts.map((receipt) => ({ ...receipt, files: [] })),
      broadControlBlocked: broadBarrier || broad,
      autoUnlock: (() => {
        const vaultId = status.vaultId ?? options.getRuntimeIdentity().vaultId
        try { return !!vaultId && client.hasConvenienceUnlock(vaultId) } catch { return false }
      })(),
    }
  }
  async function lock(reason: "locked" | "shutdown" = "locked") {
    suppressPrivateView()
    const volume = options.getPrivateVolume()
    if (volume) {
      const result = await volume.prepareForLock()
      if (!result.safeForBroadControl)
        throw error(
          tm("srvVault.controller.diskBusy"),
        )
    }
    for (const listener of purgeListeners) await listener()
    const client = await getClient()
    // Everyday lock: the Keychain-protected auto-unlock stays until sign-out.
    client.lock({ keepAutoUnlock: client !== recoveryClient })
    if (client === recoveryClient) {
      recoveryClient = null
      cachedClient = null
    }
    for (const receipt of receipts)
      if (receipt.state === "active" || receipt.cleanupPending) {
        try {
          await revoke(receipt, reason)
        } catch {
          /* Explicit receipt reports failed cleanup and timer retries. */
        }
      }
  }
  function node(client: VaultClient, fileId: string) {
    const item = client.list().find((item) => item.id === fileId)
    if (!item) throw error(tm("srvVault.controller.fileGone"))
    return item
  }
  function file(
    client: VaultClient,
    fileId: string,
    versionId: string,
    expectedCurrent?: string,
  ) {
    const item = node(client, fileId),
      nodes = client.list(),
      seen = new Set<string>()
    let cursor: CatalogNode | undefined = item
    while (cursor) {
      if (cursor.trashed_at !== null)
        throw error(tm("srvVault.controller.restoreFirst"))
      if (seen.has(cursor.id))
        throw error(tm("srvVault.controller.folderStructure"))
      seen.add(cursor.id)
      cursor = nodes.find((n) => n.id === cursor!.parent)
    }
    if (item.kind !== "file" || !item.versions?.some((v) => v.id === versionId))
      throw error(tm("srvVault.controller.versionGone"))
    if (expectedCurrent && item.current_version !== expectedCurrent)
      throw error(tm("srvVault.controller.fileChanged"))
    return item
  }
  async function trustedRequest(
    requestId: string,
  ): Promise<VaultDisclosureRecipient> {
    if (!options.disclosure)
      throw error(tm("srvVault.controller.transferUnavailable"))
    const request = await options.disclosure.resolveRequest(
        requestIdSchema.parse(requestId),
      ),
      runtime = options.getRuntimeIdentity()
    if (
      request.requestId !== requestId ||
      request.serverId !== runtime.serverId ||
      request.profileId !== runtime.profileId
    )
      throw error(tm("srvVault.controller.requestOtherServer"))
    if (
      !request.runId ||
      !request.taskId ||
      !request.providerId ||
      !request.recipient ||
      !request.agentLineage.length ||
      !Number.isSafeInteger(request.expiresAt) ||
      request.expiresAt <= now()
    )
      throw error(tm("srvVault.controller.requestFinished"))
    return structuredClone(request)
  }
  async function nativeSecret(
    purpose: Parameters<VaultOwnerNative["secret"]>[0],
  ) {
    const epoch = securityEpoch
    await assertNoBroad()
    const secret = await options.native.secret(purpose)
    if (epoch !== securityEpoch)
      throw error(
        tm("srvVault.controller.lockInterrupted"),
      )
    await assertNoBroad()
    return secret
  }
  const timer = setInterval(() => {
    if (!disposed) void expire().catch(() => {})
  }, 1000)
  timer.unref?.()
  const api: Omit<VaultOwnerApi, "onPurge"> = {
    getState: () => serial(state),
    command: async (raw) => {
      const input = commandSchema.parse(raw) as VaultOwnerCommand
      if (input.action === "lock" || input.action === "backup-restore")
        suppressPrivateView()
      return serial(async () => {
        const client = await getClient()
        const operationEpoch = securityEpoch
        const checkOwnerOperation = () => {
          if (disposed || operationEpoch !== securityEpoch)
            throw error(tm("srvVault.controller.aborted"))
        }
        if (
          client.status().readOnly &&
          !["lock", "refresh", "backup-restore", "export", "unmount"].includes(
            input.action,
          )
        )
          throw error(
            tm("srvVault.controller.readOnlyBackup"),
          )
        switch (input.action) {
          case "create": {
            await assertNoBroad()
            if (client.status().vaultId || options.getRuntimeIdentity().vaultId)
              throw error(tm("srvVault.controller.vaultExists"))
            const password = await nativeSecret("create")
            if (password === null) break
            if (password.length < 12)
              throw error(tm("srvVault.controller.passwordShort"))
            const knownVaults = await client.listVaults()
            if (knownVaults.length)
              throw error(
                tm("srvVault.controller.vaultExistsOpen"),
              )
            const created = await client.createVault(password)
            try {
              checkOwnerOperation()
            } catch (failure) {
              client.lock()
              throw failure
            }
            privateViewBlocked = false
            await options.onVaultSelected?.(created.vaultId)
            try {
              await assertNoBroad()
              checkOwnerOperation()
              const entered = await options.native.recovery(
                created.recoveryKey,
                false,
              )
              checkOwnerOperation()
              await assertNoBroad()
              if (entered !== null) await client.verifyRecoveryKey(entered)
            } catch (e) {
              await lock()
              throw e
            }
            break
          }
          case "unlock":
          case "recover": {
            await assertNoBroad()
            if (client.status().state === "unlocked")
              throw error(
                tm("srvVault.controller.keysInMemory"),
              )
            const secret = await nativeSecret(
              input.action === "unlock" ? "unlock" : "recover",
            )
            if (secret === null) break
            const vaultId =
              options.getRuntimeIdentity().vaultId ?? client.status().vaultId
            if (!vaultId)
              throw error(tm("srvVault.controller.notConfigured"))
            if (input.action === "unlock")
              await client.unlockPassword(vaultId, secret)
            else await client.unlockRecovery(vaultId, secret)
            try {
              checkOwnerOperation()
              await assertNoBroad()
              privateViewBlocked = false
            } catch (e) {
              await lock()
              throw e
            }
            // Signed in once: stay signed in on this Mac (Keychain) and show the disk.
            if (input.action === "unlock" && !client.status().needsHeadTrust) {
              try { if (!client.hasConvenienceUnlock(vaultId)) await client.setConvenienceUnlock(true) } catch { /* Keychain unavailable: password next launch */ }
              await Promise.resolve(options.getPrivateVolume()?.mount?.()).catch(() => {})
            }
            break
          }
          case "lock":
            await lock()
            break
          case "refresh":
            if (client.status().state === "unlocked") {
              await assertNoBroad()
              await client.refresh()
            }
            break
          case "accept-head": {
            await assertNoBroad()
            const proposed = await client.proposedHead()
            if (
              await nativeConfirm(
                tm("srvVault.controller.acceptHead.title"),
                tm("srvVault.controller.acceptHead.detail", { revision: String(proposed.revision), hash: proposed.headHash, device: proposed.deviceId, updated: new Date(proposed.createdAt).toISOString(), count: String(proposed.nodeCount) }),
              )
            ) {
              await assertNoBroad()
              await client.acceptHead({ ...proposed, source: "owner-accepted" })
              const vaultId = client.status().vaultId
              try { if (vaultId && !client.hasConvenienceUnlock(vaultId)) await client.setConvenienceUnlock(true) } catch { /* password next launch */ }
              await Promise.resolve(options.getPrivateVolume()?.mount?.()).catch(() => {})
            }
            break
          }
          case "verify-recovery": {
            await unlocked()
            const secret = await nativeSecret("verify-recovery")
            if (secret !== null) await client.verifyRecoveryKey(secret)
            break
          }
          case "change-password": {
            await unlocked()
            const secret = await nativeSecret("change-password")
            if (secret !== null) {
              if (secret.length < 12)
                throw error(tm("srvVault.controller.passwordShort"))
              await client.changePassword(secret)
            }
            break
          }
          case "rotate-recovery": {
            await unlocked()
            if (
              !(await nativeConfirm(
                tm("srvVault.controller.rotate.title"),
                tm("srvVault.controller.rotate.detail"),
              ))
            )
              break
            await assertNoBroad()
            const rotated = await client.rotateRecovery(),
              entered = await options.native.recovery(rotated.recoveryKey, true)
            await assertNoBroad()
            if (entered !== null) await client.verifyRecoveryKey(entered)
            break
          }
          case "folder":
            await (await unlocked()).createFolder(input.name, input.parent)
            break
          case "rename":
            await (await unlocked()).rename(input.id, input.name)
            break
          case "move":
            await (await unlocked()).move(input.id, input.parent, input.name)
            break
          case "trash":
            await (await unlocked()).trash(input.id)
            break
          case "restore":
            await (await unlocked()).restore(input.id)
            break
          case "purge": {
            await unlocked()
            const item = node(client, input.id)
            if (
              await nativeConfirm(
                tm("srvVault.controller.purge.title"),
                tm("srvVault.controller.purge.detail", { name: item.name }),
              )
            )
              await (await unlocked()).purge(input.id)
            break
          }
          case "version-current":
          case "version-purge": {
            await unlocked()
            const item = file(
              client,
              input.id,
              input.versionId,
              input.expectedVersion,
            )
            if (input.action === "version-current")
              await client.setCurrentVersion(input.id, input.versionId)
            else if (
              await nativeConfirm(
                tm("srvVault.controller.purgeVersion.title"),
                tm("srvVault.controller.purgeVersion.detail", { name: item.name, version: input.versionId }),
              )
            ) {
              await unlocked()
              file(client, input.id, input.versionId, input.expectedVersion)
              await client.purgeVersion(input.id, input.versionId)
            }
            break
          }
          case "import": {
            await unlocked()
            if (input.fileId && !input.expectedVersion)
              throw error(
                tm("srvVault.controller.importNeedsVersion"),
              )
            if (input.fileId)
              file(
                client,
                input.fileId,
                input.expectedVersion!,
                input.expectedVersion,
              )
            const paths = await options.native.openFiles()
            await unlocked()
            if (input.fileId && paths.length > 1)
              throw error(tm("srvVault.controller.importOne"))
            for (const path of paths) {
              await unlocked()
              if (input.fileId)
                file(
                  client,
                  input.fileId,
                  input.expectedVersion!,
                  input.expectedVersion,
                )
              await client.importFile(path, {
                name: basename(path),
                mime: mimeFromName(basename(path)),
                parent: input.parent,
                fileId: input.fileId,
                expectedVersion: input.expectedVersion,
              })
            }
            break
          }
          case "export": {
            await unlocked()
            const item = file(client, input.id, input.versionId),
              expectedCurrent = item.current_version
            if (
              !(await nativeConfirm(
                tm("srvVault.controller.export.title"),
                tm("srvVault.controller.export.detail", { name: item.name, version: input.versionId }),
              ))
            )
              break
            const destination = await options.native.saveFile(
              item.name,
              "export",
            )
            if (!destination) break
            await unlocked()
            file(client, input.id, input.versionId, expectedCurrent)
            await client.exportFile(input.id, destination, input.versionId)
            break
          }
          case "reindex":
            await (await unlocked()).rebuildSearchIndex()
            break
          case "convenience": {
            await unlocked()
            if (
              !input.enabled ||
              (await nativeConfirm(
                tm("srvVault.controller.convenience.title"),
                tm("srvVault.controller.convenience.detail"),
              ))
            ) {
              await unlocked()
              await client.setConvenienceUnlock(input.enabled)
            }
            break
          }
          case "mount": {
            await unlocked()
            const volume = options.getPrivateVolume()
            if (!volume) throw error(tm("srvVault.controller.finderUnavailable"))
            await volume.mount()
            break
          }
          case "open-finder": {
            await unlocked()
            const volume = options.getPrivateVolume()
            if (!volume) throw error(tm("srvVault.controller.finderUnavailable"))
            await volume.mount()
            await volume.open()
            break
          }
          case "sign-out": {
            const volume = await options.getPrivateVolume()?.status()
            if (volume?.queuedWrites)
              throw error(tm("srvVault.controller.waitUploads", { count: String(volume.queuedWrites) }))
            const vaultId = client.status().vaultId ?? options.getRuntimeIdentity().vaultId
            if (client.status().state === "unlocked") await lock()
            if (vaultId) await client.forgetConvenienceUnlock(vaultId)
            break
          }
          case "unmount":
            await options.getPrivateVolume()?.prepareForLock()
            break
          case "resume-mount": {
            await assertNoBroad()
            client.assertUnlocked()
            await options.getPrivateVolume()?.resumeAfterBusy()
            await assertNoBroad()
            privateViewBlocked = false
            break
          }
          case "backup-export": {
            await unlocked()
            const destination = await options.native.saveFile(
              `vault-${client.status().vaultId}`,
              "backup",
            )
            if (destination) {
              await unlocked()
              if (options.getBackup)
                await writeVaultBackup(await options.getBackup(), destination)
              else await client.backupDirectory(destination)
            }
            break
          }
          case "backup-restore": {
            await assertNoBroad()
            await lock()
            const directory = await options.native.openBackup()
            if (!directory) break
            const backup = await openVaultBackup(directory)
            if (
              !(await nativeConfirm(
                tm("srvVault.controller.openBackup.title"),
                tm("srvVault.controller.openBackup.detail", { vault: backup.manifest.vault_id, revision: String(backup.manifest.root_revision), hash: backup.manifest.head_hash, created: new Date(backup.manifest.created_at).toISOString() }),
              ))
            )
              break
            const key = await nativeSecret("backup-restore")
            if (key !== null) {
              const epoch = securityEpoch,
                connected = await options.getClient()
              let recovered: VaultClient | undefined
              try {
                recovered = await connected.openRecoveryDirectory(
                  directory,
                  key,
                  { ownerConfirmed: true },
                  (pending) => {
                    if (disposed || epoch !== securityEpoch)
                      throw error(tm("srvVault.controller.aborted"))
                    // Register the still-locked instance before asynchronous recovery,
                    // so emergency Lock can synchronously clear its candidate keys.
                    recoveryClient = pending
                    cachedClient = pending
                  },
                )
                if (disposed || epoch !== securityEpoch)
                  throw error(tm("srvVault.controller.aborted"))
                await assertNoBroad()
                recoveryClient = recovered
                cachedClient = recovered
                privateViewBlocked = false
              } catch (e) {
                recovered?.lock()
                recoveryClient?.lock()
                recoveryClient = null
                cachedClient = null
                throw e
              }
            }
            break
          }
          case "revoke-disclosure": {
            const receipt = receipts.find((item) => item.id === input.id)
            if (!receipt) throw error(tm("srvVault.controller.receiptNotFound"))
            await revoke(receipt, "revoked")
            break
          }
        }
        return state()
      })
    },
    search: (query) =>
      serial(async () => {
        const client = await unlocked()
        return client
          .search(z.string().max(256).parse(query))
          .map(({ fileId, name, path, mime, modifiedAt }) => ({
            fileId,
            name,
            path,
            mime,
            modifiedAt,
          }))
      }),
    preview: (raw) =>
      serial(async (): Promise<VaultOwnerPreview> => {
        const epoch = securityEpoch
        const input = selectionSchema.parse(raw),
          client = await unlocked(),
          item = file(client, input.id, input.versionId),
          mime = item.mime ?? "application/octet-stream",
          notice =
            tm("srvVault.controller.previewNotice")
        if (
          mime.startsWith("text/") ||
          /\.(txt|md|csv|json|log|yaml|yml)$/i.test(item.name)
        ) {
          const chunks: Buffer[] = []
          let length = 0,
            truncated = false
          try {
            for await (const chunk of client.readChunks(
              input.id,
              input.versionId,
            )) {
              const take = Math.min(chunk.length, PREVIEW_LIMIT - length)
              if (take) chunks.push(Buffer.from(chunk.subarray(0, take)))
              length += take
              if (length >= PREVIEW_LIMIT) {
                truncated =
                  item.versions!.find((v) => v.id === input.versionId)!.size >
                  length
                break
              }
            }
            await assertPrivateRead(epoch, client)
            const combined = Buffer.concat(chunks)
            try {
              return {
                kind: "text",
                text: combined.toString("utf8"),
                truncated,
                notice,
              }
            } finally {
              combined.fill(0)
            }
          } finally {
            for (const chunk of chunks) chunk.fill(0)
          }
        }
        if (RASTER_MIMES.includes(mime) || mime === "application/octet-stream") {
          let bytes: Uint8Array | undefined
          try {
            try {
              bytes = await client.preview(input.id, input.versionId)
            } catch (cause) {
              // Normal imports have only stream 0. Never mask authentication,
              // object identity or cancellation failures with a second read.
              if (!(cause instanceof VaultError) || cause.code !== "VAULT_E_INCOMPLETE")
                throw cause
              const version = item.versions!.find(v => v.id === input.versionId)!
              if (version.size > IMAGE_PREVIEW_LIMIT)
                throw error(tm("srvVault.controller.tooLarge"))
              const chunks: Buffer[] = []
              let length = 0
              try {
                for await (const chunk of client.readChunks(input.id, input.versionId)) {
                  if (chunk.length > IMAGE_PREVIEW_LIMIT - length)
                    throw error(tm("srvVault.controller.tooLarge"))
                  chunks.push(Buffer.from(chunk))
                  length += chunk.length
                }
                // Complete the iterator: its final length/hash check must pass.
                bytes = Buffer.concat(chunks)
              } finally {
                for (const chunk of chunks) chunk.fill(0)
              }
            }
            await assertPrivateRead(epoch, client)
            if (bytes.length > IMAGE_PREVIEW_LIMIT)
              throw error(tm("srvVault.controller.tooLarge"))
            const detected = rasterMime(bytes)
            if (!detected) throw error(tm("srvVault.controller.imageUnsupported"))
            return {
              kind: "image",
              dataUrl: `data:${detected};base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64")}`,
              notice,
            }
          } catch {
            await assertPrivateRead(epoch, client)
            return {
              kind: "unsupported",
              notice:
                tm("srvVault.controller.thumbUnavailable"),
            }
          } finally {
            bytes?.fill(0)
          }
        }
        return {
          kind: "unsupported",
          notice:
            tm("srvVault.controller.previewUnsupported"),
        }
      }),
    disclosureRequest: (requestId) =>
      serial(async () => {
        const epoch = securityEpoch,
          client = await unlocked(),
          request = await trustedRequest(requestId)
        if (client.status().readOnly)
          throw error(
            tm("srvVault.controller.backupReadOnlyDisclose"),
          )
        await assertPrivateRead(epoch, client)
        return request
      }),
    disclose: (raw) =>
      serial(async () => {
        const input = discloseSchema.parse(raw),
          client = await unlocked(),
          request = await trustedRequest(input.requestId)
        if (client.status().readOnly)
          throw error(
            tm("srvVault.controller.backupReadOnlyDisclose"),
          )
        if (
          new Set(input.files.map((f) => f.fileId)).size !== input.files.length
        )
          throw error(tm("srvVault.controller.selectOnce"))
        const selected = input.files.map((selection) => {
          const item = file(client, selection.fileId, selection.versionId)
          return {
            fileId: item.id,
            versionId: selection.versionId,
            name: item.name,
            size: item.versions!.find((v) => v.id === selection.versionId)!
              .size,
            expectedCurrent: item.current_version!,
          }
        })
        if (
          selected.reduce((total, f) => total + f.size, 0) >
          MAX_DISCLOSURE_BYTES
        )
          throw error(tm("srvVault.controller.totalTooLarge"))
        const expiresAt = Math.min(now() + input.durationMs, request.expiresAt)
        if (
          !(await nativeConfirm(
            tm("srvVault.controller.disclose.title"),
            tm("srvVault.controller.disclose.detail", { files: selected.map((f) => tm("srvVault.controller.disclose.file", { name: f.name, id: f.fileId, version: f.versionId, size: String(f.size) })).join("\n\n"), server: request.serverId, task: request.taskId, run: request.runId, provider: request.providerId, recipient: request.recipient, lineage: request.agentLineage.join(" → "), until: new Date(expiresAt).toISOString() }),
          ))
        )
          return state()
        await unlocked()
        const checked = await trustedRequest(input.requestId)
        if (!sameRecipient(request, checked) || expiresAt <= now())
          throw error(
            tm("srvVault.controller.recipientChanged"),
          )
        for (const selectedFile of selected)
          file(
            client,
            selectedFile.fileId,
            selectedFile.versionId,
            selectedFile.expectedCurrent,
          )
        const result = await options.disclosure!.stage({
          grant: { ...request, expiresAt },
          files: selected.map((f) => ({
            fileId: f.fileId,
            versionId: f.versionId,
            name: f.name,
            size: f.size,
            readChunks: async function* () {
              const epoch = securityEpoch
              await unlocked()
              file(client, f.fileId, f.versionId, f.expectedCurrent)
              for await (const chunk of client.readChunks(
                f.fileId,
                f.versionId,
              )) {
                await assertPrivateRead(epoch, client)
                if (now() >= expiresAt)
                  throw error(tm("srvVault.controller.accessExpired"))
                yield chunk
              }
            },
          })),
        })
        const receipt: VaultDisclosureReceipt = {
          id: result.receiptId,
          requestId: request.requestId,
          taskId: request.taskId,
          runId: request.runId,
          providerId: request.providerId,
          recipient: request.recipient,
          files: selected.map(({ expectedCurrent: _ignored, ...f }) => f),
          createdAt: now(),
          expiresAt,
          state: "active",
        }
        receipts.push(receipt)
        try {
          await unlocked()
          if (
            !sameRecipient(request, await trustedRequest(input.requestId)) ||
            now() >= expiresAt
          )
            throw error(
              tm("srvVault.controller.changedDuringTransfer"),
            )
        } catch (e) {
          await revoke(receipt, "failed")
          throw e
        }
        return state()
      }),
  }
  /** Root also calls client.lock() synchronously if no client has yet been
   * obtained here. Emergency shutdown never waits for Finder writes or UI. */
  const emergencyLock = (
    reason: "device-locked" | "suspend" | "disconnected",
  ) => {
    suppressPrivateView()
    cachedClient?.lock({ keepAutoUnlock: cachedClient !== recoveryClient })
    if (recoveryClient) {
      recoveryClient.lock()
      recoveryClient = null
      cachedClient = null
    }
    return (async (): Promise<{ safe: boolean; reason?: string }> => {
      let safe = true
      try {
        for (const listener of purgeListeners) await listener()
      } catch {
        safe = false
      }
      try {
        const result = await options.getPrivateVolume()?.prepareForLock()
        if (result && !result.safeForBroadControl) safe = false
      } catch {
        safe = false
      }
      for (const receipt of receipts)
        if (receipt.state === "active" || receipt.cleanupPending) {
          try {
            await revoke(receipt, "locked")
          } catch {
            safe = false
          }
        }
      return safe
        ? { safe: true }
        : {
            safe: false,
            reason: tm("srvVault.controller.lockReason", { reason }),
          }
    })()
  }
  return {
    ...api,
    onPurge: (listener: () => Promise<void>) => {
      purgeListeners.add(listener)
      return () => {
        purgeListeners.delete(listener)
      }
    },
    emergencyLock,
    prepareForBroadControl: () => {
      broadBarrier = true
      suppressPrivateView()
      return serial(async (): Promise<{ safe: boolean; reason?: string }> => {
        const queued = (await options.getPrivateVolume()?.status())?.queuedWrites ?? 0
        if (queued)
          return { safe: false, reason: tm("srvVault.controller.uploadingReason", { count: String(queued) }) }
        try {
          await lock()
          return { safe: true }
        } catch {
          return {
            safe: false,
            reason:
              tm("srvVault.controller.filesBusy"),
          }
        }
      })
    },
    releaseBroadControlBarrier: () => {
      broadBarrier = false
    },
    /** Signed-in cloud on launch, reconnect or after Mac control: unlock from
     * the Keychain and mount silently. No dialogs, no Finder window. */
    autoOpen: () =>
      serial(async (): Promise<"opened" | "mounted" | "skipped"> => {
        if (disposed || broadBarrier || (await options.getBroadGrant())) return "skipped"
        const client = await getClient()
        if (client === recoveryClient || client.status().readOnly) return "skipped"
        const vaultId = options.getRuntimeIdentity().vaultId ?? client.status().vaultId
        if (!vaultId) return "skipped"
        let opened = false
        if (client.status().state !== "unlocked") {
          if (!client.hasConvenienceUnlock(vaultId)) return "skipped"
          await client.unlockConvenience(vaultId)
          opened = true
        }
        if (client.status().needsHeadTrust) return "skipped"
        if (disposed || broadBarrier || (await options.getBroadGrant())) {
          if (opened) await lock()
          return "skipped"
        }
        privateViewBlocked = false
        const volume = options.getPrivateVolume()
        if (volume && (await volume.status()).state !== "mounted") await volume.mount()
        return opened ? "opened" : "mounted"
      }),
    dispose: async () => {
      if (disposed) return
      disposed = true
      clearInterval(timer)
      await emergencyLock("disconnected")
      purgeListeners.clear()
    },
  }
}
export type VaultOwnerController = ReturnType<typeof createVaultOwnerController>
