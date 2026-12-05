import { afterEach, describe, expect, it, vi } from "vitest"
import Database from "better-sqlite3"
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"
import { VaultClient } from "../../vault/client"
import { TEST_KDF } from "../../vault/crypto"
import { SqliteVaultStore } from "../../../../server/vault/store"
import {
  createVaultOwnerController,
  type VaultOwnerNative,
} from "../controller"

const cleanups: Array<() => Promise<void>> = []
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
)
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "gora-owner-test-")),
    db = new Database(join(dir, "test.sqlite")),
    key = randomBytes(32)
  db.exec(await readFile("drizzle/0043_personal_vault.sql", "utf8"))
  const transport = new SqliteVaultStore({
    db,
    dataRoot: join(dir, "ciphertext"),
  }).transport("01".repeat(16))
  const client = await VaultClient.create({
    transport,
    profileDir: join(dir, "client"),
    deviceId: "01".repeat(16),
    allowTestProfile: true,
    kdfProfile: TEST_KDF,
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString(value) {
        const nonce = randomBytes(12),
          cipher = createCipheriv("aes-256-gcm", key, nonce)
        return Buffer.concat([
          nonce,
          cipher.update(value),
          cipher.final(),
          cipher.getAuthTag(),
        ])
      },
      decryptString(value) {
        const cipher = createDecipheriv(
          "aes-256-gcm",
          key,
          value.subarray(0, 12),
        )
        cipher.setAuthTag(value.subarray(-16))
        return Buffer.concat([
          cipher.update(value.subarray(12, -16)),
          cipher.final(),
        ]).toString()
      },
    },
  })
  cleanups.push(async () => {
    client.lock()
    db.close()
    key.fill(0)
    await rm(dir, { recursive: true, force: true })
  })
  let broadCheck: (() => Promise<boolean>) | undefined
  let paths: string[] = [],
    destination: string | null = null,
    backupSource: string | null = null
  let broad = false,
    busy = false,
    now = Date.now(),
    recovery = "",
    secretRequests = 0,
    confirms = true,
    duringConfirm: (() => Promise<void>) | undefined
  const staged: string[] = [],
    revoked: string[] = []
  const native: VaultOwnerNative = {
    secret: async (purpose) => {
      secretRequests++
      return ["recover", "verify-recovery", "backup-restore"].includes(purpose)
        ? recovery
        : "fixture password long enough"
    },
    confirm: async () => {
      await duringConfirm?.()
      return confirms
    },
    recovery: async (value) => {
      recovery = value
      return value
    },
    openFiles: async () => paths,
    saveFile: async () => destination,
    openBackup: async () => backupSource,
  }
  const privateVolume = {
    status: async () => ({
      state: busy ? "busy" : "unmounted",
      safeForBroadControl: !busy,
      pendingRequests: 0,
      cacheNotice: "OS applications retain plaintext",
    }),
    prepareForLock: async () => {
      if (busy) throw new Error("BUSY")
      return { safeForBroadControl: true }
    },
  }
  const trusted = {
    requestId: "request-1",
    serverId: "server-1",
    profileId: "profile-1",
    taskId: "task-1",
    runId: "run-1",
    providerId: "codex",
    agentLineage: ["owner", "child"],
    recipient: "Codex via server-1",
    expiresAt: now + 600_000,
  }
  const controller = createVaultOwnerController({
    getClient: async () => client,
    getRuntimeIdentity: () => ({
      serverId: "server-1",
      profileId: "profile-1",
      vaultId: client.status().vaultId,
    }),
    getBroadGrant: () => (broadCheck ? broadCheck() : broad),
    getPrivateVolume: () => privateVolume as any,
    native,
    now: () => now,
    disclosure: {
      resolveRequest: async (id) => {
        if (id !== trusted.requestId) throw new Error("Unknown trusted request")
        return structuredClone(trusted)
      },
      stage: async (input) => {
        for (const file of input.files) {
          let plain = ""
          for await (const chunk of file.readChunks())
            plain += Buffer.from(chunk).toString()
          staged.push(plain)
        }
        return { receiptId: "receipt-1" }
      },
      revoke: async (id) => {
        revoked.push(id)
      },
    },
  })
  cleanups.push(() => controller.dispose())
  return {
    controller,
    client,
    transport,
    dir,
    trusted,
    staged,
    revoked,
    onBroadCheck: (fn?: () => Promise<boolean>) => {
      broadCheck = fn
    },
    setPaths: (value: string[]) => {
      paths = value
    },
    setDestination: (value: string | null) => {
      destination = value
    },
    setBackupSource: (value: string | null) => {
      backupSource = value
    },
    recovery: () => recovery,
    secretRequests: () => secretRequests,
    setBroad: (v: boolean) => {
      broad = v
    },
    setBusy: (v: boolean) => {
      busy = v
    },
    advance: (v: number) => {
      now += v
    },
    decline: () => {
      confirms = false
    },
    onConfirm: (fn: () => Promise<void>) => {
      duringConfirm = fn
    },
  }
}

describe("trusted vault owner controller", () => {
  it("opens an older backup in a separate read-only client without changing live selection", async () => {
    const f = await fixture()
    await f.controller.command({ action: "create" })
    await f.client.createFolder("in backup")
    const selected = f.client.status().vaultId!,
      backup = join(f.dir, "streamed-owner-backup")
    f.setDestination(backup)
    const buffered = vi
      .spyOn(f.client, "backup")
      .mockRejectedValue(new Error("whole-vault buffering is forbidden"))
    await f.controller.command({ action: "backup-export" })
    await f.client.createFolder("live only")
    const liveHead = await f.transport.root(selected)
    f.setBackupSource(backup)
    const state = await f.controller.command({ action: "backup-restore" })
    expect(state.readOnly).toBe(true)
    expect(state.runtime.vaultId).toBe(selected)
    expect(state.files.map((n) => n.name)).toEqual(["in backup"])
    await expect(
      f.controller.command({
        action: "folder",
        name: "forbidden live mutation",
        parent: null,
      }),
    ).rejects.toThrow(/только для чтения/i)
    expect((await f.transport.root(selected)).head_hash).toBe(
      liveHead.head_hash,
    )
    await f.controller.command({ action: "lock" })
    const live = await f.controller.command({ action: "unlock" })
    expect(live.readOnly).toBe(false)
    expect(live.files.map((n) => n.name)).toEqual(["in backup", "live only"])
    buffered.mockRestore()
  })
  it("does not rotate recovery after normal Lock interrupts native confirmation", async () => {
    const f = await fixture()
    await f.controller.command({ action: "create" })
    const vault = f.client.status().vaultId!,
      before = await f.transport.descriptor(vault)
    let locking: Promise<unknown> | undefined
    f.onConfirm(async () => {
      locking = f.controller.command({ action: "lock" })
    })
    await expect(
      f.controller.command({ action: "rotate-recovery" }),
    ).rejects.toThrow(/прервано/i)
    await locking
    expect((await f.transport.descriptor(vault)).envelopes).toEqual(
      before.envelopes,
    )
  })
  it("leaves offline recovery after emergency lock and can unlock the live vault again", async () => {
    const f = await fixture()
    await f.controller.command({ action: "create" })
    const destination = join(f.dir, "emergency-recovery")
    f.setDestination(destination)
    await f.controller.command({ action: "backup-export" })
    f.setBackupSource(destination)
    expect(
      (await f.controller.command({ action: "backup-restore" })).readOnly,
    ).toBe(true)
    await f.controller.emergencyLock("suspend")
    const state = await f.controller.command({ action: "unlock" })
    expect(state.readOnly).toBe(false)
    expect(state.state).toBe("unlocked")
  })
  it("starts locked and creates through native secrets without returning recovery material", async () => {
    const f = await fixture()
    expect((await f.controller.getState()).state).toBe("locked")
    const state = await f.controller.command({ action: "create" })
    expect(state.state).toBe("unlocked")
    expect(state.recoveryVerified).toBe(true)
    expect(f.recovery()).toMatch(/^GVR1-/)
    expect(JSON.stringify(state)).not.toContain(f.recovery())
    expect(JSON.stringify(state)).not.toContain("fixture password")
  })
  it("vetoes unlock before showing native secrets during broad control", async () => {
    const f = await fixture()
    await f.controller.command({ action: "create" })
    await f.controller.command({ action: "lock" })
    const before = f.secretRequests()
    f.setBroad(true)
    await expect(f.controller.command({ action: "unlock" })).rejects.toThrow(
      /управление Mac/i,
    )
    expect(f.secretRequests()).toBe(before)
    expect(f.client.status().state).toBe("locked")
  })
  it("retains keys on busy Finder lock and blocks broad control until safe quiescence", async () => {
    const f = await fixture()
    await f.controller.command({ action: "create" })
    f.setBusy(true)
    expect(await f.controller.prepareForBroadControl()).toMatchObject({
      safe: false,
    })
    expect(f.client.status().state).toBe("unlocked")
    await expect(f.controller.command({ action: "unlock" })).rejects.toThrow(
      /управление Mac/i,
    )
    f.setBusy(false)
    expect(await f.controller.prepareForBroadControl()).toEqual({ safe: true })
    expect(f.client.status().state).toBe("locked")
    f.controller.releaseBroadControlBarrier()
    expect((await f.controller.command({ action: "unlock" })).state).toBe(
      "unlocked",
    )
  })
  it("requires exact trusted disclosure, exposes only selected version, and revokes on expiry", async () => {
    const f = await fixture()
    await f.controller.command({ action: "create" })
    const first = await f.client.importBytes({
      name: "private.txt",
      bytes: Buffer.from("selected secret"),
    })
    await f.client.importBytes({
      name: "unrelated.txt",
      bytes: Buffer.from("not disclosed"),
    })
    const state = await f.controller.disclose({
      requestId: "request-1",
      files: [{ fileId: first.fileId, versionId: first.versionId }],
      durationMs: 60_000,
    })
    expect(f.staged).toEqual(["selected secret"])
    expect(state.disclosures[0]).toMatchObject({
      providerId: "codex",
      runId: "run-1",
      state: "active",
    })
    expect(JSON.stringify(state)).not.toContain("selected secret")
    f.advance(60_001)
    expect((await f.controller.getState()).disclosures[0].state).toBe("expired")
    expect(f.revoked).toEqual(["receipt-1"])
  })
  it("revalidates file version after native disclosure confirmation", async () => {
    const f = await fixture()
    await f.controller.command({ action: "create" })
    const first = await f.client.importBytes({
      name: "private.txt",
      bytes: Buffer.from("old"),
    })
    f.onConfirm(async () => {
      await f.client.importBytes({
        name: "private.txt",
        fileId: first.fileId,
        expectedVersion: first.versionId,
        bytes: Buffer.from("new"),
      })
    })
    await expect(
      f.controller.disclose({
        requestId: "request-1",
        files: [{ fileId: first.fileId, versionId: first.versionId }],
        durationMs: 60_000,
      }),
    ).rejects.toThrow(/Файл изменился/i)
    expect(f.staged).toEqual([])
  })
  it("refuses recipient changes, forged input, and declined confirmation without plaintext", async () => {
    const f = await fixture()
    await f.controller.command({ action: "create" })
    const file = await f.client.importBytes({
      name: "secret",
      bytes: Buffer.from("canary"),
    })
    f.trusted.profileId = "other"
    await expect(
      f.controller.disclose({
        requestId: "request-1",
        files: [{ fileId: file.fileId, versionId: file.versionId }],
        durationMs: 60_000,
      }),
    ).rejects.toThrow(/другому серверу или профилю/i)
    f.trusted.profileId = "profile-1"
    f.decline()
    await f.controller.disclose({
      requestId: "request-1",
      files: [{ fileId: file.fileId, versionId: file.versionId }],
      durationMs: 60_000,
    })
    expect(f.staged).toEqual([])
    await expect(
      f.controller.command({
        action: "import",
        parent: null,
        sourcePath: "/etc/passwd",
      } as any),
    ).rejects.toThrow()
  })
  it("keeps preview bounded, rejects stale versions, and clears names when locked", async () => {
    const f = await fixture()
    await f.controller.command({ action: "create" })
    const file = await f.client.importBytes({
      name: "private.txt",
      mime: "text/plain",
      bytes: Buffer.alloc(400_000, 65),
    })
    const preview = await f.controller.preview({
      id: file.fileId,
      versionId: file.versionId,
    })
    expect(preview.text!.length).toBeLessThanOrEqual(256 * 1024)
    expect(preview.truncated).toBe(true)
    await f.controller.command({ action: "lock" })
    const state = await f.controller.getState()
    expect(state.files).toEqual([])
    expect(state.quota).toBe(null)
    await expect(
      f.controller.preview({ id: file.fileId, versionId: file.versionId }),
    ).rejects.toThrow()
  })
  it("previews a native-imported PNG without a separately generated thumbnail", async () => {
    const f = await fixture()
    await f.controller.command({ action: "create" })
    const path = join(f.dir, "native-picked.PNG")
    await writeFile(path, PNG)
    f.setPaths([path])
    const state = await f.controller.command({ action: "import", parent: null })
    const file = state.files[0]
    expect(file.mime).toBe("image/png")
    expect(
      await f.controller.preview({ id: file.id, versionId: file.current_version! }),
    ).toMatchObject({ kind: "image", dataUrl: `data:image/png;base64,${PNG.toString("base64")}` })
  })
  it("previews an existing octet-stream PNG without rewriting its catalog or history", async () => {
    const f = await fixture()
    await f.controller.command({ action: "create" })
    const file = await f.client.importBytes({ name: "old.png", bytes: PNG })
    await f.client.importBytes({
      fileId: file.fileId,
      expectedVersion: file.versionId,
      name: "old.png",
      bytes: Buffer.from("a later non-image version"),
    })
    const before = await f.controller.getState()
    expect(before.files[0].mime).toBe("application/octet-stream")
    expect(
      await f.controller.preview({ id: file.fileId, versionId: file.versionId }),
    ).toMatchObject({ kind: "image", dataUrl: `data:image/png;base64,${PNG.toString("base64")}` })
    const after = await f.controller.getState()
    expect(after.files).toEqual(before.files)
    expect(after.head).toEqual(before.head)
  })
  it.each([
    ["HTML", Buffer.from("<!doctype html><script>alert(1)</script>")],
    ["SVG", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>')],
    ["PDF", Buffer.from("%PDF-1.7\nnot a raster")],
    ["truncated PNG", PNG.subarray(0, 8)],
  ])("does not preview %s merely because its MIME and filename claim PNG", async (_label, bytes) => {
    const f = await fixture()
    await f.controller.command({ action: "create" })
    const file = await f.client.importBytes({ name: "renamed.png", mime: "image/png", bytes })
    expect(await f.controller.preview({ id: file.fileId, versionId: file.versionId })).toMatchObject({ kind: "unsupported" })
  })
  it("refuses source previews over one MiB even when catalog size is understated", async () => {
    const f = await fixture()
    await f.controller.command({ action: "create" })
    const bytes = Buffer.alloc(1024 * 1024 + 1)
    PNG.copy(bytes)
    const file = await f.client.importBytes({ name: "large.png", bytes })
    let reads = 0
    const originalRead = f.client.readChunks.bind(f.client)
    f.client.readChunks = async function* (id, version) {
      reads++
      yield* originalRead(id, version)
    }
    expect(await f.controller.preview({ id: file.fileId, versionId: file.versionId })).toMatchObject({ kind: "unsupported" })
    expect(reads).toBe(0)
    const originalList = f.client.list.bind(f.client)
    vi.spyOn(f.client, "list").mockImplementation(() => originalList().map(node => ({
      ...node,
      versions: node.versions?.map(version => ({ ...version, size: PNG.length })),
    })))
    expect(await f.controller.preview({ id: file.fileId, versionId: file.versionId })).toMatchObject({ kind: "unsupported" })
    expect(reads).toBe(1)
  })
  it("does not use source fallback after a thumbnail object authentication failure", async () => {
    const f = await fixture()
    await f.controller.command({ action: "create" })
    const file = await f.client.importBytes({ name: "image.png", mime: "image/png", bytes: PNG })
    await f.client.setPreview(file.fileId, file.versionId, PNG)
    const original = f.transport.object.bind(f.transport)
    vi.spyOn(f.transport, "object").mockImplementationOnce(async (vault, id) => {
      const damaged = new Uint8Array(await original(vault, id))
      damaged[0] ^= 1
      return damaged
    })
    expect(await f.controller.preview({ id: file.fileId, versionId: file.versionId })).toMatchObject({ kind: "unsupported" })
  })
  it("does not return an image before the source iterator's final authentication check", async () => {
    const f = await fixture()
    await f.controller.command({ action: "create" })
    const file = await f.client.importBytes({ name: "image.png", bytes: PNG })
    const original = f.client.readChunks.bind(f.client)
    f.client.readChunks = async function* (id, version) {
      yield* original(id, version)
      throw new Error("final source verification failed")
    }
    expect(await f.controller.preview({ id: file.fileId, versionId: file.versionId })).toMatchObject({ kind: "unsupported" })
  })
  it("rejects an image if emergency lock happens as its source read completes", async () => {
    const f = await fixture()
    await f.controller.command({ action: "create" })
    const file = await f.client.importBytes({ name: "image.png", bytes: PNG })
    const original = f.client.readChunks.bind(f.client)
    f.client.readChunks = async function* (id, version) {
      yield* original(id, version)
      await f.controller.emergencyLock("suspend")
    }
    await expect(f.controller.preview({ id: file.fileId, versionId: file.versionId })).rejects.toThrow()
    expect(f.client.status().state).toBe("locked")
  })
  it("zeros keys synchronously on suspend even while Finder is busy", async () => {
    const f = await fixture()
    await f.controller.command({ action: "create" })
    f.setBusy(true)
    let purged = false
    f.controller.onPurge(async () => {
      purged = true
    })
    const ending = f.controller.emergencyLock("suspend")
    expect(f.client.status().state).toBe("locked")
    expect(await ending).toMatchObject({ safe: false })
    expect(purged).toBe(true)
    f.setBusy(false)
  })
  it("requires renderer purge success before a normal lock or broad-control admission", async () => {
    const f = await fixture()
    await f.controller.command({ action: "create" })
    const unsubscribe = f.controller.onPurge(async () => {
      throw new Error("owner view did not clear")
    })
    expect(await f.controller.prepareForBroadControl()).toMatchObject({
      safe: false,
    })
    expect(f.client.status().state).toBe("unlocked")
    unsubscribe()
    expect(await f.controller.prepareForBroadControl()).toEqual({ safe: true })
  })
  it("imports only native-selected paths, exports an exact version and restores encrypted backup", async () => {
    const f = await fixture()
    await f.controller.command({ action: "create" })
    const source = join(f.dir, "native-picked.txt"),
      exported = join(f.dir, "owner-export.txt"),
      backup = join(f.dir, "owner-backup")
    await writeFile(source, "native copy canary")
    f.setPaths([source])
    let state = await f.controller.command({ action: "import", parent: null })
    const file = state.files[0]
    expect(file.name).toBe("native-picked.txt")
    expect(state.quota!.used_bytes).toBeGreaterThan(0)
    f.setDestination(exported)
    await f.controller.command({
      action: "export",
      id: file.id,
      versionId: file.current_version!,
    })
    expect(await readFile(exported, "utf8")).toBe("native copy canary")
    f.setDestination(backup)
    await f.controller.command({ action: "backup-export" })
    expect(
      await readFile(join(backup, "backup-manifest.json"), "utf8"),
    ).not.toContain("native copy canary")
    f.setBackupSource(backup)
    state = await f.controller.command({ action: "backup-restore" })
    expect(state.files.map((n) => n.name)).toEqual(["native-picked.txt"])
    expect(state.head!.revision).toBeGreaterThan(0)
  })

  it("redacts an unlocked state if emergency lock happens during the last broad-grant await", async () => {
    const f = await fixture()
    await f.controller.command({ action: "create" })
    await f.client.importBytes({
      name: "late-state-canary.txt",
      bytes: Buffer.from("private"),
    })
    f.onBroadCheck(async () => {
      f.onBroadCheck()
      await f.controller.emergencyLock("suspend")
      return false
    })
    const state = await f.controller.getState()
    expect(state.state).toBe("locked")
    expect(state.files).toEqual([])
    expect(state.quota).toBe(null)
  })
  it("redacts private state after a busy broad-control lock while preserving actual key truth", async () => {
    const f = await fixture()
    await f.controller.command({ action: "create" })
    const file = await f.client.importBytes({
      name: "busy-state-canary.txt",
      bytes: Buffer.from("private"),
    })
    f.setBusy(true)
    expect(await f.controller.prepareForBroadControl()).toMatchObject({
      safe: false,
    })
    const state = await f.controller.getState()
    expect(state.state).toBe("unlocked")
    expect(state.privateVolume!.state).toBe("busy")
    expect(state.files).toEqual([])
    expect(state.quota).toBe(null)
    await expect(
      f.controller.preview({ id: file.fileId, versionId: file.versionId }),
    ).rejects.toThrow()
    f.setBusy(false)
  })
  it("does not yield plaintext when normal lock begins during a disclosure chunk read", async () => {
    const f = await fixture()
    await f.controller.command({ action: "create" })
    const file = await f.client.importBytes({
      name: "chunk-canary.txt",
      bytes: Buffer.from("must not transfer after lock begins"),
    })
    const original = f.client.readChunks.bind(f.client)
    let locking: Promise<unknown> | undefined
    f.client.readChunks = async function* (fileId, versionId) {
      for await (const chunk of original(fileId, versionId)) {
        locking ??= f.controller.command({ action: "lock" })
        yield chunk
      }
    }
    await expect(
      f.controller.disclose({
        requestId: "request-1",
        files: [{ fileId: file.fileId, versionId: file.versionId }],
        durationMs: 60_000,
      }),
    ).rejects.toThrow()
    expect(f.staged).toEqual([])
    await locking
  })
})
