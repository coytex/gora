import { createHash, generateKeyPairSync } from "node:crypto"
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  exportEd25519PublicKey,
  generateEd25519KeyPair,
} from "../../../../shared/executor-protocol"
import { installRuntime } from "../../../runtime"
import { createNodeSecretStore } from "../../../runtime/node/secrets"
import { createTestRuntime, createTestSecretStore } from "../../../runtime/testing"
import { ExecutorStoreError, deriveExecutorId } from "../identity"
import { GrantStore } from "../grant-store"
import { PairingStore, pairingFingerprint, type PairingServerHello } from "../pairing-store"

describe("Mac executor identity-only pairing", () => {
  let root: string
  let now: number
  let secrets: ReturnType<typeof createNodeSecretStore>
  let store: PairingStore
  let signing: ReturnType<typeof generateEd25519KeyPair>

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "gora-executor-pairing-"))
    now = 1_800_000_000_000
    secrets = createNodeSecretStore({ dataDir: join(root, "secrets") })
    installRuntime(createTestRuntime({ profileRoot: root, secrets }))
    store = new PairingStore({ now: () => now })
    signing = generateEd25519KeyPair()
  })

  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  async function hello(overrides: Partial<PairingServerHello> = {}): Promise<PairingServerHello> {
    const identity = await store.loadOrCreateIdentity()
    const serverSigningPublicKey = exportEd25519PublicKey(signing.publicKey)
    const profileId = overrides.profileId ?? "profile-owner"
    const fingerprint = createHash("sha256")
      .update(Buffer.from(serverSigningPublicKey, "base64url"))
      .update(Buffer.from(identity.signingPublicKey, "base64url"))
      .update(profileId, "utf8").digest("base64url").slice(0, 12)
    return {
      serverId: deriveExecutorId(serverSigningPublicKey, "srv-"), profileId,
      serverSigningPublicKey,
      serverAgreementPublicKey: generateKeyPairSync("x25519").publicKey.export({ format: "jwk" }).x!,
      pairingId: "pair-owner", fingerprint,
      ...overrides,
    }
  }

  async function pair() {
    const serverHello = await hello()
    const pending = await store.beginPairing(serverHello)
    const paired = await store.confirmPairing(pending.token)
    return { paired, serverHello, pending }
  }

  async function storedJson() {
    return JSON.parse(secrets.decryptString(await readFile(store.filePath))) as Record<string, unknown>
  }

  it("pins raw-key UTF-8 fingerprint encoding to a fixed vector", () => {
    expect(pairingFingerprint(
      "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE",
      "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI", "profile-владелец",
    )).toBe("WJUf_eC9UHwq")
  })

  it("begin returns the locally verified fingerprint and no pairing before owner confirmation", async () => {
    expect(await store.getPairing()).toBeNull()
    const serverHello = await hello()
    const pending = await store.beginPairing(serverHello)
    expect(pending.fingerprint).toBe(serverHello.fingerprint)
    expect(pending.token).toMatch(/^[A-Za-z0-9_-]{43}$/u)
    expect(await store.getPairing()).toBeNull()
    await expect(readFile(store.filePath)).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("persists only when the trusted owner-confirmation method consumes the token, once", async () => {
    const pending = await store.beginPairing(await hello())
    expect(await store.getPairing()).toBeNull()
    const paired = await store.confirmPairing(pending.token)
    expect(paired.pairedAt).toBe(now)
    await expect(store.confirmPairing(pending.token)).rejects.toMatchObject({ code: "INVALID_CONFIRMATION" })
  })

  it("persists only the exact identity schema and creates ZERO grants", async () => {
    const grants = new GrantStore({ autoStartTimers: false })
    const approve = vi.spyOn(GrantStore.prototype, "approve")
    try {
      const { paired, serverHello } = await pair()
      expect(paired).toEqual({
        version: 1, ...serverHello, label: serverHello.serverId, pairedAt: now, revokedAt: null,
      })
      expect(Object.keys(await storedJson()).sort()).toEqual([
        "version", "pairingId", "serverId", "profileId", "serverSigningPublicKey",
        "serverAgreementPublicKey", "fingerprint", "label", "pairedAt", "revokedAt",
      ].sort())
      expect(approve).not.toHaveBeenCalled()
      expect(grants.getStatus("any-grant")).toEqual({ ok: false, code: "NO_GRANT" })
      expect(grants.listTombstones()).toEqual([])
    } finally { approve.mockRestore(); grants.close() }
  })

  it("uses runtime defaults and restores the same pairing after restart", async () => {
    const { paired } = await pair()
    expect(store.filePath).toBe(join(root, "data/mac-executor/pairing.bin"))
    const restarted = new PairingStore()
    expect(await restarted.getPairing()).toEqual(paired)
    expect(Object.isFrozen(await restarted.getPairing())).toBe(true)
  })

  it("accepts fully injected paths and SecretStore", async () => {
    store = new PairingStore({ filePath: join(root, "isolated/pair.bin"), secrets, now: () => now })
    const { paired } = await pair()
    const restarted = new PairingStore({ filePath: store.filePath, secrets })
    expect(await restarted.getPairing()).toEqual(paired)
    expect((await stat(store.filePath)).mode & 0o777).toBe(0o600)
    expect(await readdir(join(root, "isolated"))).toEqual(expect.arrayContaining(["identity.bin", "pair.bin"]))
  })

  it("encrypts pairing fields, writes 0600, and leaves no temporary files", async () => {
    const { paired } = await pair()
    const ciphertext = await readFile(store.filePath)
    for (const value of [paired.serverId, paired.profileId, paired.serverSigningPublicKey, paired.fingerprint]) {
      expect(ciphertext.includes(Buffer.from(value))).toBe(false)
    }
    expect((await stat(store.filePath)).mode & 0o777).toBe(0o600)
    expect((await readdir(join(root, "data/mac-executor"))).filter((name) => name.endsWith(".tmp"))).toEqual([])
  })

  it.each(["capabilities", "capability", "grants", "grant", "scopes"])("rejects a server response carrying %s", async (field) => {
    const serverHello = await hello()
    await expect(store.beginPairing({ ...serverHello, [field]: [] })).rejects.toMatchObject({ code: "INVALID_PAIRING" })
    expect(await store.getPairing()).toBeNull()
  })

  it.each(["serverId", "fingerprint", "serverSigningPublicKey", "serverAgreementPublicKey"] as const)("rejects invalid %s without replacing a pairing", async (field) => {
    const { paired } = await pair()
    const serverHello = await hello()
    await expect(store.beginPairing({ ...serverHello, [field]: "wrong" })).rejects.toBeInstanceOf(ExecutorStoreError)
    expect(await store.getPairing()).toEqual(paired)
  })

  it("binds the fingerprint to the profile and this Mac", async () => {
    const serverHello = await hello()
    await expect(store.beginPairing({ ...serverHello, profileId: "another-profile" })).rejects.toMatchObject({ code: "INVALID_PAIRING" })
    const other = new PairingStore({ filePath: join(root, "other/pairing.bin"), secrets })
    await other.loadOrCreateIdentity()
    await expect(other.beginPairing(serverHello)).rejects.toMatchObject({ code: "INVALID_PAIRING" })
  })

  it("replaces the single pairing only after a fresh confirmation", async () => {
    const { paired } = await pair()
    const replacement = await hello({ pairingId: "pair-next", profileId: "profile-next", label: "My server" })
    const pending = await store.beginPairing(replacement)
    expect(await store.getPairing()).toEqual(paired)
    now += 1
    expect(await store.confirmPairing(pending.token)).toMatchObject({ profileId: "profile-next", pairingId: "pair-next", label: "My server", pairedAt: now })
  })

  it("rejects unknown, replaced, expired, restarted, and foreign-store confirmation tokens", async () => {
    const serverHello = await hello()
    const first = await store.beginPairing(serverHello)
    const second = await store.beginPairing(serverHello)
    await expect(store.confirmPairing(first.token)).rejects.toMatchObject({ code: "INVALID_CONFIRMATION" })
    await expect(store.confirmPairing("unknown")).rejects.toMatchObject({ code: "INVALID_CONFIRMATION" })
    const restarted = new PairingStore({ now: () => now })
    await expect(restarted.confirmPairing(second.token)).rejects.toMatchObject({ code: "INVALID_CONFIRMATION" })
    now += 5 * 60_000
    await expect(store.confirmPairing(second.token)).rejects.toMatchObject({ code: "INVALID_CONFIRMATION" })
    expect(await store.getPairing()).toBeNull()
  })

  it("never overwrites authenticated ciphertext that cannot be decrypted", async () => {
    await pair()
    const corrupted = await readFile(store.filePath)
    corrupted[corrupted.length - 1] ^= 1
    await writeFile(store.filePath, corrupted)
    await expect(store.getPairing()).rejects.toMatchObject({ code: "DECRYPT_FAILED" })
    await expect(store.beginPairing(await hello())).rejects.toMatchObject({ code: "DECRYPT_FAILED" })
    expect(await readFile(store.filePath)).toEqual(corrupted)
  })

  it.each(["capabilities", "grants", "scope"])("rejects a decrypted pairing record containing %s", async (field) => {
    await pair()
    const invalid = { ...await storedJson(), [field]: ["terminal"] }
    await writeFile(store.filePath, secrets.encryptString(JSON.stringify(invalid)))
    await expect(store.getPairing()).rejects.toMatchObject({ code: "INVALID_STATE" })
  })

  it("rejects encrypted JSON null rather than treating it as an absent pairing", async () => {
    await store.loadOrCreateIdentity()
    await writeFile(store.filePath, secrets.encryptString("null"))
    await expect(store.getPairing()).rejects.toMatchObject({ code: "INVALID_STATE" })
    await expect(store.beginPairing(await hello())).rejects.toMatchObject({ code: "INVALID_STATE" })
  })

  it.each(["label", "pairingId"])("rejects malformed Unicode in stored %s with a typed error", async (field) => {
    await pair()
    const malformed = { ...await storedJson(), [field]: "\ud800" }
    const ciphertext = secrets.encryptString(JSON.stringify(malformed))
    await writeFile(store.filePath, ciphertext)
    await expect(store.getPairing()).rejects.toMatchObject({ code: "INVALID_STATE" })
    expect(await readFile(store.filePath)).toEqual(ciphertext)
  })

  it("rejects a pairing copied from another Mac even when the store decrypts it", async () => {
    await pair()
    const other = new PairingStore({ filePath: join(root, "other/pairing.bin"), secrets })
    await other.loadOrCreateIdentity()
    await writeFile(other.filePath, await readFile(store.filePath))
    await expect(other.getPairing()).rejects.toMatchObject({ code: "INVALID_STATE" })
  })

  it("fails closed if identity is missing, never generating keys over a pairing", async () => {
    await pair()
    await rm(join(root, "data/mac-executor/identity.bin"))
    await expect(store.getPairing()).rejects.toMatchObject({ code: "IDENTITY_MISSING" })
    await expect(store.loadOrCreateIdentity()).rejects.toMatchObject({ code: "IDENTITY_MISSING" })
    await expect(readFile(join(root, "data/mac-executor/identity.bin"))).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("rejects a pending confirmation after another instance changes the pairing", async () => {
    const serverHello = await hello()
    const pending = await store.beginPairing(serverHello)
    const other = new PairingStore({ now: () => now })
    const competing = await other.beginPairing({ ...serverHello, pairingId: "competing" })
    await other.confirmPairing(competing.token)
    await expect(store.confirmPairing(pending.token)).rejects.toMatchObject({ code: "INVALID_CONFIRMATION" })
    expect(await store.getPairing()).toMatchObject({ pairingId: "competing" })
  })

  it("preserves the old pairing on encryption failure and does not reuse its confirmation token", async () => {
    const { paired } = await pair()
    const pending = await store.beginPairing(await hello({ pairingId: "next" }))
    const ciphertext = await readFile(store.filePath)
    const encrypt = vi.spyOn(secrets, "encryptString").mockImplementationOnce(() => { throw new Error("SECRET") })
    await expect(store.confirmPairing(pending.token)).rejects.toBeInstanceOf(ExecutorStoreError)
    encrypt.mockRestore()
    expect(await readFile(store.filePath)).toEqual(ciphertext)
    expect(await store.getPairing()).toEqual(paired)
    await expect(store.confirmPairing(pending.token)).rejects.toMatchObject({ code: "INVALID_CONFIRMATION" })
  })

  it("unpairs without key rotation by default and wipes keys only when requested", async () => {
    const identity = await store.loadOrCreateIdentity()
    await pair()
    const pending = await store.beginPairing(await hello())
    await store.unpair()
    expect(await store.getPairing()).toBeNull()
    expect((await store.loadOrCreateIdentity()).deviceId).toBe(identity.deviceId)
    await expect(store.confirmPairing(pending.token)).rejects.toMatchObject({ code: "INVALID_CONFIRMATION" })
    await store.unpair({ wipeKeys: true })
    await expect(readFile(join(root, "data/mac-executor/identity.bin"))).rejects.toMatchObject({ code: "ENOENT" })
    expect((await store.loadOrCreateIdentity()).deviceId).not.toBe(identity.deviceId)
  })

  it("cancels a beginPairing still in flight when the owner unpairs", async () => {
    const serverHello = await hello()
    const beginning = expect(store.beginPairing(serverHello)).rejects.toMatchObject({ code: "INVALID_CONFIRMATION" })
    await store.unpair()
    await beginning
    expect(await store.getPairing()).toBeNull()
  })

  it("can explicitly remove corrupt pairing and identity files to recover", async () => {
    await pair()
    await writeFile(store.filePath, "corrupt")
    await writeFile(join(root, "data/mac-executor/identity.bin"), "corrupt")
    await store.unpair({ wipeKeys: true })
    expect(await store.getPairing()).toBeNull()
    await expect(store.loadOrCreateIdentity()).resolves.toHaveProperty("deviceId")
    await store.unpair({ wipeKeys: true })
  })

  it("refuses unprotected runtime secret storage", async () => {
    const unsafe = new PairingStore({ filePath: join(root, "unsafe/pair.bin"), secrets: createTestSecretStore() })
    await expect(unsafe.loadOrCreateIdentity()).rejects.toMatchObject({ code: "STORAGE_UNAVAILABLE" })
  })

  it("reports only the persisted server/profile/key for a session check and creates no authority", async () => {
    const identity = await store.loadOrCreateIdentity()
    const { paired } = await pair()
    const current = await store.assertPaired()
    expect(current.pairing).toEqual(paired)
    expect(current.identity.deviceId).toBe(identity.deviceId)
    expect(Object.keys(current).sort()).toEqual(["identity", "pairing"])
    expect(await storedJson()).not.toHaveProperty("grants")
  })

  it("refuses a session check before pairing and after unpair", async () => {
    await expect(store.assertPaired()).rejects.toMatchObject({ code: "NOT_PAIRED" })
    await pair()
    await store.unpair()
    await expect(store.assertPaired()).rejects.toMatchObject({ code: "NOT_PAIRED" })
  })

  it("invalidates pending confirmations after an identical unpair/re-pair", async () => {
    const { paired, serverHello } = await pair()
    const pending = await store.beginPairing(serverHello)
    const other = new PairingStore({
      now: () => now, identityFilePath: join(root, "data/mac-executor/../mac-executor/identity.bin"),
    })
    await other.unpair()
    await expect(store.assertPaired()).rejects.toMatchObject({ code: "NOT_PAIRED" })
    const replacement = await other.beginPairing(serverHello)
    await other.confirmPairing(replacement.token)
    expect(await other.getPairing()).toEqual(paired)
    expect((await store.assertPaired()).pairing).toEqual(paired)
    await expect(store.confirmPairing(pending.token)).rejects.toMatchObject({ code: "INVALID_CONFIRMATION" })
  })

  it("shares revocation state through symlinked parent directories", async () => {
    const real = join(root, "real")
    const alias = join(root, "alias")
    await mkdir(real)
    await symlink(real, alias, "dir")
    store = new PairingStore({ filePath: join(real, "pairing.bin"), secrets, now: () => now })
    await store.loadOrCreateIdentity()
    const { serverHello } = await pair()
    const pending = await store.beginPairing(serverHello)
    const other = new PairingStore({ filePath: join(alias, "pairing.bin"), secrets, now: () => now })
    await other.unpair()
    await expect(store.assertPaired()).rejects.toMatchObject({ code: "NOT_PAIRED" })
    const replacement = await other.beginPairing(serverHello)
    await other.confirmPairing(replacement.token)
    await expect(store.confirmPairing(pending.token)).rejects.toMatchObject({ code: "INVALID_CONFIRMATION" })
  })

  it("shares revocation state for case aliases on a case-insensitive volume", async ({ skip }) => {
    await store.loadOrCreateIdentity()
    const alias = join(root, "data/mac-executor/IDENTITY.BIN")
    try { await stat(alias) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return skip()
      throw error
    }
    const { serverHello } = await pair()
    const pending = await store.beginPairing(serverHello)
    const other = new PairingStore({ identityFilePath: alias, secrets, now: () => now })
    await other.unpair()
    await expect(store.assertPaired()).rejects.toMatchObject({ code: "NOT_PAIRED" })
    const replacement = await other.beginPairing(serverHello)
    await other.confirmPairing(replacement.token)
    await expect(store.confirmPairing(pending.token)).rejects.toMatchObject({ code: "INVALID_CONFIRMATION" })
  })
})
