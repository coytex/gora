import { app, safeStorage } from "electron"
import { isSafeStorageProtected } from "../../lib/safe-storage"
import type { SecretStorageStatus } from "../../../shared/secret-storage"
import type { SecretStore } from "../secret-store"
import { createFallbackFileSecretStore, readFallbackConsent } from "./secret-fallback"

type SafeStorageApi = Pick<typeof safeStorage, "isEncryptionAvailable" | "encryptString" | "decryptString"> & { getSelectedStorageBackend?: () => string }

export interface ElectronSecretOptions {
  /** Directory of the fallback files (userData). Read at call time. */
  userDataDir?: () => string
  safeStorage?: SafeStorageApi
  platform?: NodeJS.Platform
}

/**
 * Electron implementation of SecretStore: a pass-through to `safeStorage`, so ciphertext written by earlier builds
 * still decrypts byte-for-byte. `safeStorage` is read at call time because smoke-test mode
 * (`GORA_TEST_PLAINTEXT_STORAGE`, src/main/index.ts) patches its methods.
 *
 * Linux without a keyring is the one exception: safeStorage offers only "basic_text" (a hard-coded key), which is not
 * protection. If the person has agreed to the file fallback (secret-fallback.ts) secrets go there; until then the
 * store reports itself unprotected and the UI explains what to install or offers the fallback.
 */
export function createElectronSecretStore(options: ElectronSecretOptions = {}): SecretStore & { status(): SecretStorageStatus } {
  const platform = options.platform ?? process.platform
  const api = (): SafeStorageApi => options.safeStorage ?? safeStorage
  const dir = (): string => {
    if (options.userDataDir) return options.userDataDir()
    try { return app.getPath("userData") } catch { return "" }
  }
  const system = (): SecretStore => ({
    backend: "electron-safe-storage",
    isAvailable: () => api().isEncryptionAvailable(),
    isProtected: () => isSafeStorageProtected(api()),
    encryptString: (plain) => api().encryptString(plain),
    decryptString: (cipher) => api().decryptString(cipher),
  })
  let fallback: SecretStore | null = null
  const fallbackStore = (): SecretStore => (fallback ??= createFallbackFileSecretStore({ dir: dir() }))
  /**
   * The store in force right now. The decision is re-read, so consent given at runtime takes effect at once. Once the
   * person has agreed to the fallback it stays in force (secrets already written there would not open with a keyring
   * installed later); to move to the keyring they remove the fallback files.
   */
  const active = (): SecretStore => (platform === "linux" && readFallbackConsent(dir()) ? fallbackStore() : system())
  return {
    get backend() { return active().backend },
    isAvailable: () => active().isAvailable(),
    isProtected: () => active().isProtected(),
    encryptString: (plain) => active().encryptString(plain),
    decryptString: (cipher) => active().decryptString(cipher),
    status(): SecretStorageStatus {
      let backend: string | null = null
      try { backend = api().getSelectedStorageBackend?.() ?? null } catch { backend = null }
      const consented = platform === "linux" && readFallbackConsent(dir())
      const systemOk = system().isProtected()
      const mode = consented ? "fallback" : systemOk ? "system" : "unavailable"
      return { mode, platform, backend, fallbackOffered: platform === "linux" && !systemOk && !consented }
    },
  }
}
