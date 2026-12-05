import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("electron", () => ({ app: { getPath: () => "/unused" }, safeStorage: { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => "" } }))

import { SecretDecryptError } from "../../secret-store"
import { createFallbackFileSecretStore, FALLBACK_CONSENT_FILE, FALLBACK_SEED_FILE, readFallbackConsent, writeFallbackConsent } from "../secret-fallback"
import { createElectronSecretStore } from "../secrets"

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "gora-secrets-")) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const mode = (file: string) => statSync(file).mode & 0o777
const posix = process.platform !== "win32"

const basicText = { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => "basic_text", encryptString: (v: string) => Buffer.from(`sys:${v}`), decryptString: (b: Buffer) => b.toString().slice(4) }
const keyring = { ...basicText, getSelectedStorageBackend: () => "gnome_libsecret" }

describe("the keyring-less file fallback", () => {
  it("round-trips a secret, keeps the seed and the consent owner-only, and never stores the plain text", () => {
    const store = createFallbackFileSecretStore({ dir })
    const cipher = store.encryptString("sk-live-secret")
    expect(cipher.toString("utf8")).not.toContain("sk-live-secret")
    expect(store.decryptString(cipher)).toBe("sk-live-secret")
    expect(createFallbackFileSecretStore({ dir }).decryptString(cipher)).toBe("sk-live-secret")
    if (posix) expect(mode(join(dir, FALLBACK_SEED_FILE))).toBe(0o600)
    writeFallbackConsent(dir)
    if (posix) expect(mode(join(dir, FALLBACK_CONSENT_FILE))).toBe(0o600)
  })

  it("derives the key from a per-install random seed: another install cannot read it", () => {
    const other = mkdtempSync(join(tmpdir(), "gora-secrets-other-"))
    try {
      const cipher = createFallbackFileSecretStore({ dir }).encryptString("x")
      expect(() => createFallbackFileSecretStore({ dir: other }).decryptString(cipher)).toThrow(SecretDecryptError)
      const seedA = readFileSync(join(dir, FALLBACK_SEED_FILE)); createFallbackFileSecretStore({ dir: other }).encryptString("y")
      expect(readFileSync(join(other, FALLBACK_SEED_FILE)).equals(seedA)).toBe(false)
    } finally { rmSync(other, { recursive: true, force: true }) }
  })

  it("never creates a seed when asked to decrypt, and rejects tampered or foreign data", () => {
    const store = createFallbackFileSecretStore({ dir })
    expect(() => store.decryptString(Buffer.from("not a secret at all, but long enough to pass"))).toThrow(SecretDecryptError)
    const cipher = createFallbackFileSecretStore({ dir: mkdtempSync(join(tmpdir(), "gora-secrets-x-")) }).encryptString("z")
    expect(() => store.decryptString(cipher)).toThrow(/seed file is missing|could not be unlocked/)
    const own = store.encryptString("a")
    own[own.length - 1] = own[own.length - 1]! ^ 1
    expect(() => store.decryptString(own)).toThrow(SecretDecryptError)
  })

  it("reads consent only from a file the person's click wrote", () => {
    expect(readFallbackConsent(dir)).toBe(false)
    writeFileSync(join(dir, FALLBACK_CONSENT_FILE), "{\"consented\":false}")
    expect(readFallbackConsent(dir)).toBe(false)
    writeFallbackConsent(dir)
    expect(readFallbackConsent(dir)).toBe(true)
  })
})

describe("Electron secret store on Linux without a keyring", () => {
  it("is unprotected and offers the fallback until the person agrees, then stores through the file", () => {
    const store = createElectronSecretStore({ safeStorage: basicText, platform: "linux", userDataDir: () => dir })
    expect(store.isProtected()).toBe(false)
    expect(store.status()).toMatchObject({ mode: "unavailable", platform: "linux", backend: "basic_text", fallbackOffered: true })
    writeFallbackConsent(dir)
    expect(store.isProtected()).toBe(true)
    expect(store.backend).toBe("file-seed-aes-256-gcm")
    expect(store.status()).toMatchObject({ mode: "fallback", fallbackOffered: false })
    expect(store.decryptString(store.encryptString("token"))).toBe("token")
  })

  it("uses the system keyring when there is one, and never offers the fallback", () => {
    const store = createElectronSecretStore({ safeStorage: keyring, platform: "linux", userDataDir: () => dir })
    expect(store.isProtected()).toBe(true)
    expect(store.backend).toBe("electron-safe-storage")
    expect(store.status()).toMatchObject({ mode: "system", fallbackOffered: false })
  })

  it("is the OS storage on Windows and the Mac, whatever a stray consent file says", () => {
    writeFallbackConsent(dir)
    for (const platform of ["win32", "darwin"] as const) {
      const store = createElectronSecretStore({ safeStorage: { ...keyring, getSelectedStorageBackend: undefined }, platform, userDataDir: () => dir })
      expect(store.backend).toBe("electron-safe-storage")
      expect(store.status().mode).toBe("system")
    }
  })
})
