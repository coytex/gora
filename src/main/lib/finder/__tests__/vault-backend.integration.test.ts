import { describe, expect, it } from "vitest"
import Database from "better-sqlite3"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"
import { VaultClient } from "../../vault/client"
import { TEST_KDF } from "../../vault/crypto"
import { SqliteVaultStore } from "../../../../server/vault/store"
import { createVaultFinderBackend } from "../vault-backend"

describe("Finder backend over the actual trusted vault client", () => {
  it("reads authenticated ranges, versions writes, hides trashed subtrees and stops on lock", async () => {
    const directory = await mkdtemp(join(tmpdir(), "gora-finder-vault-")), db = new Database(join(directory, "fixture.sqlite")), localKey = randomBytes(32)
    let client: VaultClient | undefined
    try {
      db.exec(await readFile("drizzle/0043_personal_vault.sql", "utf8"))
      const store = new SqliteVaultStore({ db, dataRoot: join(directory, "ciphertext") })
      client = await VaultClient.create({ transport: store.transport("01".repeat(16)), profileDir: join(directory, "client"), deviceId: "01".repeat(16), allowTestProfile: true, kdfProfile: TEST_KDF, safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString(value) { const nonce = randomBytes(12), cipher = createCipheriv("aes-256-gcm", localKey, nonce); return Buffer.concat([nonce, cipher.update(value), cipher.final(), cipher.getAuthTag()]) },
        decryptString(value) { const cipher = createDecipheriv("aes-256-gcm", localKey, value.subarray(0, 12)); cipher.setAuthTag(value.subarray(-16)); return Buffer.concat([cipher.update(value.subarray(12, -16)), cipher.final()]).toString() },
      } })
      await client.createVault("dummy fixture password")
      const parentId = await client.createFolder("folder"), backend = createVaultFinderBackend(client)
      const source = (text: string) => { const bytes = Buffer.from(text); return { fingerprint: async () => ({ size: bytes.length, mtime_ns: "1", ctime_ns: "1", inode: text, dev: "test" }), read: async (offset: number, length: number) => new Uint8Array(bytes.subarray(offset, offset + length)) } }
      await backend.upload({ fileId: null, parentId, name: "private.txt", source: source("client-local content"), expectedVersion: null })
      const entry = (await backend.list()).find((entry) => entry.kind === "file")!
      expect(Buffer.from(await backend.read(entry, { start: 7, end: 12 })).toString()).toBe("local")
      await backend.upload({ fileId: entry.id, parentId, name: entry.name, expectedVersion: entry.version!, source: source("changed") })
      await expect(backend.upload({ fileId: entry.id, parentId, name: entry.name, expectedVersion: entry.version!, source: source("stale") })).rejects.toMatchObject({ code: "VAULT_E_CAS_CONFLICT" })
      await client.trash(parentId)
      expect(await backend.list()).toEqual([])
      client.lock(); expect(backend.isUnlocked()).toBe(false)
      await expect(backend.read(entry)).rejects.toMatchObject({ code: "VAULT_E_LOCKED" })
    } finally { client?.lock(); db.close(); localKey.fill(0); await rm(directory, { recursive: true, force: true }) }
  })
})
