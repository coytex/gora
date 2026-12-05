import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { readFallbackConsent } from "../../runtime/electron/secret-fallback"
import { registerSecretStorageIpc } from "../secret-storage-ipc"

const APP = "/opt/Gora/resources/app.asar"
const frame = { url: `file://${APP}/out/renderer/index.html` }
const wc = { id: 1, mainFrame: frame }
const window = { isDestroyed: () => false, webContents: wc } as any
const owner = { sender: wc, senderFrame: frame } as any

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "gora-secrets-ipc-")) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function setup(offered: boolean) {
  const handlers = new Map<string, (event: unknown) => unknown>()
  const ipcMain = { handle: (channel: string, fn: (event: unknown) => unknown) => { handlers.set(channel, fn) }, removeHandler: (channel: string) => { handlers.delete(channel) } } as any
  const state = { consented: false }
  const status = vi.fn(() => ({ mode: state.consented ? "fallback" : "unavailable", platform: "linux", backend: "basic_text", fallbackOffered: offered && !state.consented }) as any)
  const app = { getAppPath: () => APP, isPackaged: true, getPath: () => dir }
  const dispose = registerSecretStorageIpc({ ipcMain, app, getWindow: () => window, status })
  return { handlers, state, dispose }
}

describe("secret storage IPC", () => {
  it("reports where secrets are kept to the app's own window only", async () => {
    const { handlers } = setup(true)
    expect(await handlers.get("secrets:status")!(owner)).toMatchObject({ mode: "unavailable", fallbackOffered: true })
    const foreign = { url: "https://example.com" }
    await expect(Promise.resolve().then(() => handlers.get("secrets:status")!({ sender: { id: 1, mainFrame: foreign }, senderFrame: foreign }))).rejects.toThrow("rejected")
  })

  it("writes the consent only when the fallback is on offer", async () => {
    const offered = setup(true)
    offered.handlers.get("secrets:enable-fallback")!(owner)
    expect(readFallbackConsent(dir)).toBe(true)
    rmSync(dir, { recursive: true, force: true }); dir = mkdtempSync(join(tmpdir(), "gora-secrets-ipc-"))
    const notOffered = setup(false)
    notOffered.handlers.get("secrets:enable-fallback")!(owner)
    expect(readFallbackConsent(dir)).toBe(false)
  })

  it("refuses a foreign frame's consent", () => {
    const { handlers } = setup(true)
    const foreign = { url: "https://example.com" }
    expect(() => handlers.get("secrets:enable-fallback")!({ sender: { id: 1, mainFrame: foreign }, senderFrame: foreign })).toThrow("rejected")
    expect(readFallbackConsent(dir)).toBe(false)
  })
})
