/**
 * Keystrokes toward the shell. One xterm `onData` per key used to become one
 * React mutation (two re-renders plus a Mutation object kept in the cache for
 * five minutes) and one HTTP POST through the tunnel. Here keys that arrive
 * within a few milliseconds of the previous one are joined into one message, sent through the
 * vanilla client (which the main process forwards over the open WebSocket),
 * and failures go to one handler.
 *
 * Order: batches are handed to `send` in the order they were typed and the
 * transport keeps that order (same IPC channel, same socket). Nothing waits
 * for an acknowledgement, because that would add a round trip to every key
 * typed while another is in flight.
 */
export const INPUT_COALESCE_MS = 4

export interface TerminalInputSender {
  /** Queue input; it goes out after the coalescing window. */
  write(data: string): void
  /** Send what is queued now. */
  flush(): void
  /** Drop what is queued and stop. */
  dispose(): void
}

export function createTerminalInput(options: {
  send: (data: string) => Promise<unknown>
  /** `data` is the batch that failed (the caller may resend it). */
  onError: (error: unknown, data: string) => void
  delayMs?: number
  /** Keys that could not be sent earlier: taken back and put in front of the next batch, so the order stays the typed one. */
  takeHeld?: () => string
}): TerminalInputSender {
  const delayMs = options.delayMs ?? INPUT_COALESCE_MS
  let pending = ""
  let timer: ReturnType<typeof setTimeout> | null = null
  let disposed = false
  let lastSentAt = Number.NEGATIVE_INFINITY

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (pending.length === 0 || disposed) return
    const data = (options.takeHeld?.() ?? "") + pending
    pending = ""
    lastSentAt = Date.now()
    let result: Promise<unknown>
    try {
      result = options.send(data)
    } catch (error) {
      options.onError(error, data)
      return
    }
    result.catch((error) => options.onError(error, data))
  }

  return {
    write(data) {
      if (disposed || data.length === 0) return
      pending += data
      if (timer !== null) return
      // Leading edge: a key typed after a pause goes out at once; only keys that follow within the window are joined.
      const sinceLast = Date.now() - lastSentAt
      if (sinceLast >= delayMs) flush()
      else timer = setTimeout(flush, delayMs - sinceLast)
    },
    flush,
    dispose() {
      disposed = true
      pending = ""
      if (timer !== null) clearTimeout(timer)
      timer = null
    },
  }
}
