/**
 * The Preview panel's own door to the iOS Simulator, for the owner at their Mac: no grant (the owner is the one acting; grants are for
 * agents), but the same service, and the same checks on who may call: the app's own main window only. Frames are pushed to that window.
 */
import type { BrowserWindow, IpcMainInvokeEvent } from "electron"
import { z } from "zod"
import { iosExecArgsSchema } from "../../../shared/executor-protocol"
import { assertExecutorOwnerSender } from "../mac-executor/ipc"
import type { FrameStreamer } from "./frames"
import type { IosSimulatorService } from "./service"
import type { IosSetupService } from "./setup"

export const IOS_IPC_CHANNELS = ["iosSimulator:exec", "iosSimulator:frame-start", "iosSimulator:frame-stop", "iosSimulator:setup"] as const
export const IOS_FRAME_EVENT = "iosSimulator:frame"

export interface IosIpcOptions {
  ipcMain: Pick<Electron.IpcMain, "handle" | "removeHandler">
  app: { getAppPath(): string; isPackaged: boolean }
  getWindow: () => BrowserWindow | null
  devRendererUrl?: string
  service: IosSimulatorService
  frames: FrameStreamer
  /** The owner's installer for Xcode, the runtime, idb and permissions (Settings → Эмулятор телефона → iPhone). */
  setup?: IosSetupService
}

const startSchema = z.object({ udid: iosExecArgsSchema.options[2].shape.udid, fps: z.number().min(0.5).max(4).optional() }).strict()

export function registerIosSimulatorIpc(options: IosIpcOptions): () => void {
  const check = (event: unknown) => assertExecutorOwnerSender(event as IpcMainInvokeEvent, options.getWindow(), { appPath: options.app.getAppPath(), packaged: options.app.isPackaged, ...(options.devRendererUrl ? { devRendererUrl: options.devRendererUrl } : {}) })
  const owned = new Set<string>()
  options.ipcMain.handle("iosSimulator:exec", async (event, value) => { check(event); return options.service.exec(value as never) })
  options.ipcMain.handle("iosSimulator:setup", async (event, value) => { check(event); return options.setup ? options.setup.exec(value) : { ok: false as const, code: "FAILED" as const, message: "Setup is not available." } })
  options.ipcMain.handle("iosSimulator:frame-start", (event, value) => {
    check(event)
    const input = startSchema.parse(value)
    const window = options.getWindow()
    if (!window || window.isDestroyed()) return { ok: false as const }
    const send = (payload: unknown) => { if (!window.isDestroyed()) window.webContents.send(IOS_FRAME_EVENT, payload) }
    // The panel may vanish without saying stop (reload, crash, window closed): the stream ends with it.
    const contents = window.webContents
    const release = () => { owned.delete(id); options.frames.stop(id); contents.removeListener("destroyed", release); contents.removeListener("render-process-gone", release); contents.removeListener("did-start-navigation", onNavigate) }
    // Electron passes either a details object or the legacy (url, isInPlace, isMainFrame) arguments; a same-page hash change keeps the stream.
    const onNavigate = (event: unknown, _url?: string, inPlace?: boolean, isMainFrame?: boolean) => {
      const details = event as { isMainFrame?: boolean; isSameDocument?: boolean }
      if ((details?.isMainFrame ?? isMainFrame) === true && (details?.isSameDocument ?? inPlace) !== true) release()
    }
    contents.once("destroyed", release); contents.once("render-process-gone", release); contents.on("did-start-navigation", onNavigate)
    const id = options.frames.start(input.udid, {
      onFrame: (frame) => send({ streamId: id, hash: frame.hash, width: frame.width, height: frame.height, png: frame.png.toString("base64") }),
      onEnd: (code, message) => send({ streamId: id, ended: true, code, message }),
    }, { fps: input.fps })
    owned.add(id)
    return { ok: true as const, streamId: id }
  })
  options.ipcMain.handle("iosSimulator:frame-stop", (event, value) => { check(event); const id = z.string().max(40).parse(value); owned.delete(id); options.frames.stop(id) })
  return () => {
    for (const id of owned) options.frames.stop(id)
    owned.clear()
    for (const channel of IOS_IPC_CHANNELS) options.ipcMain.removeHandler(channel)
  }
}
