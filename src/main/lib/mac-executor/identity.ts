import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
} from "node:crypto"
import { lstat, unlink } from "node:fs/promises"
import { lstatSync, realpathSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { decodeBase64Url } from "../../../shared/executor-protocol/crypto"
import { getRuntime } from "../../runtime"
import { asSafeStorageLike, type SecretStore } from "../../runtime/secret-store"
import {
  SafeStorageDecryptError,
  SafeStorageJsonStore,
  SafeStorageUnavailableError,
} from "../safe-storage"

export type ExecutorStoreErrorCode =
  | "STORAGE_UNAVAILABLE"
  | "DECRYPT_FAILED"
  | "INVALID_STATE"
  | "IDENTITY_MISSING"
  | "IO_FAILED"
  | "INVALID_PAIRING"
  | "INVALID_CONFIRMATION"
  | "NOT_PAIRED"
  | "HANDSHAKE_FAILED"

const ERROR_MESSAGES: Record<ExecutorStoreErrorCode, string> = {
  STORAGE_UNAVAILABLE: "Protected executor storage is unavailable.",
  DECRYPT_FAILED: "Stored executor data could not be unlocked.",
  INVALID_STATE: "Stored executor identity is invalid or still paired.",
  IDENTITY_MISSING: "Executor identity is missing while pairing data exists.",
  IO_FAILED: "Executor storage operation failed.",
  INVALID_PAIRING: "Executor pairing data is invalid.",
  INVALID_CONFIRMATION: "Executor pairing confirmation is invalid.",
  NOT_PAIRED: "Executor is not paired with an active server.",
  HANDSHAKE_FAILED: "Executor peer authentication failed.",
}

/** Fixed messages and no dependency cause prevent secret-bearing errors escaping. */
export class ExecutorStoreError extends Error {
  readonly code: ExecutorStoreErrorCode

  constructor(code: ExecutorStoreErrorCode) {
    super(ERROR_MESSAGES[code])
    this.name = "ExecutorStoreError"
    this.code = code
  }
}

function assertProtected(secrets: SecretStore): void {
  try {
    if (secrets.isAvailable() && secrets.isProtected()) return
  } catch {
    // Protection probes fail closed and never expose backend errors.
  }
  throw new ExecutorStoreError("STORAGE_UNAVAILABLE")
}

function storageError(error: unknown): ExecutorStoreError {
  if (error instanceof ExecutorStoreError) return error
  if (error instanceof SafeStorageUnavailableError) return new ExecutorStoreError("STORAGE_UNAVAILABLE")
  if (error instanceof SafeStorageDecryptError) return new ExecutorStoreError("DECRYPT_FAILED")
  return new ExecutorStoreError("IO_FAILED")
}

export async function loadExecutorSecret<T>(filePath: string, secrets: SecretStore): Promise<T | null> {
  assertProtected(secrets)
  try {
    return await new SafeStorageJsonStore<T>({ filePath, safeStorage: asSafeStorageLike(secrets) }).load()
  } catch (error) {
    throw storageError(error)
  }
}

export async function saveExecutorSecret(filePath: string, secrets: SecretStore, value: unknown): Promise<void> {
  assertProtected(secrets)
  try {
    await new SafeStorageJsonStore({ filePath, safeStorage: asSafeStorageLike(secrets) }).save(value)
  } catch (error) {
    throw storageError(error)
  }
}

const storeLocks = new Map<string, Promise<void>>()

/** Resolve parent aliases even before the store's directory has been created. */
export function canonicalExecutorStorePath(filePath: string): string {
  const normalized = resolve(filePath)
  try {
    if (lstatSync(normalized).isSymbolicLink()) throw new ExecutorStoreError("INVALID_STATE")
  } catch (error) {
    if (error instanceof ExecutorStoreError) throw error
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new ExecutorStoreError("IO_FAILED")
  }
  const missing = [basename(normalized)]
  let directory = dirname(normalized)
  for (;;) {
    try {
      return join(realpathSync(directory), ...missing)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new ExecutorStoreError("IO_FAILED")
      const parent = dirname(directory)
      if (parent === directory) throw new ExecutorStoreError("IO_FAILED")
      missing.unshift(basename(directory))
      directory = parent
    }
  }
}

/** Conservative comparison key: case-only paths may share a lock on any filesystem. */
export function executorStorePathKey(filePath: string): string {
  return canonicalExecutorStorePath(filePath).normalize("NFC").toLowerCase()
}

/** Serialize identity and pairing mutations across instances in this process. */
export async function withExecutorStoreLock<T>(filePath: string, operation: () => Promise<T>): Promise<T> {
  const key = executorStorePathKey(filePath)
  const previous = storeLocks.get(key) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>((done) => { release = done })
  const pending = previous.then(() => gate)
  storeLocks.set(key, pending)
  await previous
  try {
    return await operation()
  } finally {
    release()
    if (storeLocks.get(key) === pending) storeLocks.delete(key)
  }
}

export type ExecutorIdentity = Readonly<{
  version: 1
  deviceId: string
  signingPublicKey: string
  agreementPublicKey: string
  signingPrivateKey: KeyObject
  agreementPrivateKey: KeyObject
}>

interface PersistedIdentity {
  version: 1
  deviceId: string
  signingPublicKey: string
  agreementPublicKey: string
  signingPrivateKey: string
  agreementPrivateKey: string
}

export function deriveExecutorId(signingPublicKey: string, prefix: "macexec-" | "srv-" = "macexec-"): string {
  try {
    const raw = decodeBase64Url(signingPublicKey, 32)
    return prefix + createHash("sha256").update("gora-mac-executor/", "utf8").update(raw).digest("base64url").slice(0, 16)
  } catch {
    throw new ExecutorStoreError("INVALID_STATE")
  }
}

function publicKey(key: KeyObject): string {
  return createPublicKey(key).export({ format: "jwk" }).x!
}

function restoreIdentity(value: unknown): ExecutorIdentity {
  try {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error()
    const record = value as Record<string, unknown>
    const keys = ["version", "deviceId", "signingPublicKey", "agreementPublicKey", "signingPrivateKey", "agreementPrivateKey"]
    if (Object.keys(record).length !== keys.length || keys.some((key) => !Object.hasOwn(record, key))) throw new Error()
    if (record.version !== 1 || keys.slice(1).some((key) => typeof record[key] !== "string")) throw new Error()
    const stored = record as unknown as PersistedIdentity
    decodeBase64Url(stored.signingPublicKey, 32)
    decodeBase64Url(stored.agreementPublicKey, 32)
    const signingPrivateKey = createPrivateKey({ key: decodeBase64Url(stored.signingPrivateKey), format: "der", type: "pkcs8" })
    const agreementPrivateKey = createPrivateKey({ key: decodeBase64Url(stored.agreementPrivateKey), format: "der", type: "pkcs8" })
    if (signingPrivateKey.asymmetricKeyType !== "ed25519" || agreementPrivateKey.asymmetricKeyType !== "x25519") throw new Error()
    if (signingPrivateKey.export({ format: "der", type: "pkcs8" }).toString("base64url") !== stored.signingPrivateKey || agreementPrivateKey.export({ format: "der", type: "pkcs8" }).toString("base64url") !== stored.agreementPrivateKey) throw new Error()
    if (publicKey(signingPrivateKey) !== stored.signingPublicKey || publicKey(agreementPrivateKey) !== stored.agreementPublicKey) throw new Error()
    if (deriveExecutorId(stored.signingPublicKey) !== stored.deviceId) throw new Error()
    return Object.freeze({ version: 1, deviceId: stored.deviceId, signingPublicKey: stored.signingPublicKey, agreementPublicKey: stored.agreementPublicKey, signingPrivateKey, agreementPrivateKey })
  } catch {
    throw new ExecutorStoreError("INVALID_STATE")
  }
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await lstat(filePath)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false
    throw new ExecutorStoreError("IO_FAILED")
  }
}

export class ExecutorIdentityStore {
  readonly filePath: string
  readonly pairingFilePath: string
  readonly #secrets: SecretStore

  constructor(options: { filePath?: string; pairingFilePath?: string; secrets?: SecretStore } = {}) {
    this.filePath = resolve(options.filePath ?? join(getRuntime().host.paths.data, "mac-executor", "identity.bin"))
    this.pairingFilePath = resolve(options.pairingFilePath ?? join(dirname(this.filePath), "pairing.bin"))
    if (executorStorePathKey(this.filePath) === executorStorePathKey(this.pairingFilePath)) throw new ExecutorStoreError("INVALID_STATE")
    this.#secrets = options.secrets ?? getRuntime().secrets
  }

  /** Validate/decrypt only: callers holding the shared lock must use this method. */
  async loadIdentity(): Promise<ExecutorIdentity | null> {
    const value = await loadExecutorSecret<unknown>(this.filePath, this.#secrets)
    if (value !== null) return restoreIdentity(value)
    // An encrypted JSON null is corrupt identity data, not permission to replace it.
    if (await exists(this.filePath)) throw new ExecutorStoreError("INVALID_STATE")
    return null
  }

  async loadOrCreateIdentity(): Promise<ExecutorIdentity> {
    return withExecutorStoreLock(this.filePath, async () => {
      const existing = await this.loadIdentity()
      if (existing) return existing
      if (await exists(this.pairingFilePath)) throw new ExecutorStoreError("IDENTITY_MISSING")
      const signing = generateKeyPairSync("ed25519")
      const agreement = generateKeyPairSync("x25519")
      const signingPublicKey = publicKey(signing.privateKey)
      const persisted: PersistedIdentity = {
        version: 1,
        deviceId: deriveExecutorId(signingPublicKey),
        signingPublicKey,
        agreementPublicKey: publicKey(agreement.privateKey),
        signingPrivateKey: signing.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url"),
        agreementPrivateKey: agreement.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url"),
      }
      await saveExecutorSecret(this.filePath, this.#secrets, persisted)
      return restoreIdentity(persisted)
    })
  }

  /** Pairing removal must finish before identity deletion. */
  async wipe(): Promise<void> {
    return withExecutorStoreLock(this.filePath, async () => {
      if (await exists(this.pairingFilePath)) throw new ExecutorStoreError("INVALID_STATE")
      try {
        await unlink(this.filePath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new ExecutorStoreError("IO_FAILED")
      }
    })
  }
}
