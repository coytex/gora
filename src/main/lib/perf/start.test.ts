import { EventEmitter } from "node:events"
import { readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { PERF_LOG_CHANNEL } from "../../../shared/perf-log"

const fake = await vi.hoisted(async () => {
  const { EventEmitter: Emitter } = await import("node:events")
  const { mkdtempSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const path = await import("node:path")
  const root = mkdtempSync(path.join(tmpdir(), "gora-perf-start-"))
  const logs = path.join(root, "Logs", "Gora")
  const app = Object.assign(new Emitter(), {
    isPackaged: true,
    getPath: (name: string) => (name === "logs" ? logs : ""),
    getAppPath: () => "/Applications/Gora.app/Contents/Resources/app.asar",
    getVersion: () => "0.9.1",
  })
  return { app, ipcMain: new Emitter(), shell: { showItemInFolder: vi.fn(), openPath: vi.fn(async () => "") }, root, logs }
})
vi.mock("electron", () => ({ app: fake.app, ipcMain: fake.ipcMain, shell: fake.shell }))

import { perfLogLocation } from "./perf-log"
import { startPerfLog } from "./start"

const APP_PAGE = "file:///Applications/Gora.app/Contents/Resources/app.asar/out/renderer/index.html"
const file = join(fake.logs, "perf.log")
const lines = () => readFileSync(file, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>)
/** `will-quit` appends what is pending synchronously: no waiting for the write delay. */
const written = () => {
  fake.app.emit("will-quit")
  return lines().map(({ t: _t, ...rest }) => rest)
}

function sender(url: string, options: { subframe?: boolean; id?: number } = {}) {
  const mainFrame = { url }
  return { sender: { id: options.id ?? 5, mainFrame }, senderFrame: options.subframe ? { url } : mainFrame }
}
function webContents(id: number, type = "window") {
  return Object.assign(new EventEmitter(), { id, getType: () => type })
}

describe("where the performance log goes", () => {
  it("the installed app uses perf.log in the logs folder; a dev run perf-dev.log; an isolated profile its own folder", () => {
    expect(perfLogLocation({ logsDir: "/L", dev: false })).toEqual({ dir: "/L", name: "perf.log" })
    expect(perfLogLocation({ logsDir: "/L", dev: true })).toEqual({ dir: "/L", name: "perf-dev.log" })
    expect(perfLogLocation({ logsDir: "/L", userDataDir: "/P", dev: false })).toEqual({ dir: join("/P", "logs"), name: "perf.log" })
    expect(perfLogLocation({ logsDir: "/L", userDataDir: "/P", dev: true })).toEqual({ dir: join("/P", "logs"), name: "perf.log" })
  })
})

describe("desktop performance log wiring", () => {
  beforeAll(() => {
    startPerfLog()
    startPerfLog() // a second call registers nothing twice
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  afterAll(() => {
    rmSync(fake.root, { recursive: true, force: true })
  })

  it("starts with a line naming the build, on one channel", () => {
    expect(fake.ipcMain.listenerCount(PERF_LOG_CHANNEL)).toBe(1)
    expect(fake.app.listenerCount("web-contents-created")).toBe(1)
    expect(written()).toEqual([{ src: "main", kind: "start", v: "0.9.1", pid: process.pid }])
  })

  it("writes batches from the app's page only", () => {
    fake.ipcMain.emit(PERF_LOG_CHANNEL, sender(APP_PAGE, { id: 5 }), { type: "batch", events: [{ t: 1, kind: "longtask", ms: 640, text: "never written" }] })
    // Not the app's page, not its main frame, or a frame that is already gone: ignored.
    fake.ipcMain.emit(PERF_LOG_CHANNEL, sender("https://example.com/"), { type: "batch", events: [{ t: 2, kind: "longtask", ms: 111 }] })
    fake.ipcMain.emit(PERF_LOG_CHANNEL, sender(APP_PAGE, { subframe: true }), { type: "batch", events: [{ t: 3, kind: "longtask", ms: 222 }] })
    fake.ipcMain.emit(PERF_LOG_CHANNEL, { sender: { id: 9, mainFrame: { url: APP_PAGE } }, senderFrame: null }, { type: "batch", events: [{ t: 4, kind: "longtask", ms: 333 }] })
    fake.ipcMain.emit(PERF_LOG_CHANNEL, sender(APP_PAGE), { type: "something-else" })
    expect(written().slice(1)).toEqual([{ src: "renderer", kind: "longtask", ms: 640, wc: 5 }])
  })

  it("records how long a window stayed unresponsive, and a renderer that died", () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const before = written().length
    const contents = webContents(5)
    const preview = webContents(6, "webview")
    fake.app.emit("web-contents-created", {}, contents)
    fake.app.emit("web-contents-created", {}, preview)
    expect(preview.listenerCount("unresponsive")).toBe(0)

    contents.emit("responsive") // without a hang before it: nothing
    contents.emit("unresponsive")
    vi.setSystemTime(Date.now() + 12_500)
    contents.emit("responsive")
    contents.emit("render-process-gone", {}, { reason: "oom", exitCode: 9 })
    expect(written().slice(before)).toEqual([
      { src: "main", kind: "unresponsive", wc: 5 },
      { src: "main", kind: "responsive", wc: 5, ms: 12_500 },
      { src: "main", kind: "render-gone", wc: 5, reason: "oom" },
    ])
  })

  it("«Диагностика» reveals the log in its folder, for the app page only", async () => {
    fake.ipcMain.emit(PERF_LOG_CHANNEL, sender("https://example.com/"), { type: "reveal" })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(fake.shell.showItemInFolder).not.toHaveBeenCalled()
    fake.ipcMain.emit(PERF_LOG_CHANNEL, sender(APP_PAGE), { type: "reveal" })
    await vi.waitFor(() => expect(fake.shell.showItemInFolder).toHaveBeenCalledWith(file), { timeout: 2_000 })
    expect(fake.shell.openPath).not.toHaveBeenCalled()
  })
})
