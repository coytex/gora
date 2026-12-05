import type { IpcRenderer } from "electron"
import type { SecretStorageBridge } from "../shared/secret-storage"

/** `window.goraSecrets`: where secrets are kept, and the consent to the file fallback on Linux without a keyring. */
export function createSecretStoragePreloadApi(ipc: Pick<IpcRenderer, "invoke">): SecretStorageBridge {
  return {
    status: () => ipc.invoke("secrets:status"),
    enableFallback: () => ipc.invoke("secrets:enable-fallback"),
  }
}
