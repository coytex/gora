/**
 * Where the desktop app keeps its secrets (provider keys, the server token), as the window sees it.
 *  - "system": the OS keyring (macOS Keychain, Windows DPAPI, a Linux keyring over libsecret).
 *  - "fallback": a 0600 file under userData with a key from a random per-install seed. The person agreed to it.
 *  - "unavailable": no keyring, and no consent to the fallback yet: nothing can be saved until one of them is set up.
 */
export type SecretStorageMode = "system" | "fallback" | "unavailable"
export interface SecretStorageStatus {
  mode: SecretStorageMode
  platform: string
  /** Electron's selected backend on Linux (gnome_libsecret, kwallet5, basic_text, unknown ...). */
  backend: string | null
  /** The fallback can be offered: Linux with no usable keyring. */
  fallbackOffered: boolean
}
export interface SecretStorageBridge {
  status(): Promise<SecretStorageStatus>
  /** The person's consent to the weaker file storage. Resolves with the new status. */
  enableFallback(): Promise<SecretStorageStatus>
}
