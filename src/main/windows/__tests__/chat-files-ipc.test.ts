/**
 * The `chat-files:*` channels: only the app's own pages may call them, input is validated, the window names an
 * asset id (never a Mac path to open), Save As goes through the dialog, and errors reach the window as codes.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ handlers: new Map<string, (event: unknown, raw: unknown) => Promise<unknown>>(), userData: "", fetchStatus: 200 }))
const electron = vi.hoisted(() => ({
  ipcMain: { handle: vi.fn((channel: string, fn: (event: unknown, raw: unknown) => Promise<unknown>) => { state.handlers.set(channel, fn) }) },
  BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
  dialog: { showSaveDialog: vi.fn() },
  session: { defaultSession: { fetch: vi.fn() } },
  shell: { openPath: vi.fn(async () => ""), showItemInFolder: vi.fn() },
}))
vi.mock("electron", () => electron)
vi.mock("../../runtime", () => ({ getRuntime: () => ({ host: { paths: { userData: state.userData } } }) }))
vi.mock("../../server-connection/split/files-transfers", () => ({
  isRunnableName: (name: string) => /\.command$/.test(name),
  markQuarantined: async () => {},
  freeLocalName: async (_dir: string, name: string) => name,
}))

import { registerChatFilesIPC } from "../chat-files-ipc"

const appEvent = { sender: { getURL: () => "file:///app/index.html" } }
const webEvent = { sender: { getURL: () => "https://evil.example/" } }
const call = (channel: string, raw: unknown, event: unknown = appEvent) => state.handlers.get(channel)!(event, raw)

beforeEach(() => {
  state.userData = mkdtempSync(join(tmpdir(), "chat-files-ipc-"))
  state.fetchStatus = 200
  electron.session.defaultSession.fetch.mockReset()
  electron.session.defaultSession.fetch.mockImplementation(async () => new Response("bytes", { status: state.fetchStatus }))
  electron.shell.openPath.mockClear()
  electron.shell.showItemInFolder.mockClear()
  electron.dialog.showSaveDialog.mockReset()
  registerChatFilesIPC()
})
afterEach(() => rmSync(state.userData, { recursive: true, force: true }))

describe("chat-files IPC", () => {
  it("registers the three channels once", () => {
    registerChatFilesIPC()
    expect([...state.handlers.keys()].sort()).toEqual(["chat-files:open", "chat-files:reveal", "chat-files:save-as"])
  })

  it("answers only the app's own pages", async () => {
    await expect(call("chat-files:open", { assetId: "abcd1234", name: "a.txt" }, webEvent)).rejects.toThrow("unavailable")
    expect(electron.session.defaultSession.fetch).not.toHaveBeenCalled()
  })

  it("rejects malformed input", async () => {
    await expect(call("chat-files:open", { name: "a.txt" })).rejects.toThrow("bad_request")
    await expect(call("chat-files:open", { assetId: "x".repeat(65), name: "a.txt" })).rejects.toThrow("bad_request")
    await expect(call("chat-files:reveal", { path: "" })).rejects.toThrow("bad_request")
  })

  it("opens a file through the asset protocol into the cache and shell.openPath", async () => {
    const result = (await call("chat-files:open", { assetId: "abcd1234", name: "a.txt", size: 5 })) as { opened: boolean; path: string }
    expect(electron.session.defaultSession.fetch).toHaveBeenCalledWith("gora-asset://abcd1234", expect.anything())
    expect(result.opened).toBe(true)
    expect(result.path).toBe(join(state.userData, "cache", "chat-files", "abcd1234", "a.txt"))
    expect(electron.shell.openPath).toHaveBeenCalledWith(result.path)
  })

  it("never runs a program: it is revealed in Finder", async () => {
    const result = await call("chat-files:open", { assetId: "abcd1234", name: "go.command" })
    expect(result).toMatchObject({ opened: false, reason: "runnable" })
    expect(electron.shell.openPath).not.toHaveBeenCalled()
    expect(electron.shell.showItemInFolder).toHaveBeenCalled()
  })

  it("passes the main process's error code to the window", async () => {
    state.fetchStatus = 404
    await expect(call("chat-files:open", { assetId: "abcd1234", name: "a.txt" })).rejects.toThrow("not_found")
    await expect(call("chat-files:open", { assetId: "../../etc", name: "a.txt" })).rejects.toThrow("invalid_asset")
  })

  it("saves where the dialog says, and does nothing when it is cancelled", async () => {
    electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true })
    expect(await call("chat-files:save-as", { assetId: "abcd1234", name: "a.txt" })).toEqual({ saved: false })
    expect(electron.session.defaultSession.fetch).not.toHaveBeenCalled()
    const target = join(state.userData, "out", "b.txt")
    electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: target })
    expect(await call("chat-files:save-as", { assetId: "abcd1234", name: "a.txt" })).toEqual({ saved: true, path: target })
  })

  it("reveals only a path it produced itself", async () => {
    expect(await call("chat-files:reveal", { path: "/etc/passwd" })).toEqual({ revealed: false })
    const opened = (await call("chat-files:open", { assetId: "abcd1234", name: "a.txt" })) as { path: string }
    expect(await call("chat-files:reveal", { path: opened.path })).toEqual({ revealed: true })
    expect(electron.shell.showItemInFolder).toHaveBeenCalledWith(opened.path)
  })
})
