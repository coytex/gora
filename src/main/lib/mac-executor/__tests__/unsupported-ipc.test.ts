import { describe, expect, it } from "vitest"
import { EXECUTOR_IPC_CHANNELS, installUnsupportedExecutorIpc } from "../ipc"

function fakeIpc() {
  const handlers = new Map<string, (event: unknown, value?: unknown) => unknown>()
  return { handlers, ipcMain: { handle: (channel: string, fn: (event: unknown, value?: unknown) => unknown) => { handlers.set(channel, fn) }, removeHandler: (channel: string) => { handlers.delete(channel) } } as any }
}

describe("the executor window API off the Mac", () => {
  it("has a handler for every executor channel, so nothing says «No handler registered»", async () => {
    const { handlers, ipcMain } = fakeIpc()
    const dispose = installUnsupportedExecutorIpc(ipcMain)
    for (const name of ["get-state", "check-permissions", "set-enabled", "pair", "unpair", "stop", "restore", "finish-permission"]) expect(handlers.has(`executor:${name}`)).toBe(true)
    expect(EXECUTOR_IPC_CHANNELS.every(channel => handlers.has(channel))).toBe(true)
    dispose()
    expect(handlers.size).toBe(0)
  })

  it("answers «off» for the state and does nothing for the rest, without throwing", async () => {
    const { handlers, ipcMain } = fakeIpc()
    installUnsupportedExecutorIpc(ipcMain)
    await expect(Promise.resolve(handlers.get("executor:get-state")!({}))).resolves.toMatchObject({ enabled: false, connection: "stopped", grants: [], requests: [], handoffs: [] })
    await expect(Promise.resolve(handlers.get("executor:check-permissions")!({}))).resolves.toBeUndefined()
    await expect(Promise.resolve(handlers.get("executor:set-enabled")!({}, true))).resolves.toBeUndefined()
  })
})
