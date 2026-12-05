import { afterEach, beforeEach, describe, expect, it } from "vitest"
import Database from "better-sqlite3"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SqliteVaultStore } from "./store"
import { VaultCrypto, TEST_KDF } from "../../main/lib/vault/crypto"
import { sha256, ZERO_HASH, proofOf, rootHead } from "../../shared/vault/format"
const deviceId = "04".repeat(16),
  vaultId = "01".repeat(16),
  versionId = "03".repeat(16)
let dir: string,
  db: Database.Database,
  store: SqliteVaultStore,
  c: VaultCrypto,
  key: Uint8Array,
  root: Uint8Array
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "gora-vault-store-"))
  db = new Database(join(dir, "test.sqlite"))
  db.exec(readFileSync("drizzle/0043_personal_vault.sql", "utf8"))
  store = new SqliteVaultStore({ db, dataRoot: dir })
  c = await VaultCrypto.create({ allowTestProfile: true })
  key = c.random(32)
  const snapshot = c.encryptManifest(
    "GVM1",
    vaultId,
    0,
    ZERO_HASH,
    new TextEncoder().encode("{}"),
    key,
  )
  root = c.encryptManifest(
    "GVR1",
    vaultId,
    0,
    ZERO_HASH,
    new TextEncoder().encode("{}"),
    key,
  )
  await store.transport(deviceId).createVault({
    vault_id: vaultId,
    created_at: Date.now(),
    vrk_check: c.vrkCheck(vaultId, key),
    root,
    snapshot,
    envelopes: [
      c.passwordEnvelope(vaultId, key, "pw", TEST_KDF),
      c.recoveryEnvelope(vaultId, key, c.random(32)),
    ],
  })
})
afterEach(() => {
  db?.close()
  rmSync(dir, { recursive: true, force: true })
})
describe("ciphertext-only durable vault store", () => {
  it("returns a registered backup inventory without loading ciphertext object bodies", async () => {
    const snapshot = await store.transport(deviceId).backupManifest!(vaultId)
    expect(snapshot.manifest.root_revision).toBe(0)
    expect(snapshot.manifest.objects.length).toBeGreaterThan(0)
    expect("objects" in snapshot).toBe(false)
    expect(
      db
        .prepare("SELECT COUNT(*) n FROM vault_backup_sets WHERE vault_id=?")
        .get(vaultId),
    ).toEqual({ n: 1 })
    for (const object of snapshot.manifest.objects)
      expect(typeof object.bytes).toBe("number")
  })
  it("refuses missing staged objects and never exposes a partially published version", async () => {
    const t = store.transport(deviceId),
      s = await t.beginUpload(vaultId, {
        version_id: versionId,
        streams: [{ kind: 0, segment_count: 1, ct_bytes: 16 }],
      })
    const bytes = c.random(16),
      id = sha256(bytes),
      vrec = c.encryptVersion(
        { vaultId, fileId: "02".repeat(16), versionId },
        new TextEncoder().encode("{}"),
        key,
      )
    await t.putObject(vaultId, s.session_id, sha256(vrec), vrec, 2)
    await expect(
      t.publishVersion(vaultId, {
        version_id: versionId,
        session_id: s.session_id,
        vrec: sha256(vrec),
        streams: [{ kind: 0, segments: [id] }],
      }),
    ).rejects.toThrow("VAULT_E_STAGING_INCOMPLETE")
    await expect(t.object(vaultId, sha256(vrec))).rejects.toThrow(
      "VAULT_E_INCOMPLETE",
    )
    await t.putObject(vaultId, s.session_id, id, bytes, 1)
    await t.publishVersion(vaultId, {
      version_id: versionId,
      session_id: s.session_id,
      vrec: sha256(vrec),
      streams: [{ kind: 0, segments: [id] }],
    })
    expect(await t.object(vaultId, id)).toEqual(bytes)
    expect((await t.quota(vaultId)).staged_bytes).toBe(0)
  })
  it("checks ciphertext ids, quotas and session/device ownership", async () => {
    const t = store.transport(deviceId),
      s = await t.beginUpload(vaultId, {
        version_id: versionId,
        streams: [{ kind: 0, segment_count: 1, ct_bytes: 16 }],
      })
    await expect(
      t.putObject(vaultId, s.session_id, "00".repeat(32), c.random(16), 1),
    ).rejects.toThrow("VAULT_E_OBJECT_ID_MISMATCH")
    await expect(
      store.transport("05".repeat(16)).uploadStatus(vaultId, s.session_id),
    ).rejects.toThrow("VAULT_E_GRANT_MISMATCH")
    db.prepare("UPDATE vault SET quota_limit_bytes = 1 WHERE id = ?").run(
      vaultId,
    )
    await expect(
      t.putObject(vaultId, s.session_id, sha256(key), key, 1),
    ).rejects.toThrow("VAULT_E_QUOTA")
  })
  it("serializes simultaneous CAS commits and preserves the current root on failure", async () => {
    const t = store.transport(deviceId),
      next = c.encryptManifest(
        "GVR1",
        vaultId,
        1,
        rootHead(proofOf(root)),
        new TextEncoder().encode("{}"),
        key,
      )
    const input = {
      root: next,
      expected_revision: 0,
      refs: { add_versions: [], retire_versions: [], manifest_objects: [] },
    }
    const results = await Promise.all([
      t.commitRoot(vaultId, input),
      t.commitRoot(vaultId, input),
    ])
    expect(results.filter((r) => r.accepted)).toHaveLength(1)
    expect((await t.descriptor(vaultId)).head_revision).toBe(1)
    expect(await t.roots(vaultId, 0, 1)).toHaveLength(2)
  })
  it("does not store file identity/name/MIME/key fields in server tables", () => {
    for (const table of [
      "vault",
      "vault_versions",
      "vault_objects",
      "vault_roots",
      "vault_upload_sessions",
    ]) {
      const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
        name: string
      }>
      expect(
        cols
          .map((x) => x.name)
          .some((n) => /file_id|mime|password|(^|_)key($|_)/.test(n)),
      ).toBe(false)
    }
  })
})
it("repairs an interrupted publication before serving its objects", async () => {
  let crash = true
  store = new SqliteVaultStore({
    db,
    dataRoot: dir,
    afterPublishRename: () => {
      if (crash) {
        crash = false
        throw new Error("injected crash")
      }
    },
  })
  const t = store.transport(deviceId),
    ct = c.random(16),
    vrec = c.encryptVersion(
      { vaultId, fileId: "02".repeat(16), versionId },
      new TextEncoder().encode("{}"),
      key,
    ),
    s = await t.beginUpload(vaultId, {
      version_id: versionId,
      streams: [{ kind: 0, segment_count: 1, ct_bytes: 16 }],
    })
  await t.putObject(vaultId, s.session_id, sha256(ct), ct, 1)
  await t.putObject(vaultId, s.session_id, sha256(vrec), vrec, 2)
  await expect(
    t.publishVersion(vaultId, {
      version_id: versionId,
      session_id: s.session_id,
      vrec: sha256(vrec),
      streams: [{ kind: 0, segments: [sha256(ct)] }],
    }),
  ).rejects.toThrow("injected crash")
  await expect(t.object(vaultId, sha256(vrec))).rejects.toThrow(
    "VAULT_E_INCOMPLETE",
  )
  store = new SqliteVaultStore({ db, dataRoot: dir })
  expect(await store.transport(deviceId).object(vaultId, sha256(vrec))).toEqual(
    vrec,
  )
  expect(
    (await store.transport(deviceId).version(vaultId, versionId)).streams[0]
      .segments,
  ).toEqual([sha256(ct)])
})
it("writes a registered ciphertext-only filesystem backup and respects backup/lease GC retention", async () => {
  const receipt = store.backupToDirectory(vaultId)
  expect(receipt.rootRevision).toBe(0)
  expect(
    readFileSync(join(receipt.path, "backup-manifest.json"), "utf8"),
  ).toContain("head_hash")
  expect(
    db.prepare("SELECT path FROM vault_backup_sets WHERE id=?").get(receipt.id),
  ).toEqual({ path: receipt.path })
  db.prepare(
    "INSERT INTO vault_leases(id,vault_id,kind,holder,expires_at)VALUES('lease',?,'backup','test',?)",
  ).run(vaultId, Date.now() + 10000)
  expect(store.collectGarbage(vaultId)).toBe(0)
  store.retireBackup(vaultId, receipt.id)
  expect(
    (
      db
        .prepare("SELECT expires_at FROM vault_backup_sets WHERE id=?")
        .get(receipt.id) as { expires_at: number }
    ).expires_at,
  ).toBeGreaterThan(0)
})
it("discovers existing opaque vault descriptors without keys or duplicate creation", async () => {
  const all = await store.transport(deviceId).listVaults()
  expect(all.map((v) => v.vault_id)).toEqual([vaultId])
  expect(all[0].envelopes.map((e) => e.type).sort()).toEqual([1, 2])
  expect(JSON.stringify(all)).not.toContain("password")
})
it("retains retired versions for30days and while an older registered backup can reference them", async () => {
  const t = store.transport(deviceId),
    ct = c.random(16),
    vrec = c.encryptVersion(
      { vaultId, fileId: "02".repeat(16), versionId },
      new TextEncoder().encode("{}"),
      key,
    ),
    s = await t.beginUpload(vaultId, {
      version_id: versionId,
      streams: [{ kind: 0, segment_count: 1, ct_bytes: 16 }],
    })
  await t.putObject(vaultId, s.session_id, sha256(ct), ct, 1)
  await t.putObject(vaultId, s.session_id, sha256(vrec), vrec, 2)
  await t.publishVersion(vaultId, {
    version_id: versionId,
    session_id: s.session_id,
    vrec: sha256(vrec),
    streams: [{ kind: 0, segments: [sha256(ct)] }],
  })
  const root1 = c.encryptManifest(
    "GVR1",
    vaultId,
    1,
    rootHead(proofOf(root)),
    new TextEncoder().encode("{}"),
    key,
  )
  await t.commitRoot(vaultId, {
    root: root1,
    expected_revision: 0,
    refs: {
      add_versions: [versionId],
      retire_versions: [],
      manifest_objects: [],
    },
  })
  await t.backup!(vaultId)
  const root2 = c.encryptManifest(
    "GVR1",
    vaultId,
    2,
    rootHead(proofOf(root1)),
    new TextEncoder().encode("{}"),
    key,
  )
  await t.commitRoot(vaultId, {
    root: root2,
    expected_revision: 1,
    refs: {
      add_versions: [],
      retire_versions: [versionId],
      manifest_objects: [],
    },
  })
  expect(store.collectGarbage(vaultId)).toBe(0)
  db.prepare("UPDATE vault_versions SET created_at=0").run()
  db.prepare("UPDATE vault_roots SET committed_at=0").run()
  expect(store.collectGarbage(vaultId)).toBe(0)
  const backup = db.prepare("SELECT id FROM vault_backup_sets").get() as {
    id: string
  }
  store.retireBackup(vaultId, backup.id)
  expect(store.collectGarbage(vaultId)).toBe(2)
  await expect(t.object(vaultId, sha256(ct))).rejects.toThrow(
    "VAULT_E_INCOMPLETE",
  )
})
