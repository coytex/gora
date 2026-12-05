/**
 * Persisted runtime target of the desktop (server-runtime slice S9, plan §6.2).
 *
 * Two files under `RuntimePaths.data`:
 *   runtime-target.json    the non-secret target description (plain JSON)
 *   server-connection.token  the device token in an owner-only (0600) file
 *
 * The old server-connection.bin is decrypted only when the new file is absent,
 * then migrated once. Normal server startup never calls macOS Keychain.
 *
 * The token is read only by the main process' server connection and handed
 * to the tRPC links through a closure. It is never part of `RuntimeTarget`,
 * never returned by a procedure, never logged and never placed in a URL.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { dirname, join } from "node:path"
import { getRuntime } from "../runtime"
import type { SecretStore } from "../runtime/secret-store"

export const RUNTIME_TARGET_FILE = "runtime-target.json"
export const SERVER_CONNECTION_SECRET_FILE = "server-connection.token"
export const LEGACY_SERVER_CONNECTION_SECRET_FILE = "server-connection.bin"

/**
 * Set when a verified profile transfer (a one-off, 2026-10-16) fenced the local profile: this
 * server profile was created from the local profile's database with every
 * chat / sub-chat / document id preserved, so the renderer carries the owner's
 * UI state (drafts, tabs, selection, overrides) over once. Non-secret.
 */
export interface TransferredFrom {
  profileKey: "local"
  transferId: string
}

export interface ServerRuntimeTarget {
  kind: "server"
  serverId: string
  profileId: string
  deviceId: string
  /**
   * Without `sshHost`: the loopback URL the desktop talks to directly (tests,
   * or a port the owner forwards by hand). With `sshHost`: the server's own
   * loopback listen URL on the remote machine; the desktop reaches it through
   * the managed tunnel (`./tunnel.ts`) at a dynamically chosen local port.
   */
  baseUrl: string
  protocolVersion: number
  sshHost?: string
  sshUser?: string
  sshIdentityFile?: string
  sshPort?: number
  /** Gora's own known_hosts holding the fingerprint confirmed during installation (non-secret). */
  sshKnownHostsFile?: string
  transferredFrom?: TransferredFrom
}

export type RuntimeTarget = { kind: "local" } | ServerRuntimeTarget

export const LOCAL_TARGET: RuntimeTarget = { kind: "local" }

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0
}

/** Structural validation of a stored target; anything unexpected is "local". */
export function parseRuntimeTarget(value: unknown): RuntimeTarget | null {
  if (!value || typeof value !== "object") return null
  const record = value as Record<string, unknown>
  if (record.kind === "local") return LOCAL_TARGET
  if (record.kind !== "server") return null
  if (
    !isNonEmptyString(record.serverId) ||
    !isNonEmptyString(record.profileId) ||
    !isNonEmptyString(record.deviceId) ||
    !isNonEmptyString(record.baseUrl) ||
    typeof record.protocolVersion !== "number" ||
    !Number.isInteger(record.protocolVersion)
  ) {
    return null
  }
  const target: ServerRuntimeTarget = {
    kind: "server",
    serverId: record.serverId,
    profileId: record.profileId,
    deviceId: record.deviceId,
    baseUrl: record.baseUrl,
    protocolVersion: record.protocolVersion,
  }
  if (isNonEmptyString(record.sshHost)) target.sshHost = record.sshHost
  if (isNonEmptyString(record.sshUser)) target.sshUser = record.sshUser
  if (isNonEmptyString(record.sshIdentityFile)) target.sshIdentityFile = record.sshIdentityFile
  if (typeof record.sshPort === "number" && Number.isInteger(record.sshPort)) target.sshPort = record.sshPort
  if (isNonEmptyString(record.sshKnownHostsFile)) target.sshKnownHostsFile = record.sshKnownHostsFile
  const transferred = record.transferredFrom as Record<string, unknown> | null | undefined
  if (transferred && typeof transferred === "object" && transferred.profileKey === "local" && isNonEmptyString(transferred.transferId)) {
    target.transferredFrom = { profileKey: "local", transferId: transferred.transferId }
  }
  return target
}

export interface RuntimeTargetStoreOptions {
  /** `RuntimePaths.data`. */
  dataDir: string
  secrets: SecretStore
  log?: (message: string) => void
}

export class RuntimeTargetStore {
  readonly targetFile: string
  readonly secretFile: string
  private readonly legacySecretFile: string
  private readonly secrets: SecretStore
  private readonly log: (message: string) => void

  constructor(options: RuntimeTargetStoreOptions) {
    this.targetFile = join(options.dataDir, RUNTIME_TARGET_FILE)
    this.secretFile = join(options.dataDir, SERVER_CONNECTION_SECRET_FILE)
    this.legacySecretFile = join(options.dataDir, LEGACY_SERVER_CONNECTION_SECRET_FILE)
    this.secrets = options.secrets
    this.log = options.log ?? ((message) => console.warn(message))
  }

  /** The stored target; a missing or malformed file means "local". */
  load(): RuntimeTarget {
    if (!existsSync(this.targetFile)) return LOCAL_TARGET
    try {
      const parsed = parseRuntimeTarget(JSON.parse(readFileSync(this.targetFile, "utf8")))
      if (parsed) return parsed
      this.log(`[server-connection] ${this.targetFile} is malformed; using the local runtime`)
    } catch (error) {
      this.log(
        `[server-connection] ${this.targetFile} could not be read (${
          error instanceof Error ? error.message : String(error)
        }); using the local runtime`,
      )
    }
    return LOCAL_TARGET
  }

  /** Persist the non-secret target atomically. Never pass a token in here. */
  save(target: RuntimeTarget): void {
    const clean = parseRuntimeTarget(target)
    if (!clean) throw new Error("Refusing to persist a malformed runtime target")
    if ("token" in (target as Record<string, unknown>)) {
      throw new Error("Refusing to persist a runtime target that carries a token")
    }
    mkdirSync(join(this.targetFile, ".."), { recursive: true })
    const tmp = `${this.targetFile}.tmp`
    writeFileSync(tmp, `${JSON.stringify(clean, null, 2)}\n`, { mode: 0o600 })
    renameSync(tmp, this.targetFile)
  }

  /** No Keychain preflight is needed. Filesystem write failures surface on save. */
  canStoreToken(): boolean {
    return true
  }

  saveToken(token: string): void {
    if (!isNonEmptyString(token)) throw new Error("Refusing to store an empty device token")
    mkdirSync(join(this.secretFile, ".."), { recursive: true })
    // A fresh exclusive temporary file avoids inherited permissive modes and
    // following a pre-existing .tmp symlink. Rename never exposes a partial token.
    const tmp = `${this.secretFile}.${randomUUID()}.tmp`
    try {
      writeFileSync(tmp, token, { mode: 0o600, flag: "wx" })
      renameSync(tmp, this.secretFile)
    } finally {
      rmSync(tmp, { force: true })
    }
    rmSync(this.legacySecretFile, { force: true })
  }

  /** Prefer the file even when empty/unreadable; never silently try Keychain then. */
  readToken(): string | null {
    if (existsSync(this.secretFile)) return readFileSync(this.secretFile, "utf8").trim() || null
    if (!existsSync(this.legacySecretFile)) return null
    const token = this.secrets.decryptString(readFileSync(this.legacySecretFile))
    if (!token.length) return null
    this.saveToken(token)
    return token
  }

  hasToken(): boolean {
    return existsSync(this.secretFile) || existsSync(this.legacySecretFile)
  }

  clearToken(): void {
    rmSync(this.secretFile, { force: true })
    rmSync(`${this.secretFile}.tmp`, { force: true })
    rmSync(this.legacySecretFile, { force: true })
    rmSync(`${this.legacySecretFile}.tmp`, { force: true })
    // A killed process cannot run saveToken's finally block. Remove only our
    // strictly named credential temporaries, preserving unrelated owner files.
    const dataDir = dirname(this.secretFile)
    if (existsSync(dataDir)) {
      for (const name of readdirSync(dataDir)) {
        if (/^server-connection\.token\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/i.test(name)) {
          rmSync(join(dataDir, name), { force: true })
        }
      }
    }
  }

  /** Back to the local runtime: target file rewritten, token removed. */
  clear(): void {
    this.clearToken()
    rmSync(this.targetFile, { force: true })
    rmSync(`${this.targetFile}.tmp`, { force: true })
  }
}

/** The store of the installed runtime (`${paths.data}`). */
export function createRuntimeTargetStore(): RuntimeTargetStore {
  const runtime = getRuntime()
  return new RuntimeTargetStore({ dataDir: runtime.host.paths.data, secrets: runtime.secrets })
}
