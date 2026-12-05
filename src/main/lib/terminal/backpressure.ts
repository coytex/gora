/**
 * Backpressure for terminal output toward one subscriber.
 *
 * Over the tunnel the downlink is far slower than a PTY can write (`yes`,
 * `cat bigfile`): without a brake the server queues megabytes and the screen
 * runs seconds behind, and Ctrl+C cannot cancel what is already queued. When
 * the backlog passes PAUSE_ABOVE_BYTES the PTY is paused (the shell blocks on
 * its next write, Ctrl+C still arrives); it runs again when the backlog drains
 * below RESUME_BELOW_BYTES.
 *
 * The backlog is the larger of two measures. `ws.bufferedAmount` is what Node
 * has not handed to the kernel yet; but a loopback socket toward sshd holds
 * several more megabytes in kernel buffers that bufferedAmount never shows
 * (measured: the pause only kicked in after ~8 MB, 20 s of tunnel), so the
 * renderer also acknowledges what it has received (`terminal.ack`) and the
 * unacknowledged characters count as backlog too.
 */
export const PAUSE_ABOVE_BYTES = 524_288
export const RESUME_BELOW_BYTES = 131_072
export const DRAIN_POLL_MS = 50

export interface Backpressure {
  /** Call after every chunk handed to the socket. */
  check(): void
  /** Resume the PTY (if paused) and stop polling. */
  dispose(): void
}

export function createBackpressure(options: {
  /** Bytes queued on the subscriber's socket (`ws.bufferedAmount`); 0 when unknown. */
  getBuffered: () => number
  pause: () => void
  resume: () => void
  pauseAbove?: number
  resumeBelow?: number
  pollMs?: number
}): Backpressure {
  const pauseAbove = options.pauseAbove ?? PAUSE_ABOVE_BYTES
  const resumeBelow = options.resumeBelow ?? RESUME_BELOW_BYTES
  const pollMs = options.pollMs ?? DRAIN_POLL_MS
  let paused = false
  let timer: ReturnType<typeof setInterval> | null = null

  const stopPolling = () => {
    if (timer !== null) clearInterval(timer)
    timer = null
  }

  const check = () => {
    const buffered = options.getBuffered()
    if (!paused && buffered > pauseAbove) {
      paused = true
      options.pause()
      if (timer === null) timer = setInterval(check, pollMs)
    } else if (paused && buffered < resumeBelow) {
      paused = false
      stopPolling()
      options.resume()
    }
  }

  return {
    check,
    dispose() {
      stopPolling()
      if (paused) {
        paused = false
        options.resume()
      }
    },
  }
}

/** Property under which the WebSocket transport leaves its socket on the tRPC context. */
const SOCKET_KEY = "__wsSocket"

/** WebSocket transport: remember the connection's socket on its context so streams can read its send buffer. */
export function attachSocket<T extends object>(ctx: T, socket: { bufferedAmount: number }): T {
  return Object.assign(ctx, { [SOCKET_KEY]: socket })
}

/** Bytes queued toward the caller's socket; 0 for callers without one (Electron IPC, tests). */
export function bufferedAmountOf(ctx: unknown): number {
  const socket = (ctx as Record<string, { bufferedAmount?: number } | undefined> | null)?.[SOCKET_KEY]
  return typeof socket?.bufferedAmount === "number" ? socket.bufferedAmount : 0
}

/** The caller's socket (null for callers without one: Electron IPC, tests); identifies whose subscription an ack belongs to. */
export function socketOf(ctx: unknown): object | null {
  const socket = (ctx as Record<string, object | undefined> | null)?.[SOCKET_KEY]
  return socket && typeof socket === "object" ? socket : null
}
