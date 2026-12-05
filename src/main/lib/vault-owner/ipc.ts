import { randomUUID } from "node:crypto"
import { join } from "node:path"
import type { BrowserWindow, IpcMainInvokeEvent } from "electron"
import { isTrustedControlIpcUrl } from "../ipc-security"
import type { VaultOwnerController } from "./controller"

export function assertVaultOwnerSender(
  event: IpcMainInvokeEvent,
  window: BrowserWindow | null,
  options: { appPath: string; packaged: boolean; devRendererUrl?: string },
): void {
  if (
    !window ||
    window.isDestroyed() ||
    event.sender.id !== window.webContents.id ||
    !event.senderFrame ||
    event.senderFrame !== event.sender.mainFrame ||
    !isTrustedControlIpcUrl(event.senderFrame.url, {
      trustedRendererFilePaths: [
        join(options.appPath, "out", "renderer", "index.html"),
      ],
      devRendererUrl: options.packaged ? null : options.devRendererUrl,
    })
  )
    throw new Error("Vault owner IPC rejected")
}
/** Never register on tRPC/device/agent endpoints. Sender checked on every call. */
export async function registerVaultOwnerIpc(
  controller: VaultOwnerController,
  getWindow: () => BrowserWindow | null,
): Promise<() => void> {
  const { app, ipcMain } = await import("electron"),
    channels: string[] = []
  const handle = (suffix: string, action: (value: any) => unknown) => {
    const channel = `vault-owner:${suffix}`
    channels.push(channel)
    ipcMain.handle(channel, async (event, value) => {
      assertVaultOwnerSender(event, getWindow(), {
        appPath: app.getAppPath(),
        packaged: app.isPackaged,
        devRendererUrl: process.env.ELECTRON_RENDERER_URL,
      })
      try {
        return await action(value)
      } catch (failure) {
        // Native/OS errors may contain local paths or prompt output. Keep them
        // out of renderer error strings, telemetry and Electron serialization.
        const code = (failure as { code?: string })?.code
        const messages: Record<string, string> = {
          VAULT_E_LOCKED: "Vault is locked",
          VAULT_E_WRONG_KEY: "Incorrect vault password or recovery key",
          VAULT_E_UNVERIFIED_HEAD: "Verify the vault head before opening files",
          VAULT_E_CAS_CONFLICT: "The file or vault changed; refresh and retry",
          VAULT_E_AUTH_FAIL:
            "Vault authentication failed; content was not accepted",
          VAULT_E_ROLLBACK: "Vault rollback detected; compare a trusted backup",
          VAULT_E_UNAVAILABLE: "Vault encryption is unavailable on this device",
        }
        throw new Error(
          code && messages[code]
            ? messages[code]
            : "Vault operation could not complete. Close busy private files, refresh, and check the native owner dialog.",
        )
      }
    })
  }
  const awaiting = new Map<string, () => void>()
  const purgedChannel = "vault-owner:purged"
  channels.push(purgedChannel)
  ipcMain.handle(purgedChannel, (event, token) => {
    assertVaultOwnerSender(event, getWindow(), {
      appPath: app.getAppPath(),
      packaged: app.isPackaged,
      devRendererUrl: process.env.ELECTRON_RENDERER_URL,
    })
    if (typeof token !== "string")
      throw new Error("Invalid purge acknowledgement")
    awaiting.get(token)?.()
  })
  const unsubscribePurge = controller.onPurge(async () => {
    const window = getWindow()
    if (!window || window.isDestroyed()) return
    await new Promise<void>((resolve, reject) => {
      const token = randomUUID(),
        timer = setTimeout(() => {
          awaiting.delete(token)
          reject(
            new Error(
              "Owner view did not clear private content; broad control remains blocked",
            ),
          )
        }, 5000)
      awaiting.set(token, () => {
        clearTimeout(timer)
        awaiting.delete(token)
        resolve()
      })
      window.webContents.send("vault-owner:purge", token)
    })
  })
  handle("state", () => controller.getState())
  handle("command", (value) => controller.command(value))
  handle("search", (value) => controller.search(value))
  handle("preview", (value) => controller.preview(value))
  handle("request", (value) => controller.disclosureRequest(value))
  handle("disclose", (value) => controller.disclose(value))
  return () => {
    unsubscribePurge()
    for (const channel of channels) ipcMain.removeHandler(channel)
  }
}
