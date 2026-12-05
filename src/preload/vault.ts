import type { IpcRenderer } from "electron"
import type { VaultOwnerApi } from "../shared/vault-owner-api"

/** Trusted owner preload only. Secrets are entered through main-owned native UI. */
export function createVaultPreloadApi(
  ipc: Pick<IpcRenderer, "invoke" | "on" | "removeListener">,
): VaultOwnerApi {
  const listeners = new Set<() => void>()
  ipc.on("vault-owner:purge", (_event, token: string) => {
    try {
      for (const listener of listeners) listener()
      void ipc.invoke("vault-owner:purged", token).catch(() => {})
    } catch {
      /* No ack: main must fail closed. */
    }
  })
  return {
    onPurge: (callback) => {
      listeners.add(callback)
      return () => {
        listeners.delete(callback)
      }
    },
    getState: () => ipc.invoke("vault-owner:state"),
    command: (input) => ipc.invoke("vault-owner:command", input),
    search: (query) => ipc.invoke("vault-owner:search", query),
    preview: (input) => ipc.invoke("vault-owner:preview", input),
    disclosureRequest: (requestId) =>
      ipc.invoke("vault-owner:request", requestId),
    disclose: (input) => ipc.invoke("vault-owner:disclose", input),
  }
}
