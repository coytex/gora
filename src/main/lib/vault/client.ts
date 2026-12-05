import { existsSync, readFileSync, writeFileSync, rmSync } from "node:fs"
import { mkdir, readFile, writeFile, rename, rm, open } from "node:fs/promises"
import { join, dirname, basename } from "node:path"
import { VaultUploader, fileUploadSource, type UploadSource } from "./upload"
import {
  SafeStorageJsonStore,
  isSafeStorageProtected,
  type SafeStorageLike,
} from "../safe-storage"
import {
  VaultCrypto,
  PRODUCTION_KDF,
  type KdfProfile,
  type VaultKeys,
} from "./crypto"
import {
  applyOps,
  encodeJson,
  parseCatalog,
  parseDelta,
  parseRoot,
  parseVrec,
  parseDescriptor,
  rebaseOps,
} from "./catalog"
import { fail } from "../../../shared/vault/errors"
import {
  assertId,
  checkHeader,
  concat,
  hex,
  parseManifestHeader,
  proofOf,
  rootHead,
  sha256,
  unhex,
  ZERO_HASH,
  SEGMENT_SIZE,
  MAX_FILE_SIZE,
} from "../../../shared/vault/format"
import type {
  Catalog,
  CatalogNode,
  CatalogOp,
  RootBody,
  TrustedHead,
  VaultDescriptor,
  VaultTransport,
  VersionInfo,
  VersionRecord,
  VaultBackup,
} from "../../../shared/vault/types"
export interface VaultClientOptions {
  transport: VaultTransport
  profileDir: string
  safeStorage: SafeStorageLike
  deviceId: string
  allowTestProfile?: boolean
  kdfProfile?: KdfProfile
  now?: () => number
  onLockStateChange?: (state: "locked" | "unlocked") => void
}
export interface VaultClientStatus {
  state: "locked" | "unlocked"
  vaultId: string | null
  needsHeadTrust: boolean
  head: TrustedHead | null
  recoveryVerified: boolean
  notices: string[]
  pendingChanges?: boolean
  readOnly?: boolean
}
export interface ProposedHead {
  revision: number
  headHash: string
  createdAt: number
  deviceId: string
  nodeCount: number
}
export interface VaultImport {
  name: string
  bytes: Uint8Array
  mime?: string
  parent?: string | null
  fileId?: string
  expectedVersion?: string
}
/** Trusted-main facade. Never pass this object, crypto keys or exportBytes to an agent/renderer. */
export class VaultClient {
  private transport: VaultTransport
  private readonly crypto: VaultCrypto
  private readonly options: VaultClientOptions
  #vrk: Uint8Array | null = null
  #keys: VaultKeys | null = null
  private descriptor: VaultDescriptor | null = null
  private catalog: Catalog | null = null
  private rootBody: RootBody | null = null
  private deltaBytes = 0
  private pendingChanges = false
  private readOnly = false
  private head: TrustedHead | null = null
  private suspendedVaults = new Set<string>()
  private transientKeys = new Set<Uint8Array>()
  private epoch = 0
  private needsTrust = false
  private notices: string[] = []
  private searchIndex: Array<{
    fileId: string
    name: string
    path: string
    mime: string
    modifiedAt: number
    text?: string
  }> | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private headQueue: Promise<unknown> = Promise.resolve()
  private constructor(options: VaultClientOptions, c: VaultCrypto) {
    this.options = options
    this.transport = options.transport
    this.crypto = c
    assertId(options.deviceId)
  }
  static async create(options: VaultClientOptions): Promise<VaultClient> {
    return new VaultClient(
      options,
      await VaultCrypto.create({ allowTestProfile: options.allowTestProfile }),
    )
  }
  private now(): number {
    return this.options.now?.() ?? Date.now()
  }
  setTransport(t: VaultTransport): void {
    this.transport = t
    this.readOnly = false
  }
  async listVaults(): Promise<VaultDescriptor[]> {
    const descriptors = await this.transport.listVaults()
    return descriptors.map((d) => parseDescriptor(d, d.vault_id))
  }
  status(): VaultClientStatus {
    return {
      state: this.#keys ? "unlocked" : "locked",
      vaultId: this.descriptor?.vault_id ?? null,
      needsHeadTrust: this.needsTrust,
      head: this.head ? structuredClone(this.head) : null,
      recoveryVerified:
        this.descriptor?.recovery_verified_at !== null &&
        this.descriptor?.recovery_verified_at !== undefined,
      notices: [...this.notices],
      pendingChanges: this.pendingChanges,
      readOnly: this.readOnly,
    }
  }
  assertUnlocked(): void {
    if (!this.#keys || !this.#vrk) fail("VAULT_E_LOCKED")
    if (this.needsTrust) fail("VAULT_E_UNVERIFIED_HEAD")
  }
  private unlocked(): {
    v: string
    keys: VaultKeys
    vrk: Uint8Array
    epoch: number
  } {
    this.assertUnlocked()
    return {
      v: this.descriptor!.vault_id,
      keys: this.#keys!,
      vrk: this.#vrk!,
      epoch: this.epoch,
    }
  }
  private checkEpoch(epoch: number): void {
    if (epoch !== this.epoch || !this.#keys) fail("VAULT_E_LOCKED")
  }
  private trackKeys(...buffers: Uint8Array[]): () => void {
    for (const buffer of buffers) this.transientKeys.add(buffer)
    return () => {
      for (const buffer of buffers) this.transientKeys.delete(buffer)
    }
  }
  private key(
    epoch: number,
    keys: VaultKeys,
    name: keyof VaultKeys,
  ): Uint8Array {
    this.checkEpoch(epoch)
    return keys[name]
  }
  private liveOperationKey(epoch: number, key: Uint8Array): Uint8Array {
    if (epoch !== this.epoch) fail("VAULT_E_LOCKED")
    return key
  }
  private liveKey(epoch: number, key: Uint8Array): Uint8Array {
    this.checkEpoch(epoch)
    return key
  }
  private async operation<T>(
    epoch: number,
    action: () => Promise<T>,
  ): Promise<T> {
    if (epoch !== this.epoch) fail("VAULT_E_LOCKED")
    const value = await action()
    if (epoch !== this.epoch) {
      if (value instanceof Uint8Array) this.crypto.zero(value)
      fail("VAULT_E_LOCKED")
    }
    return value
  }
  private allowConvenience(v: string, epoch: number): void {
    this.checkEpoch(epoch)
    writeFileSync(
      this.path(v, "auto-unlock-suspended.json"),
      '{"auto_unlock_suspended":false}',
      { mode: 0o600 },
    )
    this.suspendedVaults.delete(v)
  }
  private path(v: string, ...parts: string[]): string {
    assertId(v)
    return join(this.options.profileDir, "vault", v, ...parts)
  }
  private async atomic(path: string, bytes: Uint8Array): Promise<void> {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    const tmp = path + "." + this.crypto.id() + ".tmp"
    try {
      await writeFile(tmp, bytes, { mode: 0o600, flag: "wx" })
      await rename(tmp, path)
    } finally {
      await rm(tmp, { force: true })
    }
  }
  private headStore(v: string): SafeStorageJsonStore<TrustedHead> {
    return new SafeStorageJsonStore({
      filePath: this.path(v, "trusted-head.json"),
      safeStorage: this.options.safeStorage,
    })
  }
  private async persistDescriptor(): Promise<void> {
    if (this.descriptor)
      await this.atomic(
        this.path(this.descriptor.vault_id, "descriptor.json"),
        encodeJson(this.descriptor),
      )
  }
  private async cacheCatalog(): Promise<void> {
    if (this.catalog && this.#keys && this.descriptor) {
      const epoch = this.epoch
      const id = this.crypto.id()
      const bytes = this.crypto.encryptCache(
        this.descriptor.vault_id,
        id,
        4,
        encodeJson(this.catalog),
        this.key(epoch, this.#keys, "cache"),
      )
      await this.operation(epoch, () =>
        this.atomic(
          this.path(this.descriptor!.vault_id, "cache", "catalog.gvc"),
          bytes,
        ),
      )
    }
  }
  private install(vrk: Uint8Array, descriptor: VaultDescriptor): void {
    if (this.#keys) this.crypto.zero(...Object.values(this.#keys))
    if (this.#vrk) this.crypto.zero(this.#vrk)
    this.#vrk = vrk
    this.#keys = this.crypto.keys(vrk)
    this.descriptor = descriptor
    this.notifyLockState("unlocked")
  }
  private notifyLockState(state: "locked" | "unlocked"): void {
    try {
      this.options.onLockStateChange?.(state)
    } catch {
      /* Observers cannot weaken or interrupt the key lifecycle. */
    }
  }
  /** `keepAutoUnlock` is the everyday lock (quit, Mac control, eject): keys
   * leave memory but the Keychain-protected convenience unlock stays usable.
   * Plain lock() suspends it until the password is entered again. */
  lock(options: { keepAutoUnlock?: boolean } = {}): void {
    // Destroy keys and invalidate pending decryptions before any fallible filesystem/observer work.
    const v = this.descriptor?.vault_id
    this.epoch++
    this.crypto.zero(...this.transientKeys)
    this.transientKeys.clear()
    if (this.#keys) this.crypto.zero(...Object.values(this.#keys))
    if (this.#vrk) this.crypto.zero(this.#vrk)
    this.#keys = null
    this.#vrk = null
    this.catalog = null
    this.rootBody = null
    this.deltaBytes = 0
    this.pendingChanges = false
    this.needsTrust = false
    this.notices = []
    this.searchIndex = null
    if (v && !options.keepAutoUnlock) {
      this.suspendedVaults.add(v)
      if (existsSync(this.path(v, "convenience.bin"))) {
        try {
          writeFileSync(
            this.path(v, "auto-unlock-suspended.json"),
            '{"auto_unlock_suspended":true}',
            { mode: 0o600 },
          )
        } catch {
          try {
            rmSync(this.path(v, "convenience.bin"), { force: true })
          } catch {
            this.notices.push("convenience-suspension-not-persisted")
          }
        }
      }
    }
    this.notifyLockState("locked")
  }

  async createVault(
    password: string,
  ): Promise<{ vaultId: string; recoveryKey: string }> {
    this.lock()
    const operation = this.epoch
    const v = this.crypto.id(),
      vrk = this.crypto.random(32),
      rk = this.crypto.random(32),
      keys = this.crypto.keys(vrk),
      created = this.now()
    const release = this.trackKeys(vrk, rk, ...Object.values(keys))
    try {
      const recoveryKey = this.crypto.encodeRecovery(rk),
        envelopes = [
          this.crypto.passwordEnvelope(
            v,
            vrk,
            password,
            this.options.kdfProfile ?? PRODUCTION_KDF,
          ),
          this.crypto.recoveryEnvelope(v, vrk, rk),
        ]
      const catalog: Catalog = { v: 1, revision: 0, nodes: [], counters: {} }
      const snapshot = this.crypto.encryptManifest(
        "GVM1",
        v,
        0,
        ZERO_HASH,
        encodeJson(catalog),
        keys.manifest,
      )
      const body: RootBody = {
        v: 1,
        snapshot: { id: sha256(snapshot), revision: 0 },
        deltas: [],
        index: null,
        device_id: this.options.deviceId,
        created_at: created,
        note: "genesis",
      }
      const root = this.crypto.encryptManifest(
        "GVR1",
        v,
        0,
        ZERO_HASH,
        encodeJson(body),
        keys.manifest,
      )
      const descriptor = await this.operation(operation, () =>
        this.transport.createVault({
          vault_id: v,
          created_at: created,
          vrk_check: this.crypto.vrkCheck(v, vrk),
          envelopes,
          root,
          snapshot,
        }),
      )
      if (operation !== this.epoch) fail("VAULT_E_LOCKED")
      this.install(vrk.slice(), descriptor)
      this.catalog = catalog
      this.rootBody = body
      this.head = {
        version: 1,
        vault_id: v,
        revision: 0,
        head_hash: rootHead(proofOf(root)),
        updated_at: this.now(),
        source: "commit",
      }
      await this.operation(operation, () => this.headStore(v).save(this.head!))
      for (const e of envelopes)
        await this.operation(operation, () =>
          this.atomic(
            this.path(v, "envelopes", hex(e.subarray(24, 40)) + ".bin"),
            e,
          ),
        )
      await this.operation(operation, () => this.persistDescriptor())
      await this.operation(operation, () => this.cacheCatalog())
      this.checkEpoch(operation)
      return { vaultId: v, recoveryKey }
    } catch (error) {
      if (operation === this.epoch) this.lock()
      throw error
    } finally {
      this.crypto.zero(vrk, rk, ...Object.values(keys))
      release()
    }
  }
  private async unlock(
    v: string,
    secret: string,
    type: 1 | 2,
  ): Promise<VaultClientStatus> {
    assertId(v)
    this.lock()
    const operation = this.epoch
    this.head = null
    const descriptor = parseDescriptor(
      await this.operation(operation, () => this.transport.descriptor(v)),
      v,
    )
    if (operation !== this.epoch) fail("VAULT_E_LOCKED")
    const active = descriptor.envelopes
      .filter((e) => e.type === type && e.revoked_at === null)
      .sort((a, b) => b.created_at - a.created_at)
    let vrk: Uint8Array | undefined
    let releaseCandidate: (() => void) | undefined
    let upgrade = false
    for (const e of active) {
      try {
        const b = await this.operation(operation, () =>
          this.transport.envelope(v, e.envelope_id),
        )
        if (operation !== this.epoch) fail("VAULT_E_LOCKED")
        vrk =
          type === 1
            ? this.crypto.openPassword(b, secret, v, descriptor.vrk_check)
            : this.crypto.openRecovery(b, secret, v, descriptor.vrk_check)
        releaseCandidate = this.trackKeys(vrk)
        upgrade =
          type === 1 &&
          this.crypto.passwordEnvelopeNeedsUpgrade(b) &&
          !this.options.allowTestProfile
        await this.operation(operation, () =>
          this.atomic(this.path(v, "envelopes", e.envelope_id + ".bin"), b),
        )
        break
      } catch (error) {
        if (vrk) this.crypto.zero(vrk)
        vrk = undefined
        releaseCandidate?.()
        releaseCandidate = undefined
        if ((error as { code?: string }).code !== "VAULT_E_WRONG_KEY")
          throw error
      }
    }
    if (operation !== this.epoch) {
      if (vrk) this.crypto.zero(vrk)
      releaseCandidate?.()
      fail("VAULT_E_LOCKED")
    }
    if (!vrk) fail("VAULT_E_WRONG_KEY")
    this.install(vrk, descriptor)
    releaseCandidate?.()
    this.checkEpoch(operation)
    try {
      if (upgrade)
        await this.operation(operation, () =>
          this.rewrap(
            this.crypto.passwordEnvelope(
              v,
              vrk,
              secret,
              this.options.kdfProfile ?? PRODUCTION_KDF,
            ),
            1,
          ),
        )
      const trusted = await this.operation(operation, () =>
        this.headStore(v).load(),
      )
      if (trusted) {
        if (
          trusted.version !== 1 ||
          trusted.vault_id !== v ||
          !Number.isSafeInteger(trusted.revision) ||
          trusted.revision < 0 ||
          !/^[0-9a-f]{64}$/.test(trusted.head_hash)
        )
          fail("VAULT_E_BAD_HEADER")
        this.head = trusted
        await this.operation(operation, () => this.refresh())
      } else {
        this.needsTrust = true
        this.head = null
      }
      await this.operation(operation, () => this.persistDescriptor())
      this.pendingChanges = existsSync(this.path(v, "pending.gvc"))
      this.checkEpoch(operation)
      if (type === 1) {
        this.allowConvenience(v, operation)
      }
      return this.status()
    } catch (error) {
      if (operation === this.epoch) this.lock()
      throw error
    }
  }
  unlockPassword(v: string, password: string): Promise<VaultClientStatus> {
    return this.unlock(v, password, 1)
  }
  unlockRecovery(v: string, recovery: string): Promise<VaultClientStatus> {
    return this.unlock(v, recovery, 2)
  }
  async proposedHead(): Promise<ProposedHead> {
    if (!this.#keys || !this.descriptor) fail("VAULT_E_LOCKED")
    const epoch = this.epoch
    const fetched = await this.operation(epoch, () => this.fetchVerified(null))
    return {
      revision: fetched.revision,
      headHash: fetched.hash,
      createdAt: fetched.body.created_at,
      deviceId: fetched.body.device_id,
      nodeCount: fetched.catalog.nodes.length,
    }
  }
  async acceptHead(
    input: ProposedHead & { source: "owner-accepted" | "pairing" | "recovery" },
  ): Promise<void> {
    if (!this.#keys || !this.descriptor) fail("VAULT_E_LOCKED")
    const epoch = this.epoch
    const fetched = await this.operation(epoch, () => this.fetchVerified(null))
    if (input.revision !== fetched.revision || input.headHash !== fetched.hash)
      fail("VAULT_E_CAS_CONFLICT")
    await this.operation(epoch, () => this.applyFetched(fetched, input.source))
    this.needsTrust = false
  }
  pairingConfirmation(channelTranscript: Uint8Array): {
    head: TrustedHead
    vrkCheck: string
    mac: string
  } {
    const { keys, epoch } = this.unlocked()
    const head = structuredClone(this.head!),
      vrkCheck = this.descriptor!.vrk_check
    const transcript = concat(
      channelTranscript,
      encodeJson({
        vault_id: head.vault_id,
        revision: head.revision,
        head_hash: head.head_hash,
        vrk_check: vrkCheck,
      }),
    )
    return {
      head,
      vrkCheck,
      mac: this.crypto.pairingMac(transcript, this.key(epoch, keys, "pair")),
    }
  }
  async acceptPairedHead(
    input: { head: TrustedHead; vrkCheck: string; mac: string },
    channelTranscript: Uint8Array,
  ): Promise<void> {
    if (!this.#keys || !this.descriptor) fail("VAULT_E_LOCKED")
    const epoch = this.epoch
    if (this.head && input.head.revision < this.head.revision)
      fail("VAULT_E_ROLLBACK")
    if (
      this.head &&
      input.head.revision === this.head.revision &&
      input.head.head_hash !== this.head.head_hash
    )
      fail("VAULT_E_FORK")
    if (
      input.head.vault_id !== this.descriptor.vault_id ||
      input.vrkCheck !== this.descriptor.vrk_check
    )
      fail("VAULT_E_WRONG_KEY")
    const transcript = concat(
      channelTranscript,
      encodeJson({
        vault_id: input.head.vault_id,
        revision: input.head.revision,
        head_hash: input.head.head_hash,
        vrk_check: input.vrkCheck,
      }),
    )
    const expected = this.crypto.pairingMac(
      transcript,
      this.key(epoch, this.#keys, "pair"),
    )
    if (!this.crypto.equal(unhex(expected, 32), unhex(input.mac, 32)))
      fail("VAULT_E_AUTH_FAIL")
    const proposed = await this.operation(epoch, () => this.proposedHead())
    if (proposed.revision < input.head.revision) fail("VAULT_E_ROLLBACK")
    if (
      proposed.revision === input.head.revision &&
      proposed.headHash !== input.head.head_hash
    )
      fail("VAULT_E_FORK")
    this.head = { ...input.head, source: "pairing" }
    this.needsTrust = false
    try {
      await this.operation(epoch, () => this.refresh())
    } catch (error) {
      this.needsTrust = true
      throw error
    }
  }
  private async fetchVerified(trusted: TrustedHead | null): Promise<{
    revision: number
    hash: string
    body: RootBody
    catalog: Catalog
    deltaBytes: number
  }> {
    if (!this.#keys || !this.descriptor) fail("VAULT_E_LOCKED")
    const epoch = this.epoch,
      v = this.descriptor.vault_id,
      key = this.key(epoch, this.#keys, "manifest")
    const current = await this.operation(epoch, () => this.transport.root(v))
    this.checkEpoch(epoch)
    const h = parseManifestHeader(current.header, "GVR1")
    if (h.vaultId !== v) fail("VAULT_E_CHAIN_BROKEN")
    const hash = rootHead(current)
    if (
      !current.ct ||
      sha256(current.ct) !== current.ct_sha256 ||
      current.ct.length !== h.ctLength
    )
      fail("VAULT_E_OBJECT_ID_MISMATCH")
    if (trusted && h.revision < trusted.revision) fail("VAULT_E_ROLLBACK")
    if (
      trusted &&
      h.revision === trusted.revision &&
      hash !== trusted.head_hash
    )
      fail("VAULT_E_FORK")
    const proofs = await this.operation(epoch, () =>
      this.transport.roots(v, 0, h.revision),
    )
    if (proofs.length !== h.revision + 1) fail("VAULT_E_CHAIN_BROKEN")
    let prev = ZERO_HASH
    const heads: string[] = []
    for (let r = 0; r < proofs.length; r++) {
      const ph = parseManifestHeader(proofs[r].header, "GVR1")
      if (ph.vaultId !== v || ph.revision !== r || ph.prevHash !== prev)
        fail("VAULT_E_CHAIN_BROKEN")
      prev = rootHead(proofs[r])
      heads.push(prev)
      if (trusted && r === trusted.revision && prev !== trusted.head_hash)
        fail("VAULT_E_FORK")
    }
    if (prev !== hash) fail("VAULT_E_CHAIN_BROKEN")
    const body = parseRoot(
      this.crypto.decryptManifest(
        "GVR1",
        v,
        h.revision,
        h.prevHash,
        concat(current.header, current.ct),
        this.liveKey(epoch, key),
      ),
    )
    if (
      body.snapshot.revision > h.revision ||
      body.deltas.length !== h.revision - body.snapshot.revision
    )
      fail("VAULT_E_CATALOG_INVALID")
    const snapshot = await this.operation(epoch, () =>
      this.fetchObject(body.snapshot.id),
    )
    const sr = body.snapshot.revision
    let catalog = parseCatalog(
      this.crypto.decryptManifest(
        "GVM1",
        v,
        sr,
        sr === 0 ? ZERO_HASH : heads[sr - 1],
        snapshot,
        this.liveKey(epoch, key),
      ),
    )
    if (catalog.revision !== sr) fail("VAULT_E_CATALOG_INVALID")
    let deltaBytes = 0
    for (let i = 0; i < body.deltas.length; i++) {
      const r = sr + i + 1,
        bytes = await this.operation(epoch, () =>
          this.fetchObject(body.deltas[i]),
        ),
        delta = parseDelta(
          this.crypto.decryptManifest(
            "GVD1",
            v,
            r,
            heads[r - 1],
            bytes,
            this.liveKey(epoch, key),
          ),
        )
      if (delta.revision !== r || delta.base_revision !== r - 1)
        fail("VAULT_E_CATALOG_INVALID")
      deltaBytes += bytes.length
      catalog = applyOps(catalog, delta.ops, r)
    }
    this.checkEpoch(epoch)
    return { revision: h.revision, hash, body, catalog, deltaBytes }
  }
  private async applyFetched(
    fetched: {
      revision: number
      hash: string
      body: RootBody
      catalog: Catalog
      deltaBytes?: number
    },
    source: TrustedHead["source"],
  ): Promise<void> {
    const { v, epoch } = this.unlockedForTrust()
    const save = async () => {
      this.checkEpoch(epoch)
      if (this.head && fetched.revision < this.head.revision)
        fail("VAULT_E_ROLLBACK")
      if (
        this.head &&
        fetched.revision === this.head.revision &&
        fetched.hash !== this.head.head_hash
      )
        fail("VAULT_E_FORK")
      const head: TrustedHead = {
        version: 1,
        vault_id: v,
        revision: fetched.revision,
        head_hash: fetched.hash,
        updated_at: this.now(),
        source,
      }
      await this.operation(epoch, () => this.headStore(v).save(head))
      this.checkEpoch(epoch)
      this.head = head
      this.rootBody = fetched.body
      this.catalog = fetched.catalog
      this.deltaBytes = fetched.deltaBytes ?? 0
      this.descriptor!.head_revision = head.revision
      this.descriptor!.head_hash = head.head_hash
      await this.operation(epoch, () => this.cacheCatalog())
    }
    const result = this.headQueue.then(save, save)
    this.headQueue = result.catch(() => undefined)
    await this.operation(epoch, () => result)
  }

  private unlockedForTrust() {
    if (!this.#keys || !this.descriptor) fail("VAULT_E_LOCKED")
    return { v: this.descriptor.vault_id, epoch: this.epoch }
  }
  async refresh(): Promise<void> {
    this.assertUnlocked()
    const epoch = this.epoch
    const fetched = await this.operation(epoch, () =>
      this.fetchVerified(this.head),
    )
    await this.operation(epoch, () => this.applyFetched(fetched, "fetch"))
  }
  list(): CatalogNode[] {
    this.assertUnlocked()
    return structuredClone(this.catalog!.nodes)
  }
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const epoch = this.epoch
    const guarded = () => {
      this.checkEpoch(epoch)
      return fn()
    }
    const result = this.queue.then(guarded, guarded)
    this.queue = result.catch(() => undefined)
    return result
  }
  private async commit(
    operations: CatalogOp[],
    precondition?: () => void,
  ): Promise<void> {
    const base = structuredClone(this.catalog!)
    let ops = structuredClone(operations)
    for (let attempt = 0; attempt < 8; attempt++) {
      precondition?.()
      const { v, keys, epoch } = this.unlocked(),
        head = this.head!,
        revision = head.revision + 1
      const next = applyOps(this.catalog!, ops, revision)
      await this.operation(epoch, () =>
        this.atomic(
          this.path(v, "pending.gvc"),
          this.crypto.encryptCache(
            v,
            "00".repeat(16),
            4,
            encodeJson({ v: 1, ops, base_catalog: this.catalog }),
            this.key(epoch, keys, "cache"),
          ),
        ),
      )
      this.pendingChanges = true
      const delta = this.crypto.encryptManifest(
        "GVD1",
        v,
        revision,
        head.head_hash,
        encodeJson({ v: 1, revision, base_revision: head.revision, ops }),
        this.key(epoch, keys, "manifest"),
      )
      await this.operation(epoch, () =>
        this.transport.putManifest(v, sha256(delta), delta, 3),
      )
      let snapshot = this.rootBody!.snapshot,
        deltas = [...this.rootBody!.deltas, sha256(delta)]
      let deltaBytes = this.deltaBytes + delta.length
      if (deltas.length > 64 || deltaBytes > 8 * 1024 * 1024) {
        const bytes = this.crypto.encryptManifest(
          "GVM1",
          v,
          revision,
          head.head_hash,
          encodeJson(next),
          this.key(epoch, keys, "manifest"),
        )
        await this.operation(epoch, () =>
          this.transport.putManifest(v, sha256(bytes), bytes, 4),
        )
        snapshot = { id: sha256(bytes), revision }
        deltas = []
        deltaBytes = 0
      }
      let index = this.rootBody!.index
      for (const o of ops)
        if (o.op === "set_index")
          index = { generation: o.generation, vrec: o.vrec }
      const body: RootBody = {
        v: 1,
        snapshot,
        deltas,
        index,
        device_id: this.options.deviceId,
        created_at: this.now(),
        note: "",
      }
      const bytes = this.crypto.encryptManifest(
        "GVR1",
        v,
        revision,
        head.head_hash,
        encodeJson(body),
        this.key(epoch, keys, "manifest"),
      )
      const oldVersions = new Set(
          this.catalog!.nodes.flatMap(
            (n) => n.versions?.map((v) => v.id) ?? [],
          ),
        ),
        newVersions = new Set(
          next.nodes.flatMap((n) => n.versions?.map((v) => v.id) ?? []),
        )
      const result = await this.operation(epoch, () =>
        this.transport.commitRoot(v, {
          root: bytes,
          expected_revision: head.revision,
          refs: {
            add_versions: [...newVersions].filter((x) => !oldVersions.has(x)),
            retire_versions: [...oldVersions].filter(
              (x) => !newVersions.has(x),
            ),
            manifest_objects: [snapshot.id, ...deltas],
          },
        }),
      )
      this.checkEpoch(epoch)
      if (result.accepted) {
        await this.operation(epoch, () =>
          this.applyFetched(
            {
              revision,
              hash: rootHead(proofOf(bytes)),
              body,
              catalog: next,
              deltaBytes,
            },
            "commit",
          ),
        )
        await this.operation(epoch, () =>
          rm(this.path(v, "pending.gvc"), { force: true }),
        )
        this.pendingChanges = false
        return
      }
      await this.operation(epoch, () => this.refresh())
      const rebase = rebaseOps(operations, base, this.catalog!)
      ops = rebase.ops
      this.notices.push(...rebase.notices)
      await this.operation(epoch, () =>
        this.atomic(
          this.path(v, "pending.gvc"),
          this.crypto.encryptCache(
            v,
            "00".repeat(16),
            4,
            encodeJson({ v: 1, ops, base_catalog: this.catalog }),
            this.key(epoch, keys, "cache"),
          ),
        ),
      )
    }
    fail("VAULT_E_CAS_CONFLICT")
  }
  async retryPending(): Promise<void> {
    return this.serial(async () => {
      const { v, keys, epoch } = this.unlocked()
      let blob: Uint8Array
      try {
        blob = await this.operation(epoch, () =>
          readFile(this.path(v, "pending.gvc")),
        )
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          this.pendingChanges = false
          return
        }
        throw error
      }
      const plain = this.crypto.decryptCache(
        v,
        "00".repeat(16),
        4,
        blob,
        this.key(epoch, keys, "cache"),
      )
      let pending: { v: number; ops: CatalogOp[]; base_catalog: Catalog }
      try {
        pending = JSON.parse(new TextDecoder().decode(plain))
        pending.base_catalog = parseCatalog(encodeJson(pending.base_catalog))
        if (pending.v !== 1 || !Array.isArray(pending.ops))
          fail("VAULT_E_CATALOG_INVALID")
      } finally {
        this.crypto.zero(plain)
      }
      await this.operation(epoch, () => this.refresh())
      const rebased = rebaseOps(
        pending.ops,
        pending.base_catalog,
        this.catalog!,
      )
      this.notices.push(...rebased.notices)
      await this.operation(epoch, () => this.commit(rebased.ops))
    })
  }
  async createFolder(
    name: string,
    parent: string | null = null,
  ): Promise<string> {
    return this.serial(async () => {
      this.assertUnlocked()
      const id = this.crypto.id(),
        at = this.now()
      await this.commit([
        {
          op: "upsert_node",
          node: {
            id,
            kind: "folder",
            parent,
            name: name.normalize("NFC"),
            created_at: at,
            modified_at: at,
            trashed_at: null,
            trash_origin: null,
          },
        },
      ])
      return id
    })
  }
  async move(node: string, parent: string | null, name: string): Promise<void> {
    return this.serial(async () => {
      this.assertUnlocked()
      await this.commit([
        { op: "move", node, parent, name: name.normalize("NFC") },
      ])
    })
  }
  async rename(node: string, name: string): Promise<void> {
    const n = this.list().find((n) => n.id === node)
    if (!n) fail("VAULT_E_CATALOG_INVALID")
    return this.move(node, n.parent, name)
  }
  async trash(node: string): Promise<void> {
    return this.serial(async () => {
      this.assertUnlocked()
      await this.commit([{ op: "trash", node, at: this.now() }])
    })
  }
  async restore(node: string): Promise<void> {
    return this.serial(async () => {
      this.assertUnlocked()
      await this.commit([{ op: "restore", node }])
    })
  }
  async purge(node: string): Promise<void> {
    return this.serial(async () => {
      this.assertUnlocked()
      if (this.catalog!.nodes.find((n) => n.id === node)?.trashed_at === null)
        fail("VAULT_E_CATALOG_INVALID")
      await this.commit([{ op: "purge_node", node }])
    })
  }
  async purgeVersion(file: string, version: string): Promise<void> {
    return this.serial(async () => {
      this.assertUnlocked()
      await this.commit([{ op: "purge_version", file, version }])
    })
  }
  async setCurrentVersion(file: string, version: string): Promise<void> {
    return this.serial(async () => {
      this.assertUnlocked()
      await this.commit([{ op: "set_current", file, version }])
    })
  }
  private readonly vrecCache = new Map<string, Uint8Array>()
  private async fetchObject(id: string): Promise<Uint8Array> {
    const { v, epoch } = this.unlockedForTrust()
    const bytes = await this.operation(epoch, () =>
      this.transport.object(v, id),
    )
    this.checkEpoch(epoch)
    if (sha256(bytes) !== id) fail("VAULT_E_OBJECT_ID_MISMATCH")
    return bytes
  }
  async importBytes(
    input: VaultImport,
  ): Promise<{ fileId: string; versionId: string }> {
    this.assertUnlocked()
    if (input.bytes.length > MAX_FILE_SIZE) fail("VAULT_E_TOO_LARGE")
    const { v, keys, epoch } = this.unlocked(),
      fileId = input.fileId ?? this.crypto.id(),
      versionId = this.crypto.id(),
      at = this.now(),
      length = input.bytes.length,
      dk = this.crypto.random(32),
      np = this.crypto.random(16)
    const release = this.trackKeys(dk, np)
    try {
      const identity = {
          vaultId: v,
          fileId,
          versionId,
          kind: 0 as const,
          length,
          segmentSize: SEGMENT_SIZE,
        },
        segments: Array<{ id: string; ct_len: number }> = [],
        n = Math.max(1, Math.ceil(length / SEGMENT_SIZE))
      const session = await this.operation(epoch, () =>
        this.transport.beginUpload(v, {
          version_id: versionId,
          streams: [{ kind: 0, segment_count: n, ct_bytes: length + 16 * n }],
        }),
      )
      for (let i = 0; i < n; i++) {
        this.checkEpoch(epoch)
        const ct = this.crypto.encryptSegment(
            identity,
            i,
            input.bytes.subarray(i * SEGMENT_SIZE, (i + 1) * SEGMENT_SIZE),
            this.liveKey(epoch, dk),
            np,
          ),
          id = sha256(ct)
        await this.operation(epoch, () =>
          this.transport.putObject(v, session.session_id, id, ct, 1),
        )
        segments.push({ id, ct_len: ct.length })
      }
      const wdk = this.crypto.wrapDataKey(
        identity,
        this.liveKey(epoch, dk),
        np,
        this.key(epoch, keys, "wrap"),
      )
      const vrec: VersionRecord = {
        v: 1,
        created_at: at,
        device_id: this.options.deviceId,
        source: {
          mime: input.mime ?? "application/octet-stream",
          name: input.name,
          mtime: null,
        },
        streams: [
          {
            kind: 0,
            wdk: hex(wdk),
            segment_size: SEGMENT_SIZE,
            length,
            plain_hash: this.crypto.hash(input.bytes),
            segments,
          },
        ],
        source_changed_during_upload: false,
      }
      const record = this.crypto.encryptVersion(
          identity,
          encodeJson(vrec),
          this.key(epoch, keys, "meta"),
        ),
        recordId = sha256(record)
      await this.operation(epoch, () =>
        this.transport.putObject(v, session.session_id, recordId, record, 2),
      )
      const received = await this.operation(epoch, () =>
        this.transport.uploadStatus(v, session.session_id),
      )
      if (
        [...segments.map((s) => s.id), recordId].some(
          (id) => !received.received.includes(id),
        )
      )
        fail("VAULT_E_STAGING_INCOMPLETE")
      await this.operation(epoch, () =>
        this.transport.publishVersion(v, {
          version_id: versionId,
          session_id: session.session_id,
          vrec: recordId,
          streams: [{ kind: 0, segments: segments.map((s) => s.id) }],
        }),
      )
      this.checkEpoch(epoch)
      await this.operation(epoch, () =>
        this.serial(async () => {
          this.checkEpoch(epoch)
          const old = this.catalog!.nodes.find((n) => n.id === fileId)
          if (
            input.expectedVersion !== undefined &&
            old?.current_version !== input.expectedVersion
          )
            fail("VAULT_E_CAS_CONFLICT")
          const version: VersionInfo = {
            id: versionId,
            size: length,
            created_at: at,
            device_id: this.options.deviceId,
            vrec: recordId,
            ct_bytes:
              record.length + segments.reduce((n, s) => n + s.ct_len, 0),
            conflict_of: null,
            source_changed: false,
          }
          const ops: CatalogOp[] = old
            ? [{ op: "add_version", file: fileId, version }]
            : [
                {
                  op: "upsert_node",
                  node: {
                    id: fileId,
                    kind: "file",
                    parent: input.parent ?? null,
                    name: input.name.normalize("NFC"),
                    mime: vrec.source.mime,
                    size: length,
                    current_version: versionId,
                    versions: [version],
                    created_at: at,
                    modified_at: at,
                    trashed_at: null,
                    trash_origin: null,
                  },
                },
              ]
          await this.operation(epoch, () =>
            this.commit(ops, () => {
              if (
                input.expectedVersion !== undefined &&
                this.catalog!.nodes.find((n) => n.id === fileId)
                  ?.current_version !== input.expectedVersion
              )
                fail("VAULT_E_CAS_CONFLICT")
            }),
          )
        }),
      )
      return { fileId, versionId }
    } finally {
      this.crypto.zero(dk, np)
      release()
    }
  }
  async *readChunks(
    fileId: string,
    versionId?: string,
  ): AsyncGenerator<Uint8Array> {
    const { v, keys, epoch } = this.unlocked(),
      node = this.catalog!.nodes.find((n) => n.id === fileId),
      version = node?.versions?.find(
        (x) => x.id === (versionId ?? node.current_version),
      )
    if (!version) fail("VAULT_E_CATALOG_INVALID")
    const identity = { vaultId: v, fileId, versionId: version.id },
      vrec = parseVrec(
        this.crypto.decryptVersion(
          identity,
          await this.operation(epoch, () => this.fetchObject(version.vrec)),
          this.key(epoch, keys, "meta"),
        ),
      ),
      stream = vrec.streams.find((s) => s.kind === 0)
    if (!stream) fail("VAULT_E_CATALOG_INVALID")
    const { dk, np } = this.crypto.unwrapDataKey(
        { ...identity, kind: 0 },
        unhex(stream.wdk, 144),
        this.key(epoch, keys, "wrap"),
      ),
      hash = this.crypto.createHasher()
    let length = 0
    const release = this.trackKeys(dk, np)
    try {
      for (let i = 0; i < stream.segments.length; i++) {
        this.checkEpoch(epoch)
        const ct = await this.operation(epoch, () =>
            this.fetchObject(stream.segments[i].id),
          ),
          plain = this.crypto.decryptSegment(
            {
              ...identity,
              kind: 0,
              length: stream.length,
              segmentSize: stream.segment_size,
            },
            i,
            ct,
            this.liveKey(epoch, dk),
            np,
          )
        try {
          this.checkEpoch(epoch)
          hash.update(plain)
          length += plain.length
          yield plain
        } finally {
          this.crypto.zero(plain)
        }
      }
      this.checkEpoch(epoch)
      if (length !== stream.length || hash.final() !== stream.plain_hash)
        fail("VAULT_E_AUTH_FAIL")
    } finally {
      hash.dispose()
      this.crypto.zero(dk, np)
      release()
    }
  }
  async exportFile(
    fileId: string,
    destination: string,
    versionId?: string,
  ): Promise<void> {
    this.assertUnlocked()
    const epoch = this.epoch,
      temp = destination + "." + this.crypto.id() + ".part"
    let output: Awaited<ReturnType<typeof open>> | undefined,
      published = false
    try {
      // A handle returned after cancellation still belongs to this operation.
      // Acquire it inside the finalizer, then validate the generation.
      output = await open(temp, "wx", 0o600)
      this.checkEpoch(epoch)
      for await (const bytes of this.readChunks(fileId, versionId))
        await this.operation(epoch, () => output!.writeFile(bytes))
      this.checkEpoch(epoch)
      await this.operation(epoch, () => output!.sync())
      await output.close()
      output = undefined
      this.checkEpoch(epoch)
      await this.operation(epoch, () => rename(temp, destination))
      published = true
    } finally {
      // Cleanup must work after Lock, including the post-open/post-close race.
      try {
        await output?.close()
      } finally {
        if (!published) await rm(temp, { force: true })
      }
    }
  }
  async exportBytes(
    fileId: string,
    versionId?: string,
    range?: { start: number; end: number },
  ): Promise<Uint8Array> {
    const { v, keys, epoch } = this.unlocked(),
      node = this.catalog!.nodes.find((n) => n.id === fileId)
    if (!node || node.kind !== "file") fail("VAULT_E_CATALOG_INVALID")
    const version = node.versions!.find(
      (x) => x.id === (versionId ?? node.current_version),
    )
    if (!version) fail("VAULT_E_CATALOG_INVALID")
    const id = { vaultId: v, fileId, versionId: version.id }
    // Finder reads a file 1 MiB at a time: keep its (encrypted, content-addressed) record.
    let cached = this.vrecCache.get(version.vrec)
    if (!cached) {
      cached = await this.operation(epoch, () => this.fetchObject(version.vrec))
      if (this.vrecCache.size >= 64) this.vrecCache.delete(this.vrecCache.keys().next().value!)
      this.vrecCache.set(version.vrec, cached)
    }
    const bytes = cached,
      vrec = parseVrec(
        this.crypto.decryptVersion(id, bytes, this.key(epoch, keys, "meta")),
      )
    const stream = vrec.streams.find((s) => s.kind === 0)
    if (!stream) fail("VAULT_E_CATALOG_INVALID")
    const start = range?.start ?? 0,
      end = range?.end ?? stream.length
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end < start ||
      end > stream.length
    )
      fail("VAULT_E_LENGTH_MISMATCH")
    const { dk, np } = this.crypto.unwrapDataKey(
      { ...id, kind: 0 },
      unhex(stream.wdk, 144),
      this.key(epoch, keys, "wrap"),
    )
    const plain: Uint8Array[] = []
    const release = this.trackKeys(dk, np)
    try {
      const first = Math.floor(start / stream.segment_size),
        last = end === start ? -1 : Math.floor((end - 1) / stream.segment_size)
      for (let i = first; i <= last; i++) {
        const seg = stream.segments[i]
        if (!seg) fail("VAULT_E_INCOMPLETE")
        let ct: Uint8Array
        try {
          ct = await this.operation(epoch, () => this.fetchObject(seg.id))
        } catch (e) {
          if ((e as { code?: string }).code === "VAULT_E_INCOMPLETE")
            fail("VAULT_E_INCOMPLETE")
          throw e
        }
        if (ct.length !== seg.ct_len) fail("VAULT_E_LENGTH_MISMATCH")
        const p = this.crypto.decryptSegment(
          {
            ...id,
            kind: 0,
            length: stream.length,
            segmentSize: stream.segment_size,
          },
          i,
          ct,
          this.liveKey(epoch, dk),
          np,
        )
        plain.push(p)
      }
      if (stream.length === 0 && !range) {
        const ct = await this.operation(epoch, () =>
          this.fetchObject(stream.segments[0].id),
        )
        this.crypto.decryptSegment(
          { ...id, kind: 0, length: 0, segmentSize: stream.segment_size },
          0,
          ct,
          this.liveKey(epoch, dk),
          np,
        )
      }
      this.checkEpoch(epoch)
      const joined = concat(...plain),
        result = joined.slice(
          start - first * stream.segment_size,
          end - first * stream.segment_size,
        )
      this.crypto.zero(joined)
      if (
        !range &&
        (result.length !== stream.length ||
          this.crypto.hash(result) !== stream.plain_hash)
      ) {
        this.crypto.zero(result)
        fail("VAULT_E_AUTH_FAIL")
      }
      return result
    } finally {
      this.crypto.zero(dk, np, ...plain)
      release()
    }
  }
  async verifyRecoveryKey(text: string): Promise<void> {
    const { v, vrk, epoch } = this.unlocked()
    const e = this.descriptor!.envelopes.filter(
      (e) => e.type === 2 && e.revoked_at === null,
    ).at(-1)
    if (!e) fail("VAULT_E_WRONG_KEY")
    const bytes = await this.operation(epoch, () =>
        this.transport.envelope(v, e.envelope_id),
      ),
      opened = this.crypto.openRecovery(
        bytes,
        text,
        v,
        this.descriptor!.vrk_check,
      )
    try {
      this.checkEpoch(epoch)
      if (!this.crypto.equal(opened, vrk)) fail("VAULT_E_WRONG_KEY")
    } finally {
      this.crypto.zero(opened)
    }
    await this.operation(epoch, () => this.transport.markRecoveryVerified(v))
    this.descriptor = parseDescriptor(
      await this.operation(epoch, () => this.transport.descriptor(v)),
      v,
    )
    await this.operation(epoch, () => this.persistDescriptor())
  }
  private async rewrap(bytes: Uint8Array, type: 1 | 2): Promise<void> {
    const { v, epoch } = this.unlockedForTrust()
    const old = this.descriptor!.envelopes.filter(
      (e) => e.type === type && e.revoked_at === null,
    ).at(-1)
    if (!old) fail("VAULT_E_INCOMPLETE")
    const id = hex(bytes.subarray(24, 40))
    await this.operation(epoch, () =>
      this.atomic(this.path(v, "envelopes", id + ".bin"), bytes),
    )
    await this.operation(epoch, () =>
      this.transport.putEnvelope(v, bytes, old.envelope_id),
    )
    await this.operation(epoch, () =>
      this.transport.revokeEnvelope(v, old.envelope_id),
    )
    await this.operation(epoch, () =>
      rm(this.path(v, "envelopes", old.envelope_id + ".bin"), {
        force: true,
      }),
    )
    this.descriptor = parseDescriptor(
      await this.operation(epoch, () => this.transport.descriptor(v)),
      v,
    )
    await this.operation(epoch, () => this.persistDescriptor())
  }
  async changePassword(password: string): Promise<void> {
    const { v, vrk, epoch } = this.unlocked()
    await this.operation(epoch, () =>
      this.rewrap(
        this.crypto.passwordEnvelope(
          v,
          vrk,
          password,
          this.options.kdfProfile ?? PRODUCTION_KDF,
        ),
        1,
      ),
    )
  }
  async rotateRecovery(): Promise<{
    recoveryKey: string
    olderBackupsRemainReadable: true
  }> {
    const { v, vrk, epoch } = this.unlocked(),
      rk = this.crypto.random(32)
    const release = this.trackKeys(rk)
    try {
      const recoveryKey = this.crypto.encodeRecovery(rk)
      await this.operation(epoch, () =>
        this.rewrap(this.crypto.recoveryEnvelope(v, vrk, rk), 2),
      )
      this.descriptor!.recovery_verified_at = null
      await this.operation(epoch, () => this.persistDescriptor())
      return { recoveryKey, olderBackupsRemainReadable: true }
    } finally {
      this.crypto.zero(rk)
      release()
    }
  }
  async importFile(
    path: string,
    input: {
      name?: string
      mime?: string
      parent?: string | null
      fileId?: string
      expectedVersion?: string
      resumeVersionId?: string
    } = {},
  ): Promise<{ fileId: string; versionId: string }> {
    const { epoch } = this.unlocked()
    const source = await fileUploadSource(path)
    try {
      this.checkEpoch(epoch)
      return await this.operation(epoch, () =>
        this.importSource(source, {
          ...input,
          name: input.name ?? basename(path),
        }),
      )
    } finally {
      await source.close()
    }
  }
  async importSource(
    source: UploadSource,
    input: {
      name: string
      mime?: string
      parent?: string | null
      fileId?: string
      expectedVersion?: string
      resumeVersionId?: string
      /** Called once the upload has a durable version id (pass it back as resumeVersionId). */
      onVersion?: (versionId: string) => void
    },
  ): Promise<{ fileId: string; versionId: string }> {
    const { v, keys, epoch } = this.unlocked(),
      fileId = input.fileId ?? this.crypto.id()
    const uploaded = await this.operation(epoch, () =>
      new VaultUploader({
        crypto: this.crypto,
        keys,
        transport: this.transport,
        profileDir: this.options.profileDir,
        vaultId: v,
        deviceId: this.options.deviceId,
        isUnlocked: () =>
          this.epoch === epoch && this.#keys !== null && !this.needsTrust,
      }).upload(source, {
        fileId,
        name: input.name,
        mime: input.mime,
        resumeVersionId: input.resumeVersionId,
        onVersion: input.onVersion,
      }),
    )
    this.checkEpoch(epoch)
    await this.operation(epoch, () =>
      this.serial(async () => {
        this.checkEpoch(epoch)
        const old = this.catalog!.nodes.find((n) => n.id === fileId),
          version: VersionInfo = {
            id: uploaded.versionId,
            size: uploaded.vrec.streams[0].length,
            created_at: uploaded.vrec.created_at,
            device_id: this.options.deviceId,
            vrec: uploaded.vrecId,
            ct_bytes: uploaded.ctBytes,
            conflict_of: null,
            source_changed: uploaded.vrec.source_changed_during_upload,
          }
        const ops: CatalogOp[] = old
          ? [{ op: "add_version", file: fileId, version }]
          : [
              {
                op: "upsert_node",
                node: {
                  id: fileId,
                  kind: "file",
                  parent: input.parent ?? null,
                  name: input.name.normalize("NFC"),
                  mime: uploaded.vrec.source.mime,
                  size: version.size,
                  current_version: version.id,
                  versions: [version],
                  created_at: version.created_at,
                  modified_at: version.created_at,
                  trashed_at: null,
                  trash_origin: null,
                },
              },
            ]
        await this.operation(epoch, () =>
          this.commit(ops, () => {
            if (
              input.expectedVersion !== undefined &&
              this.catalog!.nodes.find((n) => n.id === fileId)
                ?.current_version !== input.expectedVersion
            )
              fail("VAULT_E_CAS_CONFLICT")
          }),
        )
      }),
    )
    return { fileId, versionId: uploaded.versionId }
  }
  async rebuildSearchIndex(): Promise<void> {
    const { v, keys, epoch } = this.unlocked(),
      nodes = this.list(),
      map = new Map(nodes.map((n) => [n.id, n]))
    const entries: Array<{
      fileId: string
      name: string
      path: string
      mime: string
      modifiedAt: number
      text?: string
    }> = []
    for (const n of nodes) {
      if (n.kind !== "file" || n.trashed_at !== null) continue
      let path = n.name,
        parent = n.parent
      while (parent !== null) {
        const p = map.get(parent)!
        path = p.name + "/" + path
        parent = p.parent
      }
      const item = {
        fileId: n.id,
        name: n.name,
        path,
        mime: n.mime!,
        modifiedAt: n.modified_at,
      } as (typeof entries)[number]
      if (
        (n.mime?.startsWith("text/") || n.mime === "application/json") &&
        (n.size ?? 0) <= 8 * 1024 * 1024
      ) {
        const plain = await this.operation(epoch, () => this.exportBytes(n.id))
        try {
          item.text = new TextDecoder().decode(plain)
        } finally {
          this.crypto.zero(plain)
        }
      }
      entries.push(item)
    }
    this.checkEpoch(epoch)
    this.searchIndex = entries
    await this.operation(epoch, () =>
      this.atomic(
        this.path(v, "cache", "index.gvc"),
        this.crypto.encryptCache(
          v,
          this.crypto.id(),
          2,
          encodeJson(entries),
          this.key(epoch, keys, "index"),
        ),
      ),
    )
  }
  search(query: string): Array<{
    fileId: string
    name: string
    path: string
    mime: string
    modifiedAt: number
  }> {
    this.assertUnlocked()
    const q = query.normalize("NFC").toLocaleLowerCase()
    return (this.searchIndex ?? [])
      .filter((e) =>
        [e.name, e.path, e.mime, e.text ?? ""].some((t) =>
          t.toLocaleLowerCase().includes(q),
        ),
      )
      .map(({ text, ...rest }) => rest)
  }
  async setPreview(
    fileId: string,
    versionId: string,
    preview: Uint8Array,
  ): Promise<void> {
    if (preview.length > 1048576) fail("VAULT_E_TOO_LARGE")
    const { v, keys, epoch } = this.unlocked(),
      node = this.catalog!.nodes.find((n) => n.id === fileId),
      version = node?.versions?.find((x) => x.id === versionId)
    if (!version) fail("VAULT_E_CATALOG_INVALID")
    const identity = { vaultId: v, fileId, versionId },
      record = parseVrec(
        this.crypto.decryptVersion(
          identity,
          await this.operation(epoch, () => this.fetchObject(version.vrec)),
          this.key(epoch, keys, "meta"),
        ),
      ),
      dk = this.crypto.random(32),
      np = this.crypto.random(16)
    const release = this.trackKeys(dk, np)
    try {
      const ct = this.crypto.encryptSegment(
          {
            ...identity,
            kind: 1,
            length: preview.length,
            segmentSize: SEGMENT_SIZE,
          },
          0,
          preview,
          this.liveKey(epoch, dk),
          np,
        ),
        id = sha256(ct),
        stream = {
          kind: 1 as const,
          wdk: hex(
            this.crypto.wrapDataKey(
              { ...identity, kind: 1 },
              this.liveKey(epoch, dk),
              np,
              this.key(epoch, keys, "wrap"),
            ),
          ),
          segment_size: SEGMENT_SIZE,
          length: preview.length,
          plain_hash: this.crypto.hash(preview),
          segments: [{ id, ct_len: ct.length }],
        }
      record.streams = record.streams.filter((s) => s.kind !== 1)
      record.streams.push(stream)
      const session = await this.operation(epoch, () =>
        this.transport.beginUpload(v, {
          version_id: versionId,
          streams: record.streams.map((s) => ({
            kind: s.kind,
            segment_count: s.segments.length,
            ct_bytes: s.segments.reduce((n, x) => n + x.ct_len, 0),
          })),
        }),
      )
      await this.operation(epoch, () =>
        this.transport.putObject(v, session.session_id, id, ct, 1),
      )
      const bytes = this.crypto.encryptVersion(
          identity,
          encodeJson(record),
          this.key(epoch, keys, "meta"),
        ),
        vrec = sha256(bytes)
      await this.operation(epoch, () =>
        this.transport.putObject(v, session.session_id, vrec, bytes, 2),
      )
      await this.operation(epoch, () =>
        this.transport.publishVersion(v, {
          version_id: versionId,
          session_id: session.session_id,
          vrec,
          streams: record.streams.map((s) => ({
            kind: s.kind,
            segments: s.segments.map((x) => x.id),
          })),
        }),
      )
      this.checkEpoch(epoch)
      await this.operation(epoch, () =>
        this.serial(() =>
          this.commit([
            { op: "set_vrec", file: fileId, version: versionId, vrec },
          ]),
        ),
      )
      await this.operation(epoch, () =>
        this.atomic(
          this.path(v, "cache", "previews", versionId + "-1.gvc"),
          this.crypto.encryptCache(
            v,
            versionId,
            3,
            preview,
            this.key(epoch, keys, "cache"),
          ),
        ),
      )
    } finally {
      this.crypto.zero(dk, np)
      release()
    }
  }
  async preview(fileId: string, versionId: string): Promise<Uint8Array> {
    const { v, keys, epoch } = this.unlocked(),
      version = this.catalog!.nodes.find(
        (n) => n.id === fileId,
      )?.versions?.find((x) => x.id === versionId)
    if (!version) fail("VAULT_E_CATALOG_INVALID")
    const identity = { vaultId: v, fileId, versionId },
      record = parseVrec(
        this.crypto.decryptVersion(
          identity,
          await this.operation(epoch, () => this.fetchObject(version.vrec)),
          this.key(epoch, keys, "meta"),
        ),
      ),
      s = record.streams.find((s) => s.kind === 1)
    if (!s || s.length > 1048576) fail("VAULT_E_INCOMPLETE")
    const { dk, np } = this.crypto.unwrapDataKey(
      { ...identity, kind: 1 },
      unhex(s.wdk, 144),
      this.key(epoch, keys, "wrap"),
    )
    const release = this.trackKeys(dk, np)
    try {
      const plain = this.crypto.decryptSegment(
        { ...identity, kind: 1, length: s.length, segmentSize: s.segment_size },
        0,
        await this.operation(epoch, () => this.fetchObject(s.segments[0].id)),
        this.liveKey(epoch, dk),
        np,
      )
      this.checkEpoch(epoch)
      if (this.crypto.hash(plain) !== s.plain_hash) {
        this.crypto.zero(plain)
        fail("VAULT_E_AUTH_FAIL")
      }
      return plain
    } finally {
      this.crypto.zero(dk, np)
      release()
    }
  }
  async getQuota() {
    const { v } = this.unlocked()
    return this.transport.quota(v)
  }
  async setConvenienceUnlock(enabled: boolean): Promise<void> {
    const { v, vrk, epoch } = this.unlocked()
    if (!enabled) {
      await this.operation(epoch, () =>
        rm(this.path(v, "keychain-kek.bin"), { force: true }),
      )
      await this.operation(epoch, () =>
        rm(this.path(v, "convenience.bin"), { force: true }),
      )
      return
    }
    if (!isSafeStorageProtected(this.options.safeStorage))
      fail("VAULT_E_UNAVAILABLE")
    const kek = this.crypto.random(32)
    const release = this.trackKeys(kek)
    try {
      await this.operation(epoch, () =>
        this.atomic(
          this.path(v, "keychain-kek.bin"),
          this.options.safeStorage.encryptString(
            Buffer.from(kek).toString("base64"),
          ),
        ),
      )
      await this.operation(epoch, () =>
        this.atomic(
          this.path(v, "convenience.bin"),
          this.crypto.convenienceEnvelope(
            v,
            (this.checkEpoch(epoch), vrk),
            kek,
          ),
        ),
      )
      this.allowConvenience(v, epoch)
    } finally {
      this.crypto.zero(kek)
      release()
    }
  }
  async unlockConvenience(v: string): Promise<VaultClientStatus> {
    assertId(v)
    const attempt = this.epoch
    if (this.suspendedVaults.has(v)) fail("VAULT_E_LOCKED")
    let suspended = true
    try {
      suspended =
        JSON.parse(
          await readFile(this.path(v, "auto-unlock-suspended.json"), "utf8"),
        ).auto_unlock_suspended !== false
    } catch {}
    if (attempt !== this.epoch) fail("VAULT_E_LOCKED")
    if (suspended) fail("VAULT_E_LOCKED")
    if (!isSafeStorageProtected(this.options.safeStorage))
      fail("VAULT_E_UNAVAILABLE")
    this.lock({ keepAutoUnlock: true })
    const epoch = this.epoch,
      descriptor = await this.transport.descriptor(v)
    if (epoch !== this.epoch) fail("VAULT_E_LOCKED")
    const stored = await this.operation(epoch, () =>
      readFile(this.path(v, "keychain-kek.bin")),
    )
    if (epoch !== this.epoch) fail("VAULT_E_LOCKED")
    const kek = new Uint8Array(
      Buffer.from(this.options.safeStorage.decryptString(stored), "base64"),
    )
    const release = this.trackKeys(kek)
    try {
      const envelope = await this.operation(epoch, () =>
          readFile(this.path(v, "convenience.bin")),
        ),
        vrk = this.crypto.openConvenience(
          envelope,
          this.liveOperationKey(epoch, kek),
          v,
          descriptor.vrk_check,
        )
      if (epoch !== this.epoch) {
        this.crypto.zero(vrk)
        fail("VAULT_E_LOCKED")
      }
      this.install(vrk, descriptor)
      this.head = await this.operation(epoch, () => this.headStore(v).load())
      if (!this.head) {
        this.needsTrust = true
        return this.status()
      }
      await this.operation(epoch, () => this.refresh())
      return this.status()
    } catch (e) {
      if (epoch === this.epoch) this.lock({ keepAutoUnlock: true })
      throw e
    } finally {
      this.crypto.zero(kek)
      release()
    }
  }
  /** Convenience unlock is set up and not suspended (no secrets are read). */
  hasConvenienceUnlock(v: string): boolean {
    assertId(v)
    if (this.suspendedVaults.has(v)) return false
    if (!existsSync(this.path(v, "convenience.bin")) || !existsSync(this.path(v, "keychain-kek.bin"))) return false
    try {
      return JSON.parse(readFileSync(this.path(v, "auto-unlock-suspended.json"), "utf8")).auto_unlock_suspended === false
    } catch {
      return false
    }
  }
  /** Sign-out: forget the Keychain-protected key without needing the vault unlocked. */
  async forgetConvenienceUnlock(v: string): Promise<void> {
    assertId(v)
    this.suspendedVaults.add(v)
    await rm(this.path(v, "keychain-kek.bin"), { force: true })
    await rm(this.path(v, "convenience.bin"), { force: true })
    writeFileSync(this.path(v, "auto-unlock-suspended.json"), '{"auto_unlock_suspended":true}', { mode: 0o600 })
  }
  private validateBackupEnvelopes(
    v: string,
    backup: Pick<VaultBackup, "descriptor" | "envelopes">,
  ): void {
    const activeEnvelopes = backup.descriptor.envelopes.filter(
      (envelope) =>
        envelope.revoked_at === null && [1, 2].includes(envelope.type),
    )
    const suppliedEnvelopes = new Set<string>()
    if (
      activeEnvelopes.length !== 2 ||
      new Set(activeEnvelopes.map((envelope) => envelope.type)).size !== 2
    )
      fail("VAULT_E_INCOMPLETE")
    for (const bytes of backup.envelopes) {
      checkHeader(bytes, "GVE1", 160, [7])
      const id = hex(bytes.subarray(24, 40))
      if (
        bytes.length !== 160 ||
        hex(bytes.subarray(8, 24)) !== v ||
        !activeEnvelopes.some(
          (envelope) =>
            envelope.envelope_id === id && envelope.type === bytes[5],
        ) ||
        suppliedEnvelopes.has(id)
      )
        fail("VAULT_E_INCOMPLETE")
      suppliedEnvelopes.add(id)
    }
    if (suppliedEnvelopes.size !== activeEnvelopes.length)
      fail("VAULT_E_INCOMPLETE")
  }
  async backup(): Promise<VaultBackup> {
    const { v, keys, epoch } = this.unlocked()
    await this.operation(epoch, () => this.refresh())
    const head = structuredClone(this.head!)
    if (!this.transport.backup) fail("VAULT_E_UNAVAILABLE")
    const backup = await this.operation(epoch, () => this.transport.backup!(v))
    this.checkEpoch(epoch)
    if (
      backup.manifest.vault_id !== v ||
      backup.manifest.root_revision !== head.revision ||
      backup.manifest.head_hash !== head.head_hash
    )
      fail("VAULT_E_CAS_CONFLICT")
    parseDescriptor(backup.descriptor, v)
    this.validateBackupEnvelopes(v, backup)
    if (backup.roots.length !== head.revision + 1) fail("VAULT_E_CHAIN_BROKEN")
    let previous = ZERO_HASH
    for (let r = 0; r < backup.roots.length; r++) {
      const root = backup.roots[r],
        h = parseManifestHeader(root.header, "GVR1")
      if (h.vaultId !== v || h.revision !== r || h.prevHash !== previous)
        fail("VAULT_E_CHAIN_BROKEN")
      if (
        root.ct !== null &&
        (root.ct.length !== h.ctLength || sha256(root.ct) !== root.ct_sha256)
      )
        fail("VAULT_E_OBJECT_ID_MISMATCH")
      previous = rootHead(root)
    }
    if (previous !== head.head_hash) fail("VAULT_E_CHAIN_BROKEN")
    const objects = new Map(backup.objects.map((o) => [o.id, o]))
    if (objects.size !== backup.manifest.objects.length)
      fail("VAULT_E_OBJECT_ID_MISMATCH")
    for (const meta of backup.manifest.objects) {
      const object = objects.get(meta.id)
      if (
        !object ||
        object.kind !== meta.kind ||
        object.bytes.length !== meta.bytes ||
        sha256(object.bytes) !== meta.id
      )
        fail("VAULT_E_OBJECT_ID_MISMATCH")
    }
    for (const id of [this.rootBody!.snapshot.id, ...this.rootBody!.deltas])
      if (!objects.has(id)) fail("VAULT_E_INCOMPLETE")
    for (const node of this.catalog!.nodes)
      for (const version of node.versions ?? []) {
        const object = objects.get(version.vrec)
        if (!object) fail("VAULT_E_INCOMPLETE")
        const record = parseVrec(
          this.crypto.decryptVersion(
            { vaultId: v, fileId: node.id, versionId: version.id },
            object.bytes,
            this.key(epoch, keys, "meta"),
          ),
        )
        for (const stream of record.streams)
          for (const segment of stream.segments) {
            const bytes = objects.get(segment.id)?.bytes
            if (!bytes || bytes.length !== segment.ct_len)
              fail("VAULT_E_INCOMPLETE")
          }
      }
    this.checkEpoch(epoch)
    return backup
  }
  /** Bounded owner export: file object bodies never accumulate in the RPC or client. */
  async backupDirectory(destination: string): Promise<void> {
    const { v, keys, epoch } = this.unlocked()
    await this.operation(epoch, () => this.refresh())
    if (!this.transport.backupManifest) fail("VAULT_E_UNAVAILABLE")
    const backup = await this.operation(epoch, () =>
        this.transport.backupManifest!(v),
      ),
      head = this.head!
    parseDescriptor(backup.descriptor, v)
    this.validateBackupEnvelopes(v, backup)
    if (
      backup.manifest.vault_id !== v ||
      backup.manifest.root_revision !== head.revision ||
      backup.manifest.head_hash !== head.head_hash ||
      backup.descriptor.head_revision !== head.revision ||
      backup.descriptor.head_hash !== head.head_hash
    )
      fail("VAULT_E_CAS_CONFLICT")
    if (backup.roots.length !== head.revision + 1) fail("VAULT_E_CHAIN_BROKEN")
    let previous = ZERO_HASH
    for (let r = 0; r < backup.roots.length; r++) {
      const root = backup.roots[r],
        h = parseManifestHeader(root.header, "GVR1")
      if (h.vaultId !== v || h.revision !== r || h.prevHash !== previous)
        fail("VAULT_E_CHAIN_BROKEN")
      if (
        root.ct !== null &&
        (root.ct.length !== h.ctLength || sha256(root.ct) !== root.ct_sha256)
      )
        fail("VAULT_E_OBJECT_ID_MISMATCH")
      previous = rootHead(root)
    }
    if (previous !== head.head_hash) fail("VAULT_E_CHAIN_BROKEN")
    const inventory = new Map(backup.manifest.objects.map((o) => [o.id, o]))
    if (inventory.size !== backup.manifest.objects.length)
      fail("VAULT_E_OBJECT_ID_MISMATCH")
    for (const id of [
      this.rootBody!.snapshot.id,
      ...this.rootBody!.deltas,
      ...(this.rootBody!.index ? [this.rootBody!.index.vrec] : []),
    ])
      if (!inventory.has(id)) fail("VAULT_E_INCOMPLETE")
    const versions = new Map<
      string,
      Array<{ fileId: string; versionId: string }>
    >()
    for (const node of this.catalog!.nodes)
      for (const version of node.versions ?? []) {
        if (!inventory.has(version.vrec)) fail("VAULT_E_INCOMPLETE")
        const identities = versions.get(version.vrec) ?? []
        identities.push({ fileId: node.id, versionId: version.id })
        versions.set(version.vrec, identities)
      }
    const check = () => {
      this.checkEpoch(epoch)
      if (
        !Number.isSafeInteger(backup.lease_expires_at) ||
        this.now() >= backup.lease_expires_at
      )
        fail("VAULT_E_STAGING_EXPIRED")
    }
    const { writeVaultBackupStream } = await import("./recovery")
    await this.operation(epoch, () =>
      writeVaultBackupStream(
        backup,
        destination,
        async (meta) => {
          check()
          const bytes = await this.operation(epoch, () =>
            this.transport.object(v, meta.id),
          )
          if (bytes.length !== meta.bytes || sha256(bytes) !== meta.id)
            fail("VAULT_E_OBJECT_ID_MISMATCH")
          for (const identity of versions.get(meta.id) ?? []) {
            const record = parseVrec(
              this.crypto.decryptVersion(
                { vaultId: v, ...identity },
                bytes,
                this.key(epoch, keys, "meta"),
              ),
            )
            for (const stream of record.streams)
              for (const segment of stream.segments) {
                const stored = inventory.get(segment.id)
                if (
                  !stored ||
                  stored.bytes !== segment.ct_len ||
                  stored.kind !== 1
                )
                  fail("VAULT_E_INCOMPLETE")
              }
          }
          check()
          return bytes
        },
        check,
      ),
    )
  }
  /** Offline recovery has independent trusted heads and cannot replace a live selection. */
  async openRecoveryDirectory(
    source: string,
    recoveryKey: string,
    decision: { ownerConfirmed: boolean },
    onCreated?: (client: VaultClient) => void,
  ): Promise<VaultClient> {
    if (decision.ownerConfirmed !== true) fail("VAULT_E_UNVERIFIED_HEAD")
    const epoch = this.epoch
    const recovery = await VaultClient.create({
      ...this.options,
      profileDir: join(
        this.options.profileDir,
        "offline-recovery",
        this.crypto.id(),
      ),
    })
    try {
      if (epoch !== this.epoch) fail("VAULT_E_LOCKED")
      onCreated?.(recovery)
      await recovery.restoreBackupDirectory(source, recoveryKey, decision)
      if (epoch !== this.epoch) fail("VAULT_E_LOCKED")
      return recovery
    } catch (error) {
      recovery.lock()
      throw error
    }
  }
  async restoreBackupDirectory(
    source: string,
    recoveryKey: string,
    decision: { ownerConfirmed: boolean },
  ): Promise<void> {
    if (decision.ownerConfirmed !== true) fail("VAULT_E_UNVERIFIED_HEAD")
    const epoch = this.epoch
    const { openVaultBackup } = await import("./recovery"),
      backup = await openVaultBackup(source),
      original = this.transport
    if (epoch !== this.epoch) fail("VAULT_E_LOCKED")
    this.transport = backup.transport
    this.readOnly = true
    try {
      await this.unlockRecovery(backup.manifest.vault_id, recoveryKey)
      const proposed = await this.proposedHead()
      if (
        proposed.revision !== backup.manifest.root_revision ||
        proposed.headHash !== backup.manifest.head_hash
      )
        fail("VAULT_E_CHAIN_BROKEN")
      await this.acceptHead({ ...proposed, source: "recovery" })
    } catch (error) {
      this.transport = original
      this.readOnly = false
      this.lock()
      throw error
    }
  }
  async restoreBackup(
    backup: VaultBackup,
    recoveryKey: string,
    decision: { ownerConfirmed: boolean },
  ): Promise<void> {
    if (decision.ownerConfirmed !== true) fail("VAULT_E_UNVERIFIED_HEAD")
    const v = backup.manifest.vault_id
    if (
      v !== backup.descriptor.vault_id ||
      backup.manifest.root_revision !== backup.descriptor.head_revision ||
      backup.manifest.head_hash !== backup.descriptor.head_hash
    )
      fail("VAULT_E_BAD_HEADER")
    const objects = new Map(backup.objects.map((o) => [o.id, o]))
    if (objects.size !== backup.manifest.objects.length)
      fail("VAULT_E_OBJECT_ID_MISMATCH")
    for (const o of backup.manifest.objects) {
      const actual = objects.get(o.id)
      if (
        !actual ||
        actual.bytes.length !== o.bytes ||
        actual.kind !== o.kind ||
        sha256(actual.bytes) !== o.id
      )
        fail("VAULT_E_OBJECT_ID_MISMATCH")
    }
    const original = this.transport
    const unavailable = async (): Promise<never> => fail("VAULT_E_UNAVAILABLE")
    const offline: VaultTransport = {
      listVaults: async () => [backup.descriptor],
      descriptor: async () => backup.descriptor,
      envelope: async (_v, id) => {
        const e = backup.envelopes.find((e) => hex(e.subarray(24, 40)) === id)
        if (!e) fail("VAULT_E_INCOMPLETE")
        return e
      },
      root: async () => backup.roots.at(-1)!,
      roots: async (_v, from, to) => backup.roots.slice(from, to + 1),
      object: async (_v, id) => {
        const o = objects.get(id)
        if (!o) fail("VAULT_E_INCOMPLETE")
        return o.bytes
      },
      createVault: unavailable,
      putEnvelope: unavailable,
      revokeEnvelope: unavailable,
      markRecoveryVerified: unavailable,
      beginUpload: unavailable,
      putObject: unavailable,
      uploadStatus: unavailable,
      uploadObject: unavailable,
      abortUpload: unavailable,
      publishVersion: unavailable,
      putManifest: unavailable,
      version: unavailable,
      commitRoot: unavailable,
      quota: async () => ({
        used_bytes: backup.manifest.objects.reduce(
          (sum, o) => sum + o.bytes,
          0,
        ),
        staged_bytes: 0,
        object_count: backup.manifest.objects.length,
        limit_bytes: null,
      }),
    }
    this.transport = offline
    this.readOnly = true
    try {
      await this.unlockRecovery(v, recoveryKey)
      const proposed = await this.proposedHead()
      if (
        proposed.revision !== backup.manifest.root_revision ||
        proposed.headHash !== backup.manifest.head_hash
      )
        fail("VAULT_E_CHAIN_BROKEN")
      await this.acceptHead({ ...proposed, source: "recovery" })
    } catch (e) {
      this.transport = original
      this.readOnly = false
      this.lock()
      throw e
    }
  }
}
