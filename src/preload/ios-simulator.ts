import type { IpcRenderer } from "electron"
import type { IosFrameEvent, IosSimulatorBridge } from "../shared/ios-simulator-bridge"

/** Expose as window.iosSimulator in the trusted preload, on macOS only. Raw channel names stay private. */
export function createIosSimulatorPreloadBridge(ipc: Pick<IpcRenderer, "invoke" | "on" | "removeListener">): IosSimulatorBridge {
  return {
    exec: (args) => ipc.invoke("iosSimulator:exec", args),
    setup: (args) => ipc.invoke("iosSimulator:setup", args),
    startFrames: (udid, fps) => ipc.invoke("iosSimulator:frame-start", { udid, ...(fps ? { fps } : {}) }),
    stopFrames: (streamId) => ipc.invoke("iosSimulator:frame-stop", streamId),
    onFrame: (callback) => {
      const listener = (_event: unknown, payload: IosFrameEvent) => callback(payload)
      ipc.on("iosSimulator:frame", listener)
      return () => ipc.removeListener("iosSimulator:frame", listener)
    },
  }
}
