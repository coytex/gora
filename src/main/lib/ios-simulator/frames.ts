/**
 * The panel's live picture: repeated simctl screenshots at a bounded rate, sending a frame only when the picture changed.
 * (ScreenCaptureKit would be smoother but needs the screen-recording permission and a native helper; simctl needs neither.)
 */
import { IOS_FRAME_MAX_FPS, IOS_FRAME_MIN_INTERVAL_MS, type IosErrorCode } from "../../../shared/executor-protocol"
import { IosError } from "./errors"
import type { IosSimulatorService } from "./service"

export interface FrameSink {
  onFrame(frame: { hash: string; width: number; height: number; png: Buffer }): void
  /** The stream ended on its own: the device went away or kept failing. */
  onEnd(code: IosErrorCode, message?: string): void
}

export interface FrameStreamer {
  start(udid: string, sink: FrameSink, options?: { fps?: number }): string
  stop(id: string): void
  stopAll(): void
  active(): number
}

/** A stream whose picture has not changed for this long ends by itself (a panel that went away without saying so). */
export const FRAME_IDLE_LIMIT_MS = 20 * 60_000

export function createFrameStreamer(deps: { service: Pick<IosSimulatorService, "frame">; now(): number; sleep(ms: number): Promise<void> }): FrameStreamer {
  const streams = new Map<string, { udid: string; stopped: boolean }>()
  let counter = 0
  return {
    start(udid, sink, options = {}) {
      // One stream per device: a new panel replaces the old one.
      for (const [id, stream] of streams) if (stream.udid === udid) { stream.stopped = true; streams.delete(id) }
      const id = `fs-${++counter}`
      const state = { udid, stopped: false }
      streams.set(id, state)
      const fps = Math.min(IOS_FRAME_MAX_FPS, Math.max(0.5, options.fps ?? 2))
      const base = Math.max(IOS_FRAME_MIN_INTERVAL_MS, Math.round(1000 / fps))
      void (async () => {
        let hash: string | undefined, idle = 0, failures = 0, lastChange = deps.now()
        while (!state.stopped) {
          const started = deps.now()
          try {
            const frame = await deps.service.frame(udid, hash)
            failures = 0
            if (state.stopped) break
            if (frame.changed) { hash = frame.hash; idle = 0; lastChange = deps.now(); sink.onFrame(frame) } else idle++
            if (deps.now() - lastChange > FRAME_IDLE_LIMIT_MS) { if (!state.stopped) sink.onEnd("IOS_TIMEOUT", "The picture did not change for 20 minutes; the live view stopped."); break }
          } catch (error) {
            const code = error instanceof IosError ? error.code : "IOS_FAILED"
            // A device that is gone or shut down ends the stream at once; anything else gets three tries.
            if (code === "NOT_BOOTED" || code === "NO_DEVICE" || code === "NO_XCODE" || code === "NO_RUNTIME" || ++failures >= 3) {
              if (!state.stopped) sink.onEnd(code, error instanceof Error ? error.message : undefined)
              break
            }
          }
          // A still screen is asked for less and less often, up to four times slower.
          const interval = base * (idle > 8 ? 4 : idle > 3 ? 2 : 1)
          await deps.sleep(Math.max(0, interval - (deps.now() - started)))
        }
        if (streams.get(id) === state) streams.delete(id)
      })()
      return id
    },
    stop(id) { const stream = streams.get(id); if (stream) { stream.stopped = true; streams.delete(id) } },
    stopAll() { for (const stream of streams.values()) stream.stopped = true; streams.clear() },
    active: () => streams.size,
  }
}
