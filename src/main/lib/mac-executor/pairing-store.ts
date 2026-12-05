import { createHash, randomBytes } from "node:crypto"
import { lstat, rm } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { z } from "zod"
import { canonicalJson, decodeBase64Url } from "../../../shared/executor-protocol"
import { getRuntime } from "../../runtime"
import type { SecretStore } from "../../runtime/secret-store"
import {
  deriveExecutorId,
  ExecutorIdentityStore,
  ExecutorStoreError,
  executorStorePathKey,
  loadExecutorSecret,
  saveExecutorSecret,
  withExecutorStoreLock,
  type ExecutorIdentity,
} from "./identity"

const CONFIRMATION_TTL_MS = 5 * 60_000
const id = z.string().min(1).max(256)
const publicKey = z.string().refine((value) => {
  try { decodeBase64Url(value, 32); return true } catch { return false }
}, "Invalid public key")
const serverFields = {
  pairingId: id,
  serverId: id,
  profileId: id,
  serverSigningPublicKey: publicKey,
  /** Kept in the stored record for compatibility; no longer used (the channel has no inner key agreement). */
  serverAgreementPublicKey: publicKey,
  fingerprint: z.string().regex(/^[A-Za-z0-9_-]{12}$/u),
}
const pairingServerHelloSchema = z.object({ ...serverFields, label: id.optional() }).strict()
const pairedServerSchema = z.object({
  version: z.literal(1), ...serverFields, label: id,
  pairedAt: z.number().int().nonnegative().safe(), revokedAt: z.null(),
}).strict()

export type PairingServerHello = z.infer<typeof pairingServerHelloSchema>

/** Identity/trust only. No capability, scope, grant, or live session can be persisted. */
export type PairedServer = Readonly<z.infer<typeof pairedServerSchema>>

export interface PairingStoreOptions {
  /** Defaults to runtime.host.paths.data/mac-executor/pairing.bin. */
  filePath?: string
  /** Defaults to identity.bin next to the pairing file. */
  identityFilePath?: string
  secrets?: SecretStore
  now?: () => number
}

/** §2 uses raw 32-byte public keys, UTF-8 profile ID, and 12 base64url characters. */
export function pairingFingerprint(serverSigningPublicKey: string, signingPublicKey: string, profileId: string): string {
  canonicalJson(profileId)
  return createHash("sha256")
    .update(decodeBase64Url(serverSigningPublicKey, 32))
    .update(decodeBase64Url(signingPublicKey, 32))
    .update(profileId, "utf8").digest("base64url").slice(0, 12)
}

interface PairingState {
  identity: ExecutorIdentity | null
  pairing: PairedServer | null
}

interface PendingPairing {
  token: string
  hello: PairingServerHello
  createdAt: number
  snapshot: string
  revision: number
}

// Detect unpair/re-pair even when the record and wall timestamp are identical.
// The runtime owns these files; the identity-path lock also covers other instances.
const storeStates = new Map<string, { revision: number }>()

/** Main-process service only; callers must never expose private identity or tokens to the renderer. */
export class PairingStore {
  readonly filePath: string
  readonly #identity: ExecutorIdentityStore
  readonly #secrets: SecretStore
  readonly #now: () => number
  readonly #state: { revision: number }
  #pending: PendingPairing | undefined
  #attempt = 0

  constructor(options: PairingStoreOptions = {}) {
    this.#secrets = options.secrets ?? getRuntime().secrets
    this.filePath = resolve(options.filePath ?? join(getRuntime().host.paths.data, "mac-executor", "pairing.bin"))
    this.#identity = new ExecutorIdentityStore({
      filePath: options.identityFilePath ?? join(dirname(this.filePath), "identity.bin"),
      pairingFilePath: this.filePath,
      secrets: this.#secrets,
    })
    if (this.#identity.filePath === this.filePath) throw new ExecutorStoreError("INVALID_STATE")
    const statePath = executorStorePathKey(this.#identity.filePath)
    let state = storeStates.get(statePath)
    if (!state) {
      state = { revision: 0 }
      storeStates.set(statePath, state)
    }
    this.#state = state
    this.#now = options.now ?? Date.now
  }

  loadOrCreateIdentity(): Promise<ExecutorIdentity> {
    return this.#identity.loadOrCreateIdentity()
  }

  getPairing(): Promise<PairedServer | null> {
    return this.#locked(async () => (await this.#loadState()).pairing)
  }

  /** P3/P4 preparation only: verify the fingerprint and return a short-lived local token. */
  async beginPairing(serverHello: unknown): Promise<Readonly<{ token: string; fingerprint: string }>> {
    this.#pending = undefined
    const attempt = ++this.#attempt
    const revision = this.#revision()
    let hello: PairingServerHello
    try {
      canonicalJson(serverHello)
      hello = pairingServerHelloSchema.parse(serverHello)
    } catch { throw new ExecutorStoreError("INVALID_PAIRING") }
    await this.loadOrCreateIdentity()
    return this.#locked(async () => {
      const state = await this.#loadState()
      if (attempt !== this.#attempt || revision !== this.#revision()) throw new ExecutorStoreError("INVALID_CONFIRMATION")
      if (!state.identity) throw new ExecutorStoreError("IDENTITY_MISSING")
      this.#checkPeer(hello, state.identity, "INVALID_PAIRING")
      const pending: PendingPairing = {
        hello, token: randomBytes(32).toString("base64url"), createdAt: this.#wallNow(),
        snapshot: this.#snapshot(state), revision: this.#revision(),
      }
      this.#pending = pending
      return Object.freeze({ token: pending.token, fingerprint: hello.fingerprint })
    })
  }

  /**
   * P5: explicit owner-confirmation entry point for the trusted main-process UI broker.
   * Call ONLY after that UI has shown the fingerprint and the owner affirmatively
   * confirmed it. Possession of a token is not evidence of human consent. There is
   * deliberately no automatic path from beginPairing() to this method.
   */
  confirmPairing(token: string): Promise<PairedServer> {
    return this.#locked(async () => {
      const pending = this.#pending
      this.#pending = undefined // Burn on every attempt, including disk/encryption failures.
      const now = this.#wallNow()
      if (!pending || token !== pending.token || now < pending.createdAt ||
          now - pending.createdAt >= CONFIRMATION_TTL_MS || pending.revision !== this.#revision()) {
        throw new ExecutorStoreError("INVALID_CONFIRMATION")
      }
      const state = await this.#loadState()
      if (!state.identity || pending.snapshot !== this.#snapshot(state)) throw new ExecutorStoreError("INVALID_CONFIRMATION")
      this.#checkPeer(pending.hello, state.identity, "INVALID_CONFIRMATION")
      // Construct an exact allowlist. Wire input can never introduce grant fields.
      const hello = pending.hello
      const paired: PairedServer = Object.freeze({
        version: 1, pairingId: hello.pairingId, serverId: hello.serverId, profileId: hello.profileId,
        serverSigningPublicKey: hello.serverSigningPublicKey,
        serverAgreementPublicKey: hello.serverAgreementPublicKey,
        fingerprint: hello.fingerprint, label: hello.label ?? hello.serverId,
        pairedAt: now, revokedAt: null,
      })
      await saveExecutorSecret(this.filePath, this.#secrets, paired)
      this.#bumpRevision()
      return paired
    })
  }

  /** Removes trust first. Optional key-file deletion is explicit and works even for corrupt stores. */
  unpair(options: { wipeKeys?: boolean } = {}): Promise<void> {
    this.#pending = undefined
    this.#attempt += 1
    return this.#locked(async () => {
      this.#pending = undefined
      this.#bumpRevision()
      try {
        await rm(this.filePath, { force: true })
        if (options.wipeKeys) await rm(this.#identity.filePath, { force: true })
      } catch { throw new ExecutorStoreError("IO_FAILED") }
    })
  }

  /**
   * §2.3: peer identity always comes from the encrypted store, never from the
   * incoming socket. The connection calls this when the server announces a
   * session and compares the announced server/profile with the persisted
   * pairing; the result carries no capability, grant or session.
   */
  assertPaired(): Promise<Readonly<{ pairing: PairedServer; identity: ExecutorIdentity }>> {
    return this.#locked(async () => {
      const state = await this.#loadState()
      if (!state.pairing) throw new ExecutorStoreError("NOT_PAIRED")
      if (!state.identity) throw new ExecutorStoreError("IDENTITY_MISSING")
      return Object.freeze({ pairing: state.pairing, identity: state.identity })
    })
  }

  async #loadState(): Promise<PairingState> {
    const raw = await loadExecutorSecret<unknown>(this.filePath, this.#secrets)
    if (raw === null) {
      // JSON null is invalid state, not a missing pairing.
      try { await lstat(this.filePath) } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return { pairing: null, identity: await this.#identity.loadIdentity() }
        throw new ExecutorStoreError("IO_FAILED")
      }
      throw new ExecutorStoreError("INVALID_STATE")
    }
    let pairing: PairedServer
    try {
      canonicalJson(raw)
      pairing = Object.freeze(pairedServerSchema.parse(raw))
    } catch { throw new ExecutorStoreError("INVALID_STATE") }
    const identity = await this.#identity.loadIdentity()
    if (!identity) throw new ExecutorStoreError("IDENTITY_MISSING")
    this.#checkPeer(pairing, identity, "INVALID_STATE")
    return { pairing, identity }
  }

  #checkPeer(peer: PairingServerHello, identity: ExecutorIdentity, code: "INVALID_PAIRING" | "INVALID_STATE" | "INVALID_CONFIRMATION"): void {
    try {
      if (peer.serverId !== deriveExecutorId(peer.serverSigningPublicKey, "srv-") ||
          peer.fingerprint !== pairingFingerprint(peer.serverSigningPublicKey, identity.signingPublicKey, peer.profileId)) {
        throw new Error("Peer mismatch")
      }
    } catch { throw new ExecutorStoreError(code) }
  }

  #snapshot(state: PairingState): string {
    const identity = state.identity
    return canonicalJson({
      pairing: state.pairing,
      identity: identity ? {
        deviceId: identity.deviceId, signingPublicKey: identity.signingPublicKey,
        agreementPublicKey: identity.agreementPublicKey,
      } : null,
    })
  }

  #wallNow(): number {
    const now = this.#now()
    if (!Number.isSafeInteger(now) || now < 0) throw new ExecutorStoreError("INVALID_STATE")
    return now
  }

  #revision(): number { return this.#state.revision }
  #bumpRevision(): void { this.#state.revision += 1 }
  #locked<T>(operation: () => Promise<T>): Promise<T> { return withExecutorStoreLock(this.#identity.filePath, operation) }
}
