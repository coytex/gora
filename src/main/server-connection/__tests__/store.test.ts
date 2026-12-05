/**
 * Runtime target store (server-runtime slice S9): the target file is plain
 * JSON without a token, the device token uses an owner-only atomic file.
 * Legacy encrypted tokens can be migrated once through the SecretStore.
 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { SecretStore } from "../../runtime/secret-store"
import { createTestSecretStore } from "../../runtime/testing"
import {
  LOCAL_TARGET,
  LEGACY_SERVER_CONNECTION_SECRET_FILE,
  parseRuntimeTarget,
  RUNTIME_TARGET_FILE,
  RuntimeTargetStore,
  SERVER_CONNECTION_SECRET_FILE,
  type ServerRuntimeTarget,
} from "../store"

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "gora-runtime-target-"))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const TOKEN = "device-token-Qm9vdHN0cmFwcGVk-SECRET"
const TARGET: ServerRuntimeTarget = {
  kind: "server",
  serverId: "srv-1",
  profileId: "prof-1",
  deviceId: "dev-1",
  baseUrl: "http://127.0.0.1:4820",
  protocolVersion: 1,
  sshHost: "gora.example",
  sshUser: "gora-tunnel",
  sshIdentityFile: "/Users/me/.ssh/gora_server_tunnel_ed25519",
}

describe("RuntimeTargetStore", () => {
  it("defaults to the local target when nothing is stored", () => {
    const store = new RuntimeTargetStore({ dataDir: join(tempDir(), "data"), secrets: createTestSecretStore() })
    expect(store.load()).toEqual(LOCAL_TARGET)
    expect(store.readToken()).toBeNull()
    expect(store.hasToken()).toBe(false)
  })

  it("round-trips a server target as plain JSON that never contains the token", () => {
    const dataDir = join(tempDir(), "data")
    const store = new RuntimeTargetStore({ dataDir, secrets: createTestSecretStore() })
    store.save(TARGET)
    store.saveToken(TOKEN)

    expect(store.load()).toEqual(TARGET)
    const raw = readFileSync(join(dataDir, RUNTIME_TARGET_FILE), "utf8")
    expect(raw).not.toContain(TOKEN)
    expect(JSON.parse(raw)).toEqual(TARGET)
    if (process.platform !== "win32") {
      expect(statSync(join(dataDir, RUNTIME_TARGET_FILE)).mode & 0o777).toBe(0o600)
    }
  })

  it("stores and replaces tokens in a 0600 file without touching Keychain", () => {
    const dataDir = join(tempDir(), "data")
    const unexpected = vi.fn(() => { throw new Error("Keychain must not be accessed") })
    const secrets: SecretStore = {
      backend: "test-plaintext",
      isProtected: unexpected,
      isAvailable: unexpected,
      encryptString: unexpected,
      decryptString: unexpected,
    }
    const store = new RuntimeTargetStore({ dataDir, secrets })
    expect(store.canStoreToken()).toBe(true)
    store.saveToken(TOKEN)
    expect(readFileSync(store.secretFile, "utf8")).toBe(TOKEN)
    expect(store.readToken()).toBe(TOKEN)
    if (process.platform !== "win32") {
      chmodSync(store.secretFile, 0o644)
    }
    store.saveToken(`${TOKEN}-rotated`)
    expect(store.readToken()).toBe(`${TOKEN}-rotated`)
    if (process.platform !== "win32") expect(statSync(store.secretFile).mode & 0o777).toBe(0o600)
    expect(unexpected).not.toHaveBeenCalled()
  })

  it("rejects an empty device token", () => {
    const store = new RuntimeTargetStore({ dataDir: join(tempDir(), "data"), secrets: createTestSecretStore() })
    expect(() => store.saveToken("")).toThrow(/empty device token/)
    expect(store.hasToken()).toBe(false)
  })

  it("removes crash-leftover token temporaries on disconnect without touching other files", () => {
    const dataDir = tempDir()
    const store = new RuntimeTargetStore({ dataDir, secrets: createTestSecretStore() })
    const stale = `${store.secretFile}.a17d3b2c-1111-4222-8333-123456789abc.tmp`
    const unrelated = `${store.secretFile}.owner-note.tmp`
    writeFileSync(stale, TOKEN, { mode: 0o600 })
    writeFileSync(unrelated, "owner file")
    store.clearToken()
    expect(existsSync(stale)).toBe(false)
    expect(readFileSync(unrelated, "utf8")).toBe("owner file")
  })

  it("migrates a legacy encrypted token only when the token file is absent", () => {
    const dataDir = tempDir()
    const secrets = createTestSecretStore()
    const decrypt = vi.spyOn(secrets, "decryptString")
    const store = new RuntimeTargetStore({ dataDir, secrets })
    const legacy = join(dataDir, LEGACY_SERVER_CONNECTION_SECRET_FILE)
    writeFileSync(legacy, secrets.encryptString(TOKEN))
    expect(store.hasToken()).toBe(true)
    expect(store.readToken()).toBe(TOKEN)
    expect(readFileSync(store.secretFile, "utf8")).toBe(TOKEN)
    expect(existsSync(legacy)).toBe(false)
    expect(store.readToken()).toBe(TOKEN)
    expect(decrypt).toHaveBeenCalledTimes(1)
  })

  it("does not fall back to Keychain when a new token file is present but empty", () => {
    const dataDir = tempDir()
    const secrets = createTestSecretStore()
    const decrypt = vi.spyOn(secrets, "decryptString")
    const store = new RuntimeTargetStore({ dataDir, secrets })
    writeFileSync(join(dataDir, LEGACY_SERVER_CONNECTION_SECRET_FILE), secrets.encryptString(TOKEN))
    writeFileSync(store.secretFile, "")
    expect(store.readToken()).toBeNull()
    expect(decrypt).not.toHaveBeenCalled()
  })

  it("keeps an unreadable legacy ciphertext for retry and clears both token formats on disconnect", () => {
    const dataDir = tempDir()
    const secrets = createTestSecretStore()
    const store = new RuntimeTargetStore({ dataDir, secrets })
    const legacy = join(dataDir, LEGACY_SERVER_CONNECTION_SECRET_FILE)
    writeFileSync(legacy, "invalid ciphertext")
    vi.spyOn(secrets, "decryptString").mockImplementation(() => { throw new Error("locked") })
    expect(() => store.readToken()).toThrow("locked")
    expect(existsSync(legacy)).toBe(true)
    expect(existsSync(store.secretFile)).toBe(false)
    store.clearToken()
    expect(existsSync(legacy)).toBe(false)
    expect(store.hasToken()).toBe(false)
  })

  it("refuses to persist a target object that carries a token or is malformed", () => {
    const store = new RuntimeTargetStore({ dataDir: join(tempDir(), "data"), secrets: createTestSecretStore() })
    expect(() => store.save({ ...TARGET, token: TOKEN } as unknown as ServerRuntimeTarget)).toThrow(/token/)
    expect(() => store.save({ kind: "server" } as unknown as ServerRuntimeTarget)).toThrow(/malformed/)
    expect(store.load()).toEqual(LOCAL_TARGET)
  })

  it("treats a malformed target file as local and logs it", () => {
    const dataDir = join(tempDir(), "data")
    const logs: string[] = []
    const store = new RuntimeTargetStore({ dataDir, secrets: createTestSecretStore(), log: (m) => logs.push(m) })
    store.save(TARGET)
    writeFileSync(join(dataDir, RUNTIME_TARGET_FILE), '{"kind":"server","serverId":42}')
    expect(store.load()).toEqual(LOCAL_TARGET)
    writeFileSync(join(dataDir, RUNTIME_TARGET_FILE), "not json")
    expect(store.load()).toEqual(LOCAL_TARGET)
    expect(logs).toHaveLength(2)
  })

  it("clear() removes both files and returns to local", () => {
    const dataDir = join(tempDir(), "data")
    const store = new RuntimeTargetStore({ dataDir, secrets: createTestSecretStore() })
    store.save(TARGET)
    store.saveToken(TOKEN)
    store.clear()
    expect(existsSync(join(dataDir, RUNTIME_TARGET_FILE))).toBe(false)
    expect(existsSync(join(dataDir, SERVER_CONNECTION_SECRET_FILE))).toBe(false)
    expect(store.load()).toEqual(LOCAL_TARGET)
    expect(store.readToken()).toBeNull()
  })

  it("parseRuntimeTarget drops unknown fields and keeps optional ssh ones", () => {
    expect(parseRuntimeTarget({ ...TARGET, token: "x", extra: 1 })).toEqual(TARGET)
    expect(parseRuntimeTarget({ kind: "local", junk: true })).toEqual(LOCAL_TARGET)
    expect(parseRuntimeTarget({ kind: "other" })).toBeNull()
    expect(parseRuntimeTarget(null)).toBeNull()
    const { sshHost: _h, sshUser: _u, sshIdentityFile: _i, ...direct } = TARGET
    expect(parseRuntimeTarget(direct)).toEqual(direct)
  })

  it("keeps transferredFrom (profile transfer marker) and drops malformed ones", () => {
    const transferred = { ...TARGET, transferredFrom: { profileKey: "local" as const, transferId: "tr-1" } }
    expect(parseRuntimeTarget({ ...transferred, token: "x" })).toEqual(transferred)
    expect(parseRuntimeTarget({ ...TARGET, transferredFrom: { profileKey: "srv/other", transferId: "tr-1" } })).toEqual(TARGET)
    expect(parseRuntimeTarget({ ...TARGET, transferredFrom: { profileKey: "local", transferId: "" } })).toEqual(TARGET)
    expect(parseRuntimeTarget({ ...TARGET, transferredFrom: "local" })).toEqual(TARGET)

    const dataDir = join(tempDir(), "data")
    const store = new RuntimeTargetStore({ dataDir, secrets: createTestSecretStore() })
    store.save(transferred)
    expect(store.load()).toEqual(transferred)
    expect(readFileSync(join(dataDir, RUNTIME_TARGET_FILE), "utf8")).not.toMatch(/token/i)
  })
})
