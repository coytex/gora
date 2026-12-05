/**
 * Starts the performance log of the desktop app (./perf-log.ts): the
 * renderer's batches, the main process's own event-loop delay, and how long
 * a window stayed unresponsive.
 */
import { app, ipcMain, shell, type IpcMainEvent } from "electron"
import { existsSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { monitorEventLoopDelay } from "node:perf_hooks"
import { PERF_LOG_CHANNEL } from "../../../shared/perf-log"
import { isTrustedControlIpcUrl } from "../ipc-security"
import { IS_DEV } from "../../constants"
import { LOOP_REPORT_MS, LOOP_RESOLUTION_MS, createPerfLogWriter, describeLoopDelay, perfLogLocation, writeRendererBatch, type PerfLogWriter } from "./perf-log"

let started = false

/** Only the app's own page, in a window's main frame, may write to the log or open its folder. */
function isAppPage(event: IpcMainEvent): boolean {
  const frame = event.senderFrame
  if (!frame || frame !== event.sender.mainFrame) return false
  return isTrustedControlIpcUrl(frame.url, {
    trustedRendererFilePaths: [join(app.getAppPath(), "out", "renderer", "index.html")],
    devRendererUrl: app.isPackaged ? null : process.env.ELECTRON_RENDERER_URL,
  })
}

async function revealLog(writer: PerfLogWriter): Promise<void> {
  await writer.flush()
  mkdirSync(writer.dir, { recursive: true })
  if (existsSync(writer.file)) shell.showItemInFolder(writer.file)
  else await shell.openPath(writer.dir)
}

/** Call once, before the first window is created. A failure here never stops the app. */
export function startPerfLog(): void {
  if (started) return
  started = true
  try {
    const writer = createPerfLogWriter(perfLogLocation({ logsDir: app.getPath("logs"), userDataDir: process.env.GORA_USER_DATA_DIR, dev: IS_DEV }))
    writer.write("main", { kind: "start", v: app.getVersion(), pid: process.pid })

    ipcMain.on(PERF_LOG_CHANNEL, (event, message: unknown) => {
      if (!isAppPage(event)) return
      const type = (message as { type?: unknown } | null | undefined)?.type
      if (type === "batch") writeRendererBatch(writer, message, event.sender.id)
      else if (type === "reveal") void revealLog(writer).catch(() => {})
    })

    const loop = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS })
    loop.enable()
    setInterval(() => {
      const delay = describeLoopDelay(loop)
      loop.reset()
      if (delay) writer.write("main", delay)
    }, LOOP_REPORT_MS).unref()

    app.on("web-contents-created", (_event, contents) => {
      if (contents.getType() !== "window") return
      let since = 0
      contents.on("unresponsive", () => {
        since = Date.now()
        writer.write("main", { kind: "unresponsive", wc: contents.id })
      })
      contents.on("responsive", () => {
        if (!since) return
        writer.write("main", { kind: "responsive", wc: contents.id, ms: Date.now() - since })
        since = 0
      })
      contents.on("render-process-gone", (_gone, details) => {
        writer.write("main", { kind: "render-gone", wc: contents.id, reason: details.reason })
      })
    })
    app.on("will-quit", () => writer.flushSync())
  } catch (error) {
    console.warn("[perf] performance log not started:", error instanceof Error ? error.message : error)
  }
}
