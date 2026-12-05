import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  SafeStorageDecryptError,
  SafeStorageJsonStore,
  SafeStorageUnavailableError,
  isSafeStorageProtected,
} from "../../lib/safe-storage"
import { createNodeSecretStore, secretKeyPath } from "../node/secrets"
import {
  SecretDecryptError,
  SecretKeyError,
  asSafeStorageLike,
} from "../secret-store"
import { createTestSecretStore } from "../testing"

const electronState = vi.hoisted(() => ({
  available: true,
  backend: undefined as string | undefined,
  calls: [] as string[],
}))

vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => electronState.available,
    getSelectedStorageBackend() {
      return electronState.backend
    },
    encryptString: (value: string) => {
      electronState.calls.push("encrypt")
      return Buffer.from(`ELECTRON:${value}`)
    },
    decryptString: (value: Buffer) => {
      electronState.calls.push("decrypt")
      return value.toString().replace(/^ELECTRON:/, "")
    },
  },
}))

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "gora-secret-store-"))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("node secret store (AES-256-GCM, 0600 key file)", () => {
  it("round-trips strings including empty and non-ASCII values", () => {
    const store = createNodeSecretStore({ dataDir: tempDir() })
    for (const plain of ["", "sk-ant-oat01-secret", '{"a":"é漢🔑"}', "x".repeat(100_000)]) {
      const cipher = store.encryptString(plain)
      expect(Buffer.isBuffer(cipher)).toBe(true)
      expect(cipher.toString("utf8")).not.toContain("secret")
      expect(store.decryptString(cipher)).toBe(plain)
    }
  })

  it("reports its backend and protection", () => {
    const store = createNodeSecretStore({ dataDir: tempDir() })
    expect(store.backend).toBe("file-key-aes-256-gcm")
    expect(store.isProtected()).toBe(true)
    expect(store.isAvailable()).toBe(true)
  })

  it("uses a fresh IV per value and a versioned header", () => {
    const store = createNodeSecretStore({ dataDir: tempDir() })
    const a = store.encryptString("same")
    const b = store.encryptString("same")
    expect(a.equals(b)).toBe(false)
    expect(a.subarray(0, 4).toString("ascii")).toBe("GSEC")
    expect(a[4]).toBe(1)
  })

  it("creates a versioned 0600 key file lazily on first encrypt", () => {
    const dir = tempDir()
    const store = createNodeSecretStore({ dataDir: join(dir, "data") })
    const keyPath = secretKeyPath(join(dir, "data"))
    expect(keyPath).toBe(join(dir, "data", "secrets.key"))
    expect(() => statSync(keyPath)).toThrow()
    store.encryptString("x")
    const raw = readFileSync(keyPath)
    expect(raw.subarray(0, 4).toString("ascii")).toBe("GSKY")
    expect(raw[4]).toBe(1)
    expect(raw.length).toBe(5 + 32)
    expect(statSync(keyPath).mode & 0o777).toBe(0o600)
  })

  it("decrypts across store instances sharing the key file", () => {
    const dir = tempDir()
    const cipher = createNodeSecretStore({ dataDir: dir }).encryptString("persisted")
    expect(createNodeSecretStore({ dataDir: dir }).decryptString(cipher)).toBe("persisted")
  })

  it("never invents a key while decrypting: a missing key file is a typed error", () => {
    const writerDir = tempDir()
    const cipher = createNodeSecretStore({ dataDir: writerDir }).encryptString("x")
    const readerDir = tempDir()
    const reader = createNodeSecretStore({ dataDir: readerDir })
    expect(() => reader.decryptString(cipher)).toThrowError(SecretDecryptError)
    try {
      reader.decryptString(cipher)
    } catch (error) {
      expect((error as SecretDecryptError).reason).toBe("key-missing")
    }
    expect(() => statSync(secretKeyPath(readerDir))).toThrow()
  })

  it("rejects a value that was tampered with anywhere", () => {
    const store = createNodeSecretStore({ dataDir: tempDir() })
    const cipher = store.encryptString("do not change me")
    // IV, tag and body bytes (offset 5 is the first IV byte).
    for (const index of [5, 16, 20, 33, cipher.length - 1]) {
      const tampered = Buffer.from(cipher)
      tampered[index] ^= 0x01
      let caught: unknown
      try {
        store.decryptString(tampered)
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(SecretDecryptError)
      expect((caught as SecretDecryptError).reason).toBe("authentication-failed")
    }
  })

  it("rejects truncated, foreign and future-version values with a typed reason", () => {
    const store = createNodeSecretStore({ dataDir: tempDir() })
    const cipher = store.encryptString("x")
    const reasonOf = (value: Buffer) => {
      try {
        store.decryptString(value)
      } catch (error) {
        expect(error).toBeInstanceOf(SecretDecryptError)
        return (error as SecretDecryptError).reason
      }
      return "no-error"
    }
    expect(reasonOf(cipher.subarray(0, 10))).toBe("malformed")
    expect(reasonOf(Buffer.from("not a gora secret at all, plenty long enough"))).toBe("malformed")
    const future = Buffer.from(cipher)
    future[4] = 2
    expect(reasonOf(future)).toBe("unsupported-version")
    // A damaged magic is "malformed", not an authentication failure.
    const bad = Buffer.from(cipher)
    bad[0] = 0
    expect(reasonOf(bad)).toBe("malformed")
  })

  it("fails to decrypt with a different key", () => {
    const writer = createNodeSecretStore({ dataDir: tempDir() })
    const other = createNodeSecretStore({ dataDir: tempDir() })
    other.encryptString("force key creation")
    const cipher = writer.encryptString("secret")
    expect(() => other.decryptString(cipher)).toThrowError(SecretDecryptError)
  })

  it("refuses an unusable key file instead of overwriting it", () => {
    const dir = tempDir()
    writeFileSync(secretKeyPath(dir), Buffer.from("short"))
    const store = createNodeSecretStore({ dataDir: dir })
    expect(() => store.encryptString("x")).toThrowError(SecretKeyError)
    expect(readFileSync(secretKeyPath(dir)).toString()).toBe("short")
  })

  it("tightens a key file left with loose permissions", () => {
    const dir = tempDir()
    const first = createNodeSecretStore({ dataDir: dir })
    const cipher = first.encryptString("x")
    const keyPath = secretKeyPath(dir)
    chmodSync(keyPath, 0o644)
    expect(statSync(keyPath).mode & 0o777).toBe(0o644)
    // A fresh store re-reads the key from disk and tightens it.
    expect(createNodeSecretStore({ dataDir: dir }).decryptString(cipher)).toBe("x")
    expect(statSync(keyPath).mode & 0o777).toBe(0o600)
  })
})

describe("SafeStorageJsonStore over the node secret store", () => {
  let dir: string
  beforeEach(() => {
    dir = tempDir()
  })

  it("persists and reloads JSON through asSafeStorageLike", async () => {
    const filePath = join(dir, "data", "creds.bin")
    const make = () =>
      new SafeStorageJsonStore<{ token: string }>({
        filePath,
        safeStorage: asSafeStorageLike(createNodeSecretStore({ dataDir: join(dir, "data") })),
      })
    const store = make()
    expect(store.encryptionAvailable).toBe(true)
    await store.save({ token: "abc" })
    expect(readFileSync(filePath).toString("utf8")).not.toContain("abc")
    expect(await make().load()).toEqual({ token: "abc" })
  })

  it("maps a wrong key to SafeStorageDecryptError", async () => {
    const filePath = join(dir, "creds.bin")
    const writer = new SafeStorageJsonStore<{ token: string }>({
      filePath,
      safeStorage: asSafeStorageLike(createNodeSecretStore({ dataDir: join(dir, "a") })),
    })
    await writer.save({ token: "abc" })
    const otherKeyStore = createNodeSecretStore({ dataDir: join(dir, "b") })
    otherKeyStore.encryptString("create the other key")
    const reader = new SafeStorageJsonStore<{ token: string }>({
      filePath,
      safeStorage: asSafeStorageLike(otherKeyStore),
    })
    await expect(reader.load()).rejects.toBeInstanceOf(SafeStorageDecryptError)
  })

  it("maps a tampered file to SafeStorageDecryptError", async () => {
    const filePath = join(dir, "creds.bin")
    const safeStorage = asSafeStorageLike(createNodeSecretStore({ dataDir: dir }))
    const store = new SafeStorageJsonStore<{ token: string }>({ filePath, safeStorage })
    await store.save({ token: "abc" })
    const raw = readFileSync(filePath)
    raw[raw.length - 1] ^= 0xff
    writeFileSync(filePath, raw)
    await expect(store.load()).rejects.toBeInstanceOf(SafeStorageDecryptError)
  })
})

describe("asSafeStorageLike", () => {
  it("keeps isSafeStorageProtected equal to SecretStore.isProtected", () => {
    const protectedStore = createTestSecretStore({ protected: true })
    const weakStore = createTestSecretStore()
    expect(isSafeStorageProtected(asSafeStorageLike(protectedStore))).toBe(true)
    expect(isSafeStorageProtected(asSafeStorageLike(weakStore))).toBe(false)
    expect(asSafeStorageLike(weakStore).isEncryptionAvailable()).toBe(true)
  })

  it("makes SafeStorageJsonStore refuse to save with an unprotected store", async () => {
    const store = new SafeStorageJsonStore({
      filePath: join(tempDir(), "x.bin"),
      safeStorage: asSafeStorageLike(createTestSecretStore()),
    })
    await expect(store.save({ a: 1 })).rejects.toBeInstanceOf(SafeStorageUnavailableError)
  })

  it("round-trips the test plaintext codec and rejects foreign bytes", () => {
    const store = createTestSecretStore()
    expect(store.backend).toBe("test-plaintext")
    expect(store.decryptString(store.encryptString("hello"))).toBe("hello")
    expect(() => store.decryptString(Buffer.from("hello"))).toThrow()
  })
})

describe("electron secret store (pass-through to safeStorage)", () => {
  beforeEach(() => {
    electronState.available = true
    electronState.backend = undefined
    electronState.calls = []
  })

  async function electronStore() {
    const { createElectronSecretStore } = await import("../electron/secrets")
    return createElectronSecretStore()
  }

  it("delegates encrypt/decrypt without touching the bytes", async () => {
    const store = await electronStore()
    expect(store.backend).toBe("electron-safe-storage")
    const cipher = store.encryptString("token")
    expect(cipher.toString()).toBe("ELECTRON:token")
    // A value written by an earlier build decrypts identically.
    expect(store.decryptString(Buffer.from("ELECTRON:legacy"))).toBe("legacy")
    expect(electronState.calls).toEqual(["encrypt", "decrypt"])
  })

  it("mirrors isEncryptionAvailable and rejects the basic_text backend", async () => {
    const store = await electronStore()
    expect(store.isAvailable()).toBe(true)
    expect(store.isProtected()).toBe(true)
    electronState.backend = "basic_text"
    expect(store.isAvailable()).toBe(true)
    expect(store.isProtected()).toBe(false)
    electronState.backend = "gnome_libsecret"
    expect(store.isProtected()).toBe(true)
    electronState.available = false
    expect(store.isAvailable()).toBe(false)
    expect(store.isProtected()).toBe(false)
  })

  it("adapts back to a SafeStorageLike that behaves like the raw safeStorage", async () => {
    const adapted = asSafeStorageLike(await electronStore())
    expect(isSafeStorageProtected(adapted)).toBe(true)
    electronState.backend = "basic_text"
    expect(isSafeStorageProtected(adapted)).toBe(false)
    expect(adapted.isEncryptionAvailable()).toBe(true)
  })
})
