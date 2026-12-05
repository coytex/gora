import { describe, expect, it, vi } from "vitest"
import { installExecutorIpcGate, registerExecutorIpc } from "../ipc"

const APP = "/Applications/Gora.app/Contents/Resources/app.asar"
const frame = { url: `file://${APP}/out/renderer/index.html` }
const wc = { id: 1, mainFrame: frame, send: vi.fn() }
const window = { isDestroyed: () => false, webContents: wc } as any
const owner = { sender: wc, senderFrame: frame } as any

function fakeIpc() {
  const handlers = new Map<string, (event: unknown, value?: unknown) => unknown>()
  return { handlers, ipcMain: { handle: (channel: string, fn: (event: unknown, value?: unknown) => unknown) => { handlers.set(channel, fn) }, removeHandler: (channel: string) => { handlers.delete(channel) } } as any }
}
function fakeExecutor() {
  const listeners = new Set<(state: any) => void>()
  const state = { enabled: true, connection: "connected", grants: [], requests: [], handoffs: [] }
  return { getState: () => state, onState: (listener: (state: any) => void) => { listeners.add(listener); return () => listeners.delete(listener) }, setEnabled: vi.fn(async () => {}), listeners } as any
}

describe("executor IPC is registered before the window can ask", () => {
  const options = (ipcMain: any) => ({ ipcMain, app: { getAppPath: () => APP, isPackaged: true }, getWindow: () => window })

  it("has every handler the moment the gate is installed, before any executor exists", async () => {
    const { handlers, ipcMain } = fakeIpc()
    const dispose = installExecutorIpcGate(options(ipcMain))
    try {
      for (const name of ["get-state", "access-decision", "stop", "set-enabled", "pair", "unpair", "open-permission", "check-permissions", "finish-permission", "acknowledge-stopped-work", "run-handoff", "finish-handoff"]) {
        expect(handlers.has(`executor:${name}`)).toBe(true)
      }
      // The first get-state of a normal start: no error, access shown as off.
      await expect(Promise.resolve(handlers.get("executor:get-state")!(owner))).resolves.toMatchObject({ enabled: false, connection: "stopped", grants: [], requests: [], handoffs: [] })
    } finally { dispose() }
  })

  it("answers from the executor once it attaches, tells the window, and holds other calls until then", async () => {
    const { handlers, ipcMain } = fakeIpc()
    const dispose = installExecutorIpcGate(options(ipcMain))
    try {
      const executor = fakeExecutor()
      const early = Promise.resolve(handlers.get("executor:set-enabled")!(owner, true))
      const detach = await registerExecutorIpc(executor, () => window)
      await early
      expect(executor.setEnabled).toHaveBeenCalledWith(true)
      expect(await handlers.get("executor:get-state")!(owner)).toMatchObject({ enabled: true, connection: "connected" })
      expect(wc.send).toHaveBeenCalledWith("executor:state", expect.objectContaining({ enabled: true }))
      detach()
      expect(executor.listeners.size).toBe(0)
      expect(await handlers.get("executor:get-state")!(owner)).toMatchObject({ enabled: false })
    } finally { dispose() }
  })

  it("keeps refusing a sender that is not the app's own main frame, also before the executor starts", async () => {
    const { handlers, ipcMain } = fakeIpc()
    const dispose = installExecutorIpcGate(options(ipcMain))
    try {
      const foreign = { url: "https://example.com" }
      await expect(Promise.resolve(handlers.get("executor:get-state")!({ sender: { id: 1, mainFrame: foreign }, senderFrame: foreign }))).rejects.toThrow("rejected")
    } finally { dispose() }
  })

  it("without an early gate the executor still registers its own handlers and removes them when it detaches", async () => {
    vi.resetModules()
    const { handlers, ipcMain } = fakeIpc()
    vi.doMock("electron", () => ({ app: { getAppPath: () => APP, isPackaged: true }, ipcMain }))
    const fresh = await import("../ipc")
    const detach = await fresh.registerExecutorIpc(fakeExecutor(), () => window)
    expect(handlers.has("executor:get-state")).toBe(true)
    expect(await handlers.get("executor:get-state")!(owner)).toMatchObject({ enabled: true })
    detach()
    expect(handlers.size).toBe(0)
    vi.doUnmock("electron")
  })
})
