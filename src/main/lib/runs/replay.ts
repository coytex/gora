/**
 * Replay of a run's persisted events to a viewer that is catching up
 * (`RunRegistry.attach`).
 *
 * A long run is tens of thousands of `run_events` rows. Sent one frame per
 * row in a single synchronous loop, a reconnect blocks the process's only JS
 * thread for hundreds of milliseconds and floods the socket the terminal
 * shares. So the replay is read in pages of `REPLAY_PAGE_ROWS` (the registry
 * yields to the event loop between pages) and compacted on the way out:
 *
 *  - consecutive deltas of the same stream (text, reasoning, tool input)
 *    become one event carrying the last row's `seq`, up to
 *    `REPLAY_MAX_MERGED_BYTES` each;
 *  - a `message-metadata` row equal to the previous one of the same message is
 *    skipped (older runs stored one per delta).
 *
 * A viewer's cursor is the newest `seq` it applied, so merged and skipped
 * rows never come back: a re-attach asks for `seq > cursor`.
 */
import type { UIMessageChunk } from "../claude/types"
import { isDeltaChunk, mergeDeltaChunks } from "./sink"

export const REPLAY_PAGE_ROWS = 500
export const REPLAY_MAX_MERGED_BYTES = 64 * 1024

export interface ReplayRow {
  seq: number
  type: string
  payload: string
}

export interface ReplayCompactor {
  /** Feed the next persisted row (ascending `seq`). */
  push(row: ReplayRow): void
  /** Emit the delta still being merged, if any. */
  flush(): void
}

export function createReplayCompactor(emit: (seq: number, chunk: UIMessageChunk) => void): ReplayCompactor {
  let held: { seq: number; chunk: UIMessageChunk; bytes: number } | null = null
  let lastMetadata: string | null = null

  const flush = () => {
    if (!held) return
    const { seq, chunk } = held
    held = null
    emit(seq, chunk)
  }

  return {
    flush,
    push: (row) => {
      if (row.type === "message-metadata") {
        // The payload is the whole chunk as JSON: equal text, equal metadata.
        if (row.payload === lastMetadata) return
        lastMetadata = row.payload
      } else if (row.type === "start") {
        lastMetadata = null
      }
      const chunk = JSON.parse(row.payload) as UIMessageChunk
      if (held) {
        const merged = held.bytes < REPLAY_MAX_MERGED_BYTES ? mergeDeltaChunks(held.chunk, chunk) : null
        if (merged) {
          held = { seq: row.seq, chunk: merged, bytes: held.bytes + row.payload.length }
          return
        }
        flush()
      }
      if (isDeltaChunk(chunk)) held = { seq: row.seq, chunk, bytes: row.payload.length }
      else emit(row.seq, chunk)
    },
  }
}
