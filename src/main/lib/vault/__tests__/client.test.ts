import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import Database from "better-sqlite3"
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"
import * as fileIo from "node:fs/promises"
import { VaultClient } from "../client"
import { TEST_KDF, VaultCrypto } from "../crypto"
import { SqliteVaultStore } from "../../../../server/vault/store"
import type { SafeStorageLike } from "../../safe-storage"
import type { VaultTransport } from "../../../../shared/vault/types"
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>()
  return {
    ...actual,
    open: vi.fn(actual.open),
    readFile: vi.fn(actual.readFile),
  }
})
let dir: string,
  db: Database.Database,
  store: SqliteVaultStore,
  client: VaultClient,
  transport: VaultTransport,
  safeStorage: SafeStorageLike
const deviceId = "04".repeat(16),
  canary = "PRIVATE-CANARY-" + randomBytes(16).toString("hex")
beforeEach(async () => {
  vi.mocked(fileIo.open).mockImplementation(
    (
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      )
    ).open,
  )
  vi.mocked(fileIo.readFile).mockImplementation(
    (
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      )
    ).readFile,
  )
  dir = mkdtempSync(join(tmpdir(), "gora-vault-client-"))
  db = new Database(join(dir, "server.sqlite"))
  db.exec(readFileSync("drizzle/0043_personal_vault.sql", "utf8"))
  store = new SqliteVaultStore({ db, dataRoot: join(dir, "server") })
  transport = store.transport(deviceId)
  const key = randomBytes(32)
  safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const nonce = randomBytes(12),
        c = createCipheriv("aes-256-gcm", key, nonce)
      return Buffer.concat([nonce, c.update(value), c.final(), c.getAuthTag()])
    },
    decryptString(bytes) {
      const c = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12))
      c.setAuthTag(bytes.subarray(-16))
      return Buffer.concat([
        c.update(bytes.subarray(12, -16)),
        c.final(),
      ]).toString()
    },
  }
  client = await VaultClient.create({
    transport,
    profileDir: join(dir, "client"),
    safeStorage,
    deviceId,
    allowTestProfile: true,
    kdfProfile: TEST_KDF,
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  client?.lock()
  db?.close()
  rmSync(dir, { recursive: true, force: true })
})
describe("trusted local vault client", () => {
  it("removes the plaintext temporary export if lock occurs while closing it", async () => {
    await client.createVault("fixture password")
    const { fileId } = await client.importBytes({
      name: "private.txt",
      bytes: Buffer.from("fixture export"),
    })
    const destination = join(dir, "cancelled-export.txt"),
      originalOpen = (
        await vi.importActual<typeof import("node:fs/promises")>(
          "node:fs/promises",
        )
      ).open
    vi.spyOn(fileIo, "open").mockImplementation(async (...args) => {
      const handle = await originalOpen(...args)
      if (String(args[0]).startsWith(destination + ".")) {
        const close = handle.close.bind(handle)
        handle.close = async () => {
          client.lock()
          await close()
        }
      }
      return handle
    })
    await expect(client.exportFile(fileId, destination)).rejects.toThrow(
      "VAULT_E_LOCKED",
    )
    expect(
      readdirSync(dir).filter((name) =>
        name.startsWith("cancelled-export.txt"),
      ),
    ).toEqual([])
  })
  it("closes and removes a temporary export opened just as lock occurs", async () => {
    await client.createVault("fixture password")
    const { fileId } = await client.importBytes({
      name: "private.txt",
      bytes: Buffer.from("fixture export"),
    })
    const destination = join(dir, "opening-export.txt"),
      originalOpen = (
        await vi.importActual<typeof import("node:fs/promises")>(
          "node:fs/promises",
        )
      ).open
    let closed = false
    vi.spyOn(fileIo, "open").mockImplementation(async (...args) => {
      const handle = await originalOpen(...args)
      if (String(args[0]).startsWith(destination + ".")) {
        const close = handle.close.bind(handle)
        handle.close = async () => {
          closed = true
          await close()
        }
        client.lock()
      }
      return handle
    })
    await expect(client.exportFile(fileId, destination)).rejects.toThrow(
      "VAULT_E_LOCKED",
    )
    expect(closed).toBe(true)
    expect(
      readdirSync(dir).filter((name) => name.startsWith("opening-export.txt")),
    ).toEqual([])
  })
  it("keeps buffered backup recovery read only instead of retaining live mutations", async () => {
    const { vaultId, recoveryKey } =
      await client.createVault("fixture password")
    const backup = await client.backup(),
      before = await transport.root(vaultId)
    await client.restoreBackup(backup, recoveryKey, { ownerConfirmed: true })
    await expect(client.createFolder("offline-only")).rejects.toThrow(
      "VAULT_E_UNAVAILABLE",
    )
    expect((await transport.root(vaultId)).head_hash).toBe(before.head_hash)
  })
  it("streams an independently recoverable backup without the whole-vault transport", async () => {
    const { recoveryKey } = await client.createVault("fixture password")
    const { fileId } = await client.importBytes({
      name: "streamed.txt",
      bytes: Buffer.from("streamed recovery fixture"),
    })
    transport.backup = async () => {
      throw new Error("whole-vault buffering is forbidden")
    }
    const destination = join(dir, "streamed-backup")
    await client.backupDirectory(destination)
    const recovery = await client.openRecoveryDirectory(
      destination,
      recoveryKey,
      { ownerConfirmed: true },
    )
    try {
      expect(recovery.status().readOnly).toBe(true)
      expect(Buffer.from(await recovery.exportBytes(fileId)).toString()).toBe(
        "streamed recovery fixture",
      )
      await expect(recovery.createFolder("not-a-live-write")).rejects.toThrow(
        "VAULT_E_UNAVAILABLE",
      )
      expect(client.status().state).toBe("unlocked")
    } finally {
      recovery.lock()
    }
  })
  it("does not start a new recovery unlock after Lock interrupts directory discovery", async () => {
    const { recoveryKey } = await client.createVault("fixture password"),
      destination = join(dir, "cancelled-backup")
    await client.backupDirectory(destination)
    const actualReadFile = (
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      )
    ).readFile
    vi.mocked(fileIo.readFile).mockImplementation(async (...args: any[]) => {
      const bytes = await (actualReadFile as any)(...args)
      if (String(args[0]) === join(destination, "backup-manifest.json"))
        client.lock()
      return bytes
    })
    await expect(
      client.restoreBackupDirectory(destination, recoveryKey, {
        ownerConfirmed: true,
      }),
    ).rejects.toThrow("VAULT_E_LOCKED")
    expect(client.status().state).toBe("locked")
  })
  it("never publishes an incomplete backup when its recovery envelope is missing", async () => {
    await client.createVault("fixture password")
    const inventory = transport.backupManifest!.bind(transport)
    transport.backupManifest = async (vault) => {
      const snapshot = await inventory(vault)
      snapshot.envelopes = snapshot.envelopes.filter((bytes) => bytes[5] !== 2)
      return snapshot
    }
    const destination = join(dir, "missing-recovery")
    await expect(client.backupDirectory(destination)).rejects.toThrow(
      "VAULT_E_INCOMPLETE",
    )
  })
  it("never publishes a backup manifest if a streamed object fails verification", async () => {
    const { vaultId } = await client.createVault("fixture password")
    await client.importBytes({
      name: "streamed.txt",
      bytes: Buffer.from("fixture body"),
    })
    const segment = db
      .prepare(
        "SELECT object_id FROM vault_objects WHERE vault_id=? AND kind=1",
      )
      .get(vaultId) as { object_id: string }
    const object = transport.object.bind(transport)
    transport.object = async (vault, id) => {
      const bytes = await object(vault, id)
      if (id === segment.object_id) bytes[0] ^= 1
      return bytes
    }
    const destination = join(dir, "rejected-backup")
    await expect(client.backupDirectory(destination)).rejects.toThrow(
      "VAULT_E_OBJECT_ID_MISMATCH",
    )
    expect(readdirSync(destination)).not.toContain("backup-manifest.json")
  })
  it("leaves a nonempty owner backup destination unchanged", async () => {
    await client.createVault("fixture password")
    const destination = join(dir, "nonempty-backup")
    await fileIo.mkdir(destination)
    await fileIo.writeFile(join(destination, "owner-file.txt"), "keep me")
    await expect(client.backupDirectory(destination)).rejects.toThrow(
      "VAULT_E_CAS_CONFLICT",
    )
    expect(readdirSync(destination)).toEqual(["owner-file.txt"])
    expect(readFileSync(join(destination, "owner-file.txt"), "utf8")).toBe(
      "keep me",
    )
  })
  it("imports, verifies ranges, keeps versions, folders/trash and never persists plaintext", async () => {
    const { vaultId, recoveryKey } = await client.createVault("first password")
    await client.verifyRecoveryKey(recoveryKey)
    const folder = await client.createFolder(canary)
    const bytes = new TextEncoder().encode(canary.repeat(40000))
    const { fileId, versionId } = await client.importBytes({
      name: canary + ".txt",
      mime: "text/" + canary,
      bytes,
      parent: folder,
    })
    expect(
      await client.exportBytes(fileId, versionId, {
        start: 1048570,
        end: 1048590,
      }),
    ).toEqual(bytes.slice(1048570, 1048590))
    const second = await client.importBytes({
      name: canary + ".txt",
      bytes: new TextEncoder().encode("new version"),
      fileId,
      expectedVersion: versionId,
    })
    expect(second.versionId).not.toBe(versionId)
    expect(await client.exportBytes(fileId, versionId)).toEqual(bytes)
    await client.trash(fileId)
    expect(
      client.list().find((n) => n.id === fileId)?.trashed_at,
    ).not.toBeNull()
    await client.restore(fileId)
    await client.setCurrentVersion(fileId, versionId)
    expect(await client.exportBytes(fileId)).toEqual(bytes)
    client.lock()
    await expect(client.exportBytes(fileId)).rejects.toThrow("VAULT_E_LOCKED")
    function scan(path: string) {
      for (const name of readdirSync(path)) {
        const p = join(path, name)
        if (statSync(p).isDirectory()) scan(p)
        else expect(readFileSync(p).includes(Buffer.from(canary))).toBe(false)
      }
    }
    scan(dir)
    await client.unlockPassword(vaultId, "first password")
    expect(client.status().needsHeadTrust).toBe(false)
    expect(await client.exportBytes(fileId)).toEqual(bytes)
  }, 20000)
  it("requires owner head acceptance on a clean client, verifies recovery and rewraps without changing data", async () => {
    const { vaultId, recoveryKey } = await client.createVault("pw")
    const file = await client.importBytes({
      name: "private.txt",
      bytes: new TextEncoder().encode("content"),
    })
    const before = await transport.quota(vaultId)
    await client.changePassword("new pw")
    expect((await transport.quota(vaultId)).used_bytes).toBe(before.used_bytes)
    const clean = await VaultClient.create({
      transport,
      profileDir: join(dir, "clean"),
      safeStorage,
      deviceId: "05".repeat(16),
      allowTestProfile: true,
      kdfProfile: TEST_KDF,
    })
    await clean.unlockRecovery(vaultId, recoveryKey)
    expect(clean.status().needsHeadTrust).toBe(true)
    await expect(clean.exportBytes(file.fileId)).rejects.toThrow(
      "VAULT_E_UNVERIFIED_HEAD",
    )
    const proposed = await clean.proposedHead()
    await clean.acceptHead({ ...proposed, source: "owner-accepted" })
    expect(await clean.exportBytes(file.fileId)).toEqual(
      new TextEncoder().encode("content"),
    )
    clean.lock()
    await expect(clean.unlockPassword(vaultId, "pw")).rejects.toThrow(
      "VAULT_E_WRONG_KEY",
    )
    await clean.unlockPassword(vaultId, "new pw")
    clean.lock()
  })
  it("rejects replay and fork without advancing the trusted local head", async () => {
    const { vaultId } = await client.createVault("pw")
    const old = await transport.root(vaultId)
    await client.createFolder("later")
    const head = client.status().head
    const bad = { ...transport, root: async () => old }
    client.setTransport(bad)
    await expect(client.refresh()).rejects.toThrow("VAULT_E_ROLLBACK")
    expect(client.status().head).toEqual(head)
  })
  it("rebases concurrent file edits retaining both versions with a conflict marker", async () => {
    const { vaultId } = await client.createVault("pw")
    const base = await client.importBytes({
      name: "same",
      bytes: new Uint8Array([1]),
    })
    const second = await VaultClient.create({
      transport: store.transport("05".repeat(16)),
      profileDir: join(dir, "second"),
      safeStorage,
      deviceId: "05".repeat(16),
      allowTestProfile: true,
      kdfProfile: TEST_KDF,
    })
    await second.unlockPassword(vaultId, "pw")
    await second.acceptHead({
      ...(await second.proposedHead()),
      source: "owner-accepted",
    })
    await Promise.all([
      client.importBytes({
        name: "same",
        fileId: base.fileId,
        bytes: new Uint8Array([2]),
      }),
      second.importBytes({
        name: "same",
        fileId: base.fileId,
        bytes: new Uint8Array([3]),
      }),
    ])
    await client.refresh()
    const node = client.list().find((n) => n.id === base.fileId)!
    expect(node.versions).toHaveLength(3)
    expect(node.versions!.filter((v) => v.conflict_of !== null)).toHaveLength(1)
    second.lock()
  })
  it("restores an owner-confirmed ciphertext backup on a clean client", async () => {
    const { vaultId, recoveryKey } = await client.createVault("pw")
    const file = await client.importBytes({
      name: "restore",
      bytes: new Uint8Array([4, 5, 6]),
    })
    const backup = await transport.backup!(vaultId)
    const clean = await VaultClient.create({
      transport,
      profileDir: join(dir, "backup-restore"),
      safeStorage,
      deviceId: "06".repeat(16),
      allowTestProfile: true,
      kdfProfile: TEST_KDF,
    })
    await clean.restoreBackup(backup, recoveryKey, { ownerConfirmed: true })
    expect(await clean.exportBytes(file.fileId)).toEqual(
      new Uint8Array([4, 5, 6]),
    )
    clean.lock()
  })
})

it("locks all keys if creation persistence fails and never completes an unlock after explicit lock", async () => {
  const created = await client.createVault("pw")
  client.lock()
  let release!: (
    value: Awaited<ReturnType<VaultTransport["descriptor"]>>,
  ) => void
  const delayed = {
    ...transport,
    descriptor: () =>
      new Promise<Awaited<ReturnType<VaultTransport["descriptor"]>>>(
        (resolve) => (release = resolve),
      ),
  }
  client.setTransport(delayed)
  const pending = client.unlockPassword(created.vaultId, "pw")
  await Promise.resolve()
  client.lock()
  release(await transport.descriptor(created.vaultId))
  await expect(pending).rejects.toThrow("VAULT_E_LOCKED")
  expect(client.status().state).toBe("locked")
})
it("encrypts previews and extracted search index and clears them on lock", async () => {
  await client.createVault("pw")
  const file = await client.importBytes({
    name: canary,
    bytes: new TextEncoder().encode("searchneedle " + canary),
    mime: "text/plain",
  })
  await client.setPreview(
    file.fileId,
    file.versionId,
    new TextEncoder().encode("preview " + canary),
  )
  expect(
    new TextDecoder().decode(await client.preview(file.fileId, file.versionId)),
  ).toBe("preview " + canary)
  await client.rebuildSearchIndex()
  expect(client.search("searchneedle")).toHaveLength(1)
  client.lock()
  expect(() => client.search("searchneedle")).toThrow("VAULT_E_LOCKED")
  function scan(p: string) {
    for (const name of readdirSync(p)) {
      const path = join(p, name)
      if (statSync(path).isDirectory()) scan(path)
      else expect(readFileSync(path).includes(Buffer.from(canary))).toBe(false)
    }
  }
  scan(dir)
})
it("never lets convenience unlock undo an explicit Lock", async () => {
  const { vaultId } = await client.createVault("pw")
  await client.setConvenienceUnlock(true)
  client.lock()
  await expect(client.unlockConvenience(vaultId)).rejects.toThrow(
    "VAULT_E_LOCKED",
  )
  await client.unlockPassword(vaultId, "pw")
  expect(client.status().state).toBe("unlocked")
})
it("keeps auto-unlock across everyday locks until sign-out", async () => {
  const { vaultId } = await client.createVault("pw")
  await client.setConvenienceUnlock(true)
  expect(client.hasConvenienceUnlock(vaultId)).toBe(true)
  client.lock({ keepAutoUnlock: true })
  await client.unlockConvenience(vaultId)
  expect(client.status().state).toBe("unlocked")
  // Convenience unlock does not suspend itself: the next launch opens again.
  client.lock({ keepAutoUnlock: true })
  expect(client.hasConvenienceUnlock(vaultId)).toBe(true)
  await client.unlockConvenience(vaultId)
  client.lock({ keepAutoUnlock: true })
  await client.forgetConvenienceUnlock(vaultId)
  expect(client.hasConvenienceUnlock(vaultId)).toBe(false)
  await expect(client.unlockConvenience(vaultId)).rejects.toThrow("VAULT_E_LOCKED")
})
it("exports verified plaintext only to an owner-selected destination and round-trips the ciphertext backup directory", async () => {
  const { vaultId, recoveryKey } = await client.createVault("pw"),
    bytes = new TextEncoder().encode(canary),
    file = await client.importBytes({ name: "export", bytes })
  await client.exportFile(file.fileId, join(dir, "owner-export.txt"))
  expect(readFileSync(join(dir, "owner-export.txt"))).toEqual(
    Buffer.from(bytes),
  )
  const { writeVaultBackup, readVaultBackup } = await import("../recovery")
  await writeVaultBackup(await client.backup(), join(dir, "owner-backup"))
  const backup = await readVaultBackup(join(dir, "owner-backup"))
  const clean = await VaultClient.create({
    transport,
    profileDir: join(dir, "offline"),
    safeStorage,
    deviceId: "06".repeat(16),
    allowTestProfile: true,
    kdfProfile: TEST_KDF,
  })
  await clean.restoreBackup(backup, recoveryKey, { ownerConfirmed: true })
  expect(await clean.exportBytes(file.fileId)).toEqual(bytes)
  clean.lock()
})
it("binds paired head freshness to the trusted channel transcript", async () => {
  const { vaultId } = await client.createVault("pw"),
    transcript = randomBytes(32),
    confirmation = client.pairingConfirmation(transcript),
    second = await VaultClient.create({
      transport,
      profileDir: join(dir, "paired"),
      safeStorage,
      deviceId: "05".repeat(16),
      allowTestProfile: true,
      kdfProfile: TEST_KDF,
    })
  await second.unlockPassword(vaultId, "pw")
  await expect(
    second.acceptPairedHead(confirmation, randomBytes(32)),
  ).rejects.toThrow("VAULT_E_AUTH_FAIL")
  await second.acceptPairedHead(confirmation, transcript)
  expect(second.status().needsHeadTrust).toBe(false)
  second.lock()
})
it("keeps trusted head unchanged on forked ciphertext and broken chain proofs", async () => {
  const { vaultId } = await client.createVault("pw")
  await client.createFolder("later")
  const head = client.status().head,
    current = await transport.root(vaultId),
    ct = current.ct!.slice()
  ct[0] ^= 1
  const { sha256 } = await import("../../../../shared/vault/format")
  client.setTransport({
    ...transport,
    root: async () => ({ ...current, ct, ct_sha256: sha256(ct) }),
  })
  await expect(client.refresh()).rejects.toThrow("VAULT_E_FORK")
  expect(client.status().head).toEqual(head)
  client.setTransport({
    ...transport,
    roots: async (...args) => {
      const proofs = await transport.roots(...args)
      proofs[1].header[32] ^= 1
      return proofs
    },
  })
  await expect(client.refresh()).rejects.toThrow("VAULT_E_CHAIN_BROKEN")
  expect(client.status().head).toEqual(head)
})
it("recovers directly from an immutable backup directory using bounded ciphertext reads", async () => {
  const { recoveryKey } = await client.createVault("pw"),
    file = await client.importBytes({
      name: "bounded",
      bytes: new Uint8Array([9, 8, 7]),
    })
  const { writeVaultBackup } = await import("../recovery")
  await writeVaultBackup(await client.backup(), join(dir, "bounded-backup"))
  const clean = await VaultClient.create({
    transport,
    profileDir: join(dir, "bounded-restore"),
    safeStorage,
    deviceId: "07".repeat(16),
    allowTestProfile: true,
    kdfProfile: TEST_KDF,
  })
  await clean.restoreBackupDirectory(join(dir, "bounded-backup"), recoveryKey, {
    ownerConfirmed: true,
  })
  expect(await clean.exportBytes(file.fileId)).toEqual(
    new Uint8Array([9, 8, 7]),
  )
  await expect(clean.createFolder("offline mutation")).rejects.toThrow(
    "VAULT_E_UNAVAILABLE",
  )
  clean.lock()
})
it("keeps locking synchronous and fail-closed even if the lock-state observer throws", async () => {
  const events: string[] = []
  const observed = await VaultClient.create({
    transport,
    profileDir: join(dir, "observed"),
    safeStorage,
    deviceId: "08".repeat(16),
    allowTestProfile: true,
    kdfProfile: TEST_KDF,
    onLockStateChange: (state) => {
      events.push(state)
      throw new Error("observer failure")
    },
  })
  await observed.createVault("pw")
  expect(observed.status().state).toBe("unlocked")
  expect(() => observed.lock()).not.toThrow()
  expect(observed.status().state).toBe("locked")
  expect(events).toContain("unlocked")
  expect(events.at(-1)).toBe("locked")
  await expect(observed.exportBytes("00".repeat(16))).rejects.toThrow(
    "VAULT_E_LOCKED",
  )
})
it("keeps pending encrypted catalog operations across an offline commit failure and retries them after unlock", async () => {
  const { vaultId } = await client.createVault("pw")
  client.setTransport({
    ...transport,
    commitRoot: async () => {
      throw new Error("offline")
    },
  })
  await expect(client.createFolder(canary)).rejects.toThrow("offline")
  expect(client.status().pendingChanges).toBe(true)
  client.lock()
  client.setTransport(transport)
  await client.unlockPassword(vaultId, "pw")
  expect(client.status().pendingChanges).toBe(true)
  await client.retryPending()
  expect(client.list().some((n) => n.name === canary)).toBe(true)
  expect(client.status().pendingChanges).toBe(false)
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}
it.each(["import", "source", "preview", "manifest"] as const)(
  "aborts %s after a pending transport stage is resumed following Lock",
  async (mode) => {
    await client.createVault("pw")
    const file =
      mode === "preview"
        ? await client.importBytes({
            name: "preview",
            bytes: new Uint8Array([1]),
          })
        : null
    const paused = deferred<void>(),
      resume = deferred<void>()
    let vrecUploads = 0,
      rootCommits = 0
    client.setTransport({
      ...transport,
      putObject: async (...args) => {
        if (args[4] === 2) vrecUploads++
        if (mode !== "manifest" && args[4] === 1) {
          paused.resolve()
          await resume.promise
        }
        return transport.putObject(...args)
      },
      putManifest: async (...args) => {
        if (mode === "manifest") {
          paused.resolve()
          await resume.promise
        }
        return transport.putManifest(...args)
      },
      commitRoot: async (...args) => {
        rootCommits++
        return transport.commitRoot(...args)
      },
    })
    const wrap = vi.spyOn(VaultCrypto.prototype, "wrapDataKey"),
      vrec = vi.spyOn(VaultCrypto.prototype, "encryptVersion"),
      manifest = vi.spyOn(VaultCrypto.prototype, "encryptManifest")
    const pending =
      mode === "import"
        ? client.importBytes({ name: "pause", bytes: new Uint8Array([1]) })
        : mode === "source"
          ? client.importSource(
              {
                fingerprint: async () => ({
                  size: 1,
                  mtime_ns: "1",
                  ctime_ns: "1",
                  inode: "1",
                  dev: "1",
                }),
                read: async () => new Uint8Array([1]),
              },
              { name: "pause" },
            )
          : mode === "preview"
            ? client.setPreview(
                file!.fileId,
                file!.versionId,
                new Uint8Array([2]),
              )
            : client.createFolder("pause")
    await paused.promise
    const counts = [
      wrap.mock.calls.length,
      vrec.mock.calls.length,
      manifest.mock.calls.length,
      vrecUploads,
      rootCommits,
    ]
    client.lock()
    resume.resolve()
    await expect(pending).rejects.toThrow("VAULT_E_LOCKED")
    expect([
      wrap.mock.calls.length,
      vrec.mock.calls.length,
      manifest.mock.calls.length,
      vrecUploads,
      rootCommits,
    ]).toEqual(counts)
    expect(client.status().state).toBe("locked")
  },
)
it("keeps persistent convenience suspension after Lock races the final password-unlock persistence", async () => {
  const { vaultId } = await client.createVault("pw")
  await client.setConvenienceUnlock(true)
  client.lock()
  const paused = deferred<void>(),
    resume = deferred<void>()
  type AtomicOwner = { atomic(path: string, bytes: Uint8Array): Promise<void> }
  const owner = client as unknown as AtomicOwner,
    original = owner.atomic.bind(client)
  vi.spyOn(owner, "atomic").mockImplementation(async (path, bytes) => {
    if (
      path.endsWith("auto-unlock-suspended.json") &&
      new TextDecoder().decode(bytes).includes("false")
    ) {
      paused.resolve()
      await resume.promise
    }
    return original(path, bytes)
  })
  const pending = client.unlockPassword(vaultId, "pw")
  const outcome = await Promise.race([
    paused.promise.then(() => "paused" as const),
    pending.then(() => "complete" as const),
  ])
  client.lock()
  if (outcome === "paused") {
    resume.resolve()
    await expect(pending).rejects.toThrow("VAULT_E_LOCKED")
  }
  expect(
    JSON.parse(
      readFileSync(
        join(dir, "client", "vault", vaultId, "auto-unlock-suspended.json"),
        "utf8",
      ),
    ).auto_unlock_suspended,
  ).toBe(true)
  expect(client.status().state).toBe("locked")
})
it("cancels queued mutations from an earlier key generation even after a fresh owner unlock", async () => {
  const { vaultId } = await client.createVault("pw"),
    paused = deferred<void>(),
    resume = deferred<void>()
  client.setTransport({
    ...transport,
    putManifest: async (...args) => {
      paused.resolve()
      await resume.promise
      return transport.putManifest(...args)
    },
  })
  const first = client.createFolder("first")
  await paused.promise
  const queued = client.createFolder("queued")
  client.lock()
  await client.unlockPassword(vaultId, "pw")
  resume.resolve()
  await expect(first).rejects.toThrow("VAULT_E_LOCKED")
  await expect(queued).rejects.toThrow("VAULT_E_LOCKED")
  expect(client.list().some((n) => n.name === "queued")).toBe(false)
})
it("streams a large source with segment uploads in flight and hashes in one pass", async () => {
  // 300 segments: beyond the 255-segment spool window, so a refetch-based hash would hit the server.
  const size = 300 * 1024 * 1024 + 12345
  let inFlight = 0, peak = 0, refetched = 0
  // The fake server's latency is a gate, not a clock: every segment upload is
  // held until a second one is in flight beside it (proving the uploader
  // overlaps uploads), then the gate opens and uploads complete at once. No
  // wall-clock assumption, so machine load cannot change the outcome.
  const held: Array<() => void> = []
  let gateOpen = false
  const twoInFlight = deferred<void>()
  const slow = new Proxy(transport, {
    get(target, key) {
      const value = (target as never)[key] as (...args: unknown[]) => unknown
      if (key === "putObject") return async (...args: unknown[]) => {
        inFlight++; peak = Math.max(peak, inFlight)
        if (!gateOpen) {
          await new Promise<void>((resolve) => {
            held.push(resolve)
            if (held.length >= 2) twoInFlight.resolve()
          })
        }
        try { return await value.apply(target, args) } finally { inFlight-- }
      }
      if (key === "uploadObject") return (...args: unknown[]) => { refetched++; return value.apply(target, args) }
      return typeof value === "function" ? value.bind(target) : value
    },
  })
  const big = await VaultClient.create({ transport: slow, profileDir: join(dir, "client-big"), safeStorage, deviceId, allowTestProfile: true, kdfProfile: TEST_KDF })
  await big.createVault("pw")
  const byteAt = (offset: number) => (offset * 31 + 7) & 0xff
  const source = {
    fingerprint: async () => ({ size, mtime_ns: "1", ctime_ns: "1", inode: "1", dev: "1" }),
    read: async (offset: number, length: number) => { const out = new Uint8Array(length); for (let i = 0; i < length; i++) out[i] = byteAt(offset + i); return out },
  }
  const importing = big.importSource(source, { name: "large.bin" })
  // A serial uploader never gets a second upload in flight: fail with a reason instead of hanging.
  let regression: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    twoInFlight.promise,
    new Promise<never>((_, reject) => { regression = setTimeout(() => reject(new Error("the uploader never had two segment uploads in flight")), 60_000) }),
  ]).finally(() => clearTimeout(regression))
  gateOpen = true
  for (const resolve of held.splice(0)) resolve()
  const { fileId } = await importing
  expect(peak).toBeGreaterThan(1)
  expect(peak).toBeLessThanOrEqual(4)
  expect(refetched).toBe(0)
  // A full export re-verifies the stored plaintext hash.
  const tail = await big.exportBytes(fileId, undefined, { start: size - 4096, end: size })
  expect(Array.from(tail.subarray(0, 4))).toEqual([0, 1, 2, 3].map((i) => byteAt(size - 4096 + i)))
  const node = big.list().find((n) => n.id === fileId)!
  expect(node.size).toBe(size)
  big.lock()
}, 240_000)
