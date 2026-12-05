import type { IpcRenderer } from "electron"
import { PERF_LOG_CHANNEL, type PerfLogMessage } from "../shared/perf-log"

/** The performance log of this Mac's app (src/main/lib/perf): one channel, nothing comes back. */
export interface GoraPerfApi {
  /** A batch of events from src/renderer/lib/perf; the main process checks every field again. */
  send(events: unknown[]): void
  /** Show the log folder in the file manager. */
  revealLog(): void
}

export function createPerfPreloadApi(ipc: Pick<IpcRenderer, "send">): GoraPerfApi {
  const post = (message: PerfLogMessage) => ipc.send(PERF_LOG_CHANNEL, message)
  return {
    send: (events) => post({ type: "batch", events }),
    revealLog: () => post({ type: "reveal" }),
  }
}

declare global {
  interface Window {
    /** Present in the desktop app; absent in tests and plain browsers. */
    goraPerf?: GoraPerfApi
  }
}
