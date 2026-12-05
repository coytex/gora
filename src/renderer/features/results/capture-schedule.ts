/**
 * The desktop's part of «Было/Стало» pictures is a fallback: it works only when the server says it cannot take them
 * itself (no working Chromium) and the owner has not turned the pictures off. Pure rules, no React.
 */

/** At least this long between two jobs (the main process enforces the same gap). */
export const CAPTURE_GAP_MS = 60_000

export interface CaptureMode {
  /** The server takes the pictures. */
  server: boolean
  /** The owner's switch. */
  autoShots: boolean
}

/** Does this desktop take pictures at all? Unknown (not answered yet) means no. */
export function fallbackCaptureOn(mode: CaptureMode | undefined, desktop: boolean): boolean {
  return desktop && !!mode && !mode.server && mode.autoShots
}

export type CaptureStop = { kind: "wait"; waitMs: number } | { kind: "cancelled" } | { kind: "failed" }

/** What a failed `previewHost.snap` means: not now (the owner is active or the gap is not over), stopped on purpose, or really failed. */
export function classifyCaptureError(error: unknown): CaptureStop {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : ""
  const wait = /capture-wait:([a-z-]+):(\d+)/.exec(message)
  if (wait) return { kind: "wait", waitMs: Math.min(10 * 60_000, Math.max(5_000, Number(wait[2]))) }
  if (message.includes("capture-cancelled")) return { kind: "cancelled" }
  return { kind: "failed" }
}
