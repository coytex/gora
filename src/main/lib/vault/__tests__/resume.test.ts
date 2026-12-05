import { beforeEach, afterEach, expect, it, vi } from "vitest"
import Database from "better-sqlite3"
import { mkdtempSync, readFileSync, rmSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { VaultCrypto, TEST_KDF } from "../crypto"
import { VaultUploader, type UploadSource } from "../upload"
import { SqliteVaultStore } from "../../../../server/vault/store"
import { ZERO_HASH } from "../../../../shared/vault/format"
let dir: string,
  db: Database.Database,
  c: VaultCrypto,
  transport: ReturnType<SqliteVaultStore["transport"]>,
  key: Uint8Array
const vaultId = "01".repeat(16),
  fileId = "02".repeat(16),
  deviceId = "04".repeat(16)
const plain = Uint8Array.from({ length: 5 * 1048576 }, (_, i) => i % 251)
let fingerprint = {
  size: plain.length,
  mtime_ns: "1",
  ctime_ns: "1",
  inode: "1",
  dev: "1",
}
const source: UploadSource = {
  fingerprint: async () => ({ ...fingerprint }),
  read: async (offset, length) => plain.slice(offset, offset + length),
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "gora-resume-"))
  db = new Database(join(dir, "db"))
  db.exec(readFileSync("drizzle/0043_personal_vault.sql", "utf8"))
  c = await VaultCrypto.create({ allowTestProfile: true })
  key = c.random(32)
  transport = new SqliteVaultStore({
    db,
    dataRoot: join(dir, "server"),
  }).transport(deviceId)
  await transport.createVault({
    vault_id: vaultId,
    created_at: 1,
    vrk_check: c.vrkCheck(vaultId, key),
    envelopes: [
      c.passwordEnvelope(vaultId, key, "pw", TEST_KDF),
      c.recoveryEnvelope(vaultId, key, c.random(32)),
    ],
    root: c.encryptManifest(
      "GVR1",
      vaultId,
      0,
      ZERO_HASH,
      new TextEncoder().encode("{}"),
      key,
    ),
    snapshot: c.encryptManifest(
      "GVM1",
      vaultId,
      0,
      ZERO_HASH,
      new TextEncoder().encode("{}"),
      key,
    ),
  })
  fingerprint = {
    size: plain.length,
    mtime_ns: "1",
    ctime_ns: "1",
    inode: "1",
    dev: "1",
  }
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})
function uploader(progress?: (n: number) => void) {
  return new VaultUploader({
    crypto: c,
    keys: c.keys(key),
    transport,
    profileDir: join(dir, "client"),
    vaultId,
    deviceId,
    isUnlocked: () => true,
    onProgress: progress,
  })
}
it("resumes immutable ciphertext after interruption without encrypting an index twice", async () => {
  const spy = vi.spyOn(c, "encryptSegment")
  let versionId = ""
  await expect(
    uploader((n) => {
      if (n === 2) throw new Error("interruption")
    }).upload(source, {
      fileId,
      name: "secret",
      onVersion: (id) => (versionId = id),
    }),
  ).rejects.toThrow("interruption")
  expect(spy).toHaveBeenCalledTimes(2)
  const complete = await uploader().upload(source, {
    fileId,
    name: "secret",
    resumeVersionId: versionId,
  })
  expect(complete.versionId).toBe(versionId)
  expect(spy).toHaveBeenCalledTimes(5)
  expect(complete.vrec.streams[0].plain_hash).toBe(c.hash(plain))
  expect(
    readdirSync(join(dir, "client", "vault", vaultId, "resume")),
  ).toHaveLength(0)
})
it("discards the entire stream if fingerprint changes or an encrypted segment vanishes", async () => {
  let versionId = ""
  await expect(
    uploader((n) => {
      if (n === 2) throw new Error("stop")
    }).upload(source, {
      fileId,
      name: "secret",
      onVersion: (id) => (versionId = id),
    }),
  ).rejects.toThrow()
  fingerprint = { ...fingerprint, mtime_ns: "2" }
  const complete = await uploader().upload(source, {
    fileId,
    name: "secret",
    resumeVersionId: versionId,
  })
  expect(complete.versionId).not.toBe(versionId)
})
it("retransmits spool into a replacement expired session without reencrypting", async () => {
  let versionId = ""
  const spy = vi.spyOn(c, "encryptSegment")
  await expect(
    uploader((n) => {
      if (n === 2) throw new Error("stop")
    }).upload(source, {
      fileId,
      name: "secret",
      onVersion: (id) => (versionId = id),
    }),
  ).rejects.toThrow()
  db.prepare("UPDATE vault_upload_sessions SET expires_at=0").run()
  const result = await uploader().upload(source, {
    fileId,
    name: "secret",
    resumeVersionId: versionId,
  })
  expect(result.versionId).toBe(versionId)
  expect(spy).toHaveBeenCalledTimes(5)
})
it("restarts with fresh keys when unsent spool bytes are lost", async () => {
  let versionId = "",
    uploaded = 0
  const interrupted = {
    ...transport,
    putObject: async (...args: Parameters<typeof transport.putObject>) => {
      if (++uploaded === 2) throw new Error("offline")
      return transport.putObject(...args)
    },
  }
  const first = new VaultUploader({
    crypto: c,
    keys: c.keys(key),
    transport: interrupted,
    profileDir: join(dir, "client"),
    vaultId,
    deviceId,
    isUnlocked: () => true,
  })
  await expect(
    first.upload(source, {
      fileId,
      name: "secret",
      onVersion: (id) => (versionId = id),
    }),
  ).rejects.toThrow("offline")
  rmSync(join(dir, "client", "vault", vaultId, "spool", versionId), {
    recursive: true,
    force: true,
  })
  const finished = await uploader().upload(source, {
    fileId,
    name: "secret",
    resumeVersionId: versionId,
  })
  expect(finished.versionId).not.toBe(versionId)
})
it("pauses at Lock and resumes from encrypted state without encrypting prior indices again", async () => {
  let unlocked = true,
    versionId = ""
  const spy = vi.spyOn(c, "encryptSegment"),
    first = new VaultUploader({
      crypto: c,
      keys: c.keys(key),
      transport,
      profileDir: join(dir, "client"),
      vaultId,
      deviceId,
      isUnlocked: () => unlocked,
      onProgress: (n) => {
        if (n === 2) unlocked = false
      },
    })
  await expect(
    first.upload(source, {
      fileId,
      name: "secret",
      onVersion: (id) => (versionId = id),
    }),
  ).rejects.toThrow("VAULT_E_LOCKED")
  unlocked = true
  await uploader().upload(source, {
    fileId,
    name: "secret",
    resumeVersionId: versionId,
  })
  expect(spy).toHaveBeenCalledTimes(5)
})
it("refuses concurrent writers attempting to resume the same stream", async () => {
  let release!: (value: typeof fingerprint) => void,
    firstRead = true
  const blocked: UploadSource = {
    fingerprint: () => {
      if (firstRead) {
        firstRead = false
        return new Promise((resolve) => (release = resolve))
      }
      return source.fingerprint()
    },
    read: source.read,
  }
  const first = uploader().upload(blocked, {
    fileId,
    name: "first",
    resumeVersionId: "07".repeat(16),
  })
  await Promise.resolve()
  await expect(
    uploader().upload(source, {
      fileId,
      name: "second",
      resumeVersionId: "07".repeat(16),
    }),
  ).rejects.toThrow("VAULT_E_RESUME_STATE_INVALID")
  release(fingerprint)
  await first
})
it("recovers a publication acknowledged by the server before a client crash without new encryption", async () => {
  let versionId = ""
  const spy = vi.spyOn(c, "encryptSegment"),
    uncertain = {
      ...transport,
      publishVersion: async (
        ...args: Parameters<typeof transport.publishVersion>
      ) => {
        await transport.publishVersion(...args)
        throw new Error("crash after publish")
      },
    }
  await expect(
    new VaultUploader({
      crypto: c,
      keys: c.keys(key),
      transport: uncertain,
      profileDir: join(dir, "client"),
      vaultId,
      deviceId,
      isUnlocked: () => true,
    }).upload(source, {
      fileId,
      name: "secret",
      onVersion: (id) => (versionId = id),
    }),
  ).rejects.toThrow("crash after publish")
  expect(spy).toHaveBeenCalledTimes(5)
  const result = await uploader().upload(source, {
    fileId,
    name: "secret",
    resumeVersionId: versionId,
  })
  expect(result.versionId).toBe(versionId)
  expect(spy).toHaveBeenCalledTimes(5)
})
