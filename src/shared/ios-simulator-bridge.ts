import type { IosErrorCode, IosExecArgs, IosExecOutcome, IosSetupArgs, IosSetupOutcome } from "./executor-protocol/ios"

/** One pushed frame of the Preview panel's iPhone mode (png as base64), or the end of its stream. */
export interface IosFrameEvent {
  streamId: string
  hash?: string
  width?: number
  height?: number
  png?: string
  ended?: boolean
  code?: IosErrorCode
  message?: string
}

/** `window.iosSimulator`: the owner's own door to the Simulator, on the Mac only (the preload exposes it on macOS). */
export interface IosSimulatorBridge {
  exec(args: IosExecArgs): Promise<IosExecOutcome>
  /** The owner's installer: Xcode, the iOS runtime, a simulator, idb, Accessibility. Never offered to agents. */
  setup(args: IosSetupArgs): Promise<IosSetupOutcome>
  startFrames(udid: string, fps?: number): Promise<{ ok: true; streamId: string } | { ok: false }>
  stopFrames(streamId: string): Promise<void>
  onFrame(callback: (event: IosFrameEvent) => void): () => void
}
