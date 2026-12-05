/** Trusted desktop composition. Remote vault APIs carry ciphertext only; the
 * owner controller and decrypting Finder backend never leave this process. */
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { BrowserWindow } from "electron"
import type { ServerConnection } from "../server-connection/connection"
import { getRuntime } from "../runtime"
import { asSafeStorageLike } from "../runtime/secret-store"
import type { VaultClient } from "../lib/vault/client"
import type { VaultTransport } from "../../shared/vault/types"
import { VaultError, type VaultErrorCode } from "../../shared/vault/errors"
import { createPrivateFinderService, type PrivateFinderService } from "../lib/finder/private-volume"
import { createVaultFinderBackend } from "../lib/finder/vault-backend"
import { createWritebackBackend, type WritebackBackend } from "../lib/finder/private-writeback"
import { createVaultOwnerController } from "../lib/vault-owner/controller"
import { createElectronVaultOwnerNative } from "../lib/vault-owner/native"
import { registerVaultOwnerIpc } from "../lib/vault-owner/ipc"
import { getMacExecutor } from "../lib/mac-executor/lifecycle"
import type { VaultGate } from "../lib/mac-executor/vault-gate"
import { isBroadScope } from "../../shared/executor-protocol"
import { createClientDisclosureTransfer } from "../lib/runtime-capability-tools/client-disclosure"
import { setPrivateFinder } from "../lib/trpc/routers/runtime-services"
import { tm } from "../lib/i18n"
import { userFacingError } from "../lib/user-facing-error"

interface PublicVaultSelection { version: 1; deviceId: string; vaultId: string | null }

/** «Личное облако» stays dormant since 0.0.113 (one Finder disk «Gora»): no
 * auto-unlock or mount on launch; the owner's vault data is untouched. Its
 * old mount is ejected by bootstrap/gora-drive. */
const AUTO_OPEN_PRIVATE_VOLUME = false as boolean


export function createRemoteVaultTransport(connection: ServerConnection): VaultTransport {
  const target = connection.getActiveTarget()
  if (target.kind !== "server") throw new Error("Encrypted cloud requires a connected server")
  const identity = `${target.serverId}:${target.profileId}`
  const client = () => {
    const status = connection.getStatus()
    if (status.kind !== "server" || status.status !== "connected" || `${status.serverId}:${status.profileId}` !== identity) {
      throw new Error("The vault server is unavailable or its profile changed")
    }
    const active = connection.getClient()
    if (!active) throw new Error("The vault server is unavailable")
    return active
  }
  const query = <T>(name: string, input?: unknown) => client().query(`vaultStore.${name}`, input) as Promise<T>
  const mutation = <T>(name: string, input: unknown) => client().mutation(`vaultStore.${name}`, input) as Promise<T>
  // Ciphertext segments go raw over HTTP (/vault-objects); tRPC would send each
  // byte as JSON digits. Older servers without the route keep the tRPC path.
  let binary = true
  const raw = async (path: string, init: { method: string; body?: Uint8Array }): Promise<Response | null> => {
    if (!binary) return null
    client() // same identity checks as tRPC: connected, same server and profile
    const response = await connection.fetchServerResource(`/vault-objects/${path}`, {
      method: init.method,
      ...(init.body ? { body: init.body as unknown as BodyInit, headers: { "content-type": "application/octet-stream" } } : {}),
      signal: AbortSignal.timeout(120_000),
    })
    if (response.status === 404) { binary = false; return null }
    if (response.status === 409) {
      const body = await response.json().catch(() => ({})) as { code?: string }
      throw new VaultError((/^VAULT_E_[A-Z_]+$/.test(body.code ?? "") ? body.code : "VAULT_E_UNAVAILABLE") as VaultErrorCode)
    }
    if (!response.ok) throw new Error(`The vault server answered ${response.status}`)
    return response
  }
  return {
    listVaults: () => query("list"),
    createVault: input => mutation("createVault", input),
    descriptor: vaultId => query("descriptor", { vaultId }),
    envelope: (vaultId, envelopeId) => query("envelope", { vaultId, envelopeId }),
    putEnvelope: (vaultId, bytes, supersedes) => mutation("putEnvelope", { vaultId, bytes, supersedes }),
    revokeEnvelope: (vaultId, envelopeId) => mutation("revokeEnvelope", { vaultId, envelopeId }),
    markRecoveryVerified: vaultId => mutation("markRecoveryVerified", { vaultId }),
    beginUpload: (vaultId, input) => mutation("beginUpload", { vaultId, ...input }),
    putObject: async (vaultId, sessionId, id, bytes, kind) => {
      if (await raw(`${vaultId}/${sessionId}/${id}?kind=${kind}`, { method: "PUT", body: bytes })) return
      return mutation("putObject", { vaultId, sessionId, id, bytes, kind })
    },
    uploadStatus: (vaultId, sessionId) => query("uploadStatus", { vaultId, sessionId }),
    uploadObject: (vaultId, sessionId, id) => query("uploadObject", { vaultId, sessionId, id }),
    abortUpload: (vaultId, sessionId) => mutation("abortUpload", { vaultId, sessionId }),
    publishVersion: (vaultId, input) => mutation("publishVersion", { vaultId, ...input }),
    putManifest: (vaultId, id, bytes, kind) => mutation("putManifest", { vaultId, id, bytes, kind }),
    object: async (vaultId, id) => {
      const response = await raw(`${vaultId}/${id}`, { method: "GET" })
      return response ? new Uint8Array(await response.arrayBuffer()) : query("object", { vaultId, id })
    },
    version: (vaultId, versionId) => query("version", { vaultId, versionId }),
    root: vaultId => query("root", { vaultId }),
    roots: (vaultId, from, to) => query("roots", { vaultId, from, to }),
    commitRoot: (vaultId, input) => mutation("commitRoot", { vaultId, ...input }),
    quota: vaultId => query("quota", { vaultId }),
    backup: vaultId => query("backup", { vaultId }),
    backupManifest: vaultId => query("backupManifest", { vaultId }),
  }
}

export async function initializeDesktopCloud(options: {
  connection: ServerConnection
  getWindow(): BrowserWindow | null
}) {
  const target = options.connection.getActiveTarget()
  if (target.kind !== "server") return null
  const runtime = getRuntime(), identityKey = createHash("sha256").update(`${target.serverId}:${target.profileId}`).digest("hex")
  const directory = join(runtime.host.paths.data, "vault-client", identityKey)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const selectionPath = join(directory, "selection.json")
  let selection: PublicVaultSelection
  if (existsSync(selectionPath)) {
    const value = JSON.parse(readFileSync(selectionPath, "utf8")) as PublicVaultSelection
    if (value.version !== 1 || !/^[0-9a-f]{32}$/.test(value.deviceId) || (value.vaultId !== null && !/^[0-9a-f]{32}$/.test(value.vaultId))) throw new Error("Vault selection is invalid; preserve it for recovery")
    selection = value
  } else selection = { version: 1, deviceId: randomBytes(16).toString("hex"), vaultId: null }
  const persist = () => {
    const temporary = `${selectionPath}.${randomUUID()}.tmp`
    writeFileSync(temporary, JSON.stringify(selection), { mode: 0o600, flag: "wx" })
    renameSync(temporary, selectionPath)
  }
  persist()
  const transport = createRemoteVaultTransport(options.connection)
  let client: VaultClient | undefined, pendingClient: Promise<VaultClient> | undefined
  let privateVolume: PrivateFinderService | null = null, quiescent = false, closed = false
  let writeback: WritebackBackend | null = null
  let protectedOwnerPrompts = 0
  let pendingDiscovery: Promise<void> | undefined
  const discover = (created: VaultClient): Promise<void> => {
    if (closed || options.connection.getStatus().status !== "connected") return Promise.resolve()
    if (pendingDiscovery) return pendingDiscovery
    pendingDiscovery = (async () => {
      const descriptors = await created.listVaults()
      if (closed || client !== created) return
      if (selection.vaultId) return // retain the selected identity even if remote discovery fails or omits it
      if (descriptors.length === 1) { selection.vaultId = descriptors[0]!.vault_id; persist() }
      // Zero/multiple results never imply permission to replace a live vault.
      // Creation rechecks the authenticated server inventory before writing.
    })().catch(() => {
      // Offline backup recovery still needs a locked client. A remote failure
      // must never hide the local owner recovery surface or create a new vault.
    }).finally(() => { pendingDiscovery = undefined })
    return pendingDiscovery
  }
  const getClient = async (): Promise<VaultClient> => {
    if (closed) throw new Error("Vault service is closed")
    if (client) return client
    if (!pendingClient) pendingClient = (async () => {
      const [{ VaultClient }, { runVaultSelfTest }] = await Promise.all([
        import("../lib/vault/client"), import("../lib/vault/self-test"),
      ])
      const selfTest = await runVaultSelfTest()
      if (closed) throw new Error("Vault service is closed")
      if (!selfTest.available) throw new Error("Vault encryption self-test failed")
      const created = await VaultClient.create({
        transport, profileDir: directory, safeStorage: asSafeStorageLike(runtime.secrets),
        deviceId: selection.deviceId, kdfProfile: selfTest.kdfProfile,
        onLockStateChange: state => { quiescent = false; if (state === "unlocked") setTimeout(() => writeback?.flush(), 0) },
      })
      if (closed) { created.lock({ keepAutoUnlock: true }); throw new Error("Vault service is closed") }
      // Finder copies queue locally (encrypted) and upload in the background.
      writeback = await createWritebackBackend({ target: createVaultFinderBackend(created), directory: join(directory, "finder-queue"), secrets: asSafeStorageLike(runtime.secrets) })
      privateVolume = createPrivateFinderService({ backend: writeback, mountPoint: join(runtime.host.paths.home, "Gora Private") })
      setPrivateFinder(privateVolume)
      client = created
      void discover(created)
      return created
    })().catch(error => { pendingClient = undefined; throw error })
    return pendingClient
  }
  const broadControl = () => {
    const executor = getMacExecutor()
    return executor?.hasBroadGrant() === true || executor?.getState().requests.some(request => request.request.scopes.some(isBroadScope)) === true
  }
  const owner = createVaultOwnerController({
    getClient, getPrivateVolume: () => privateVolume,
    getRuntimeIdentity: () => ({ serverId: target.serverId, profileId: target.profileId, vaultId: selection.vaultId }),
    getBroadGrant: broadControl,
    onVaultSelected: vaultId => { selection.vaultId = vaultId; persist() },
    native: await createElectronVaultOwnerNative(),
    disclosure: createClientDisclosureTransfer({
      serverId: target.serverId, profileId: target.profileId, vaultId: () => selection.vaultId,
      client: () => {
        const status = options.connection.getStatus(), active = options.connection.getClient()
        if (!active || status.status !== "connected" || status.serverId !== target.serverId || status.profileId !== target.profileId) throw new Error("The disclosure server is unavailable or changed")
        return active
      },
    }),
  })
  // Since 0.0.113 the login item follows the «Gora» disk (bootstrap/gora-drive).
  const disposeIpc = await registerVaultOwnerIpc(owner, options.getWindow)
  const vaultGate: VaultGate & { lockFromOwner(): Promise<void> } = {
    state: () => {
      if (!client || !quiescent || protectedOwnerPrompts) return { state: "unknown" }
      return { state: client.status().state, privateVolume: { mounted: false, pendingWrites: 0, openHandles: 0 } }
    },
    lockFromOwner: async () => {
      if (protectedOwnerPrompts) throw userFacingError(tm("srvConnection.cloud.finishPrompt"))
      quiescent = false
      const result = await owner.prepareForBroadControl()
      quiescent = result.safe
      if (!result.safe) throw result.reason ? userFacingError(result.reason) : new Error("Private vault is not quiescent")
    },
  }
  const executor = getMacExecutor()
  executor?.setVaultGate(vaultGate)
  /** Signed-in cloud comes back by itself: on launch, on reconnect and after
   * Mac control ends. Retries with backoff while the server is unreachable. */
  let autoTimer: NodeJS.Timeout | null = null, autoDelay = 2_000
  const autoOpen = (delayMs = 0) => {
    if (closed || autoTimer) return
    autoTimer = setTimeout(async () => {
      autoTimer = null
      if (closed || options.connection.getStatus().status !== "connected") return
      try {
        await getClient()
        const result = await owner.autoOpen()
        autoDelay = 2_000
        if (result !== "skipped") console.log(`[vault] auto-open: ${result}`)
        writeback?.flush()
      } catch (error) {
        console.warn("[vault] auto-open failed, retrying:", error instanceof Error ? error.message : error)
        const next = autoDelay
        autoDelay = Math.min(autoDelay * 2, 120_000)
        autoOpen(next)
      }
    }, delayMs)
    autoTimer.unref?.()
  }
  let wasBroad = broadControl()
  const unsubscribeExecutor = executor?.onState(() => {
    const broad = broadControl()
    if (!broad) owner.releaseBroadControlBarrier()
    if (wasBroad && !broad && AUTO_OPEN_PRIVATE_VOLUME) autoOpen(1_000)
    wasBroad = broad
  })
  // A network drop does not lock or eject anything: the WebDAV endpoint is
  // local, listing comes from the unlocked catalog and writes queue up.
  const unsubscribeConnection = options.connection.onChange(status => {
    if (status.status === "connected") {
      if (client) void discover(client)
      if (AUTO_OPEN_PRIVATE_VOLUME) autoOpen(500)
    }
  })
  if (AUTO_OPEN_PRIVATE_VOLUME) autoOpen(0)
  return {
    owner, vaultGate, getClient,
    /** Main-only native-secret surface: existing broad access is refused and
     * no new broad grant can pass the vault gate until the prompt completes. */
    async withProtectedOwnerPrompt<T>(operation: () => Promise<T>): Promise<T> {
      if (closed || broadControl()) throw new Error(tm("srvConnection.cloud.finishAgentAccess"))
      ++protectedOwnerPrompts
      try {
        const value = await operation()
        if (closed || broadControl()) throw new Error(tm("srvConnection.cloud.accessChanged"))
        return value
      } finally { --protectedOwnerPrompts }
    },
    async dispose() {
      closed = true
      unsubscribeConnection(); unsubscribeExecutor?.()
      if (autoTimer) clearTimeout(autoTimer)
      try { await owner.dispose() } finally { client?.lock({ keepAutoUnlock: true }); writeback?.close(); disposeIpc(); setPrivateFinder(null) }
    },
  }
}
