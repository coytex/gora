import type { SafeStorageLike } from "../lib/safe-storage"

/**
 * Secret storage contract (server-runtime slice S2).
 *
 * Shared domain code must not import `electron` to encrypt credentials. It
 * asks the installed runtime (`getRuntime().secrets`) instead:
 *  - Electron: wraps `safeStorage` with exactly today's behavior and file
 *    formats (see `./electron/secrets.ts`).
 *  - Node server: AES-256-GCM with a 0600 key file (see `./node/secrets.ts`).
 *  - Tests: reversible plaintext codec (see `./testing.ts`).
 */
export type SecretBackend =
  | "electron-safe-storage"
  | "file-key-aes-256-gcm"
  | "file-seed-aes-256-gcm"
  | "test-plaintext"

export interface SecretStore {
  backend: SecretBackend
  /** False for Electron "basic_text" (Linux) and for the test codec. */
  isProtected(): boolean
  /**
   * True when the encrypt/decrypt primitives work at all, even if only weakly
   * protected. Mirrors `safeStorage.isEncryptionAvailable()` for legacy call
   * sites that key off availability rather than protection (superset of the
   * planned interface, needed to keep Linux "basic_text" behavior unchanged).
   */
  isAvailable(): boolean
  encryptString(plain: string): Buffer
  decryptString(cipher: Buffer): string
}

export type SecretDecryptFailure =
  | "malformed"
  | "unsupported-version"
  | "authentication-failed"
  | "key-missing"

/** Thrown by the Node file-key store when a value cannot be unlocked. */
export class SecretDecryptError extends Error {
  readonly reason: SecretDecryptFailure

  constructor(reason: SecretDecryptFailure, message?: string) {
    super(message ?? `Stored secret could not be unlocked (${reason})`)
    this.name = "SecretDecryptError"
    this.reason = reason
  }
}

/** Thrown by the Node file-key store when its key file is unusable. */
export class SecretKeyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "SecretKeyError"
  }
}

/**
 * Adapts a SecretStore to the existing SafeStorageLike so
 * `SafeStorageJsonStore` and the services built on it keep working unchanged.
 * `isSafeStorageProtected(asSafeStorageLike(store))` equals `store.isProtected()`.
 */
export function asSafeStorageLike(store: SecretStore): SafeStorageLike {
  return {
    isEncryptionAvailable: () => store.isAvailable(),
    // isSafeStorageProtected() rejects the "basic_text" backend; report it for
    // any store that is available but not protected.
    getSelectedStorageBackend: () =>
      store.isProtected() ? store.backend : "basic_text",
    encryptString: (value) => store.encryptString(value),
    decryptString: (value) => store.decryptString(value),
  }
}
