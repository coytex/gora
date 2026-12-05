/**
 * Helpers for engines that stream an AI SDK UI message stream into a durable
 * run (Codex and the ACP engines, server-runtime slice S12).
 */

/** How long a cancelled turn may take to settle its UI stream (persist the partial message). */
export const CANCELLED_STREAM_SETTLE_MS = 5_000

/**
 * After an abort, let the UI message stream reach its finish hook — that is
 * where the engine persists the partial assistant message — before the engine
 * returns, so the run's terminal `finish` event follows the transcript save.
 * The AI SDK runs that hook from the stream's flush (and cancel), which only
 * happens once the queued chunks are consumed, hence the drain. Bounded: a
 * provider that never closes its stream must not hold the cancel.
 */
export async function settleCancelledUiStream(
  reader: ReadableStreamDefaultReader<unknown>,
  settleMs = CANCELLED_STREAM_SETTLE_MS,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const drained = (async () => {
    while (true) {
      const { done } = await reader.read()
      if (done) return true
    }
  })().catch(() => false)
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), settleMs)
  })
  try {
    const settled = await Promise.race([drained, timedOut])
    if (!settled) reader.cancel().catch(() => undefined)
    return settled
  } finally {
    if (timer) clearTimeout(timer)
  }
}
