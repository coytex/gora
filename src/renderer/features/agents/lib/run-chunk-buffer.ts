/**
 * Coalesces a run's stream chunks before they reach the AI SDK Chat.
 *
 * The Chat deep-clones the whole streaming message for every chunk it applies
 * (`ReactChatState.replaceMessage` → `structuredClone`); `experimental_throttle`
 * only throttles the React callback after the clone. A turn that already holds
 * megabytes of tool output therefore pays that clone 100-400 times a second
 * while text, reasoning or a tool input streams. Here the chunks that only
 * append to something wait up to `waitMs` and leave as one:
 *
 *  - `text-delta` / `reasoning-delta` with the same `id` and `tool-input-delta`
 *    with the same `toolCallId` are concatenated while nothing else came
 *    between them;
 *  - `message-metadata` chunks fold into one, sent after the deltas of the same
 *    window. The SDK applies metadata to `message.metadata` and deltas to
 *    parts, so the two commute; several metadata chunks fold with the SDK's
 *    own deep merge, and one that cannot be folded exactly is sent on its own;
 *  - any other chunk (starts, ends, tool input/output, steps, errors, finish)
 *    first releases what waited, in arrival order, and then goes out itself.
 *
 * The first chunk after a quiet period is not delayed: a window opens only
 * once something was released less than `waitMs` ago.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type UIMessageChunk = any

/** How long appended text may wait for more of the same before the Chat sees it. */
export const RUN_CHUNK_COALESCE_MS = 50

export interface RunChunkBuffer {
  push(chunk: UIMessageChunk): void
  /** Release everything that waits, now. */
  flush(): void
  /** Forget what waits: the consumer must not be written to any more. */
  discard(): void
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !(value instanceof RegExp)
  )
}

/**
 * `next` applied after `prev`, as one object the SDK's `mergeObjects` can apply
 * in a single step. Null when no such object exists: a key that `prev` sets to
 * a non-object and `next` to an object replaces whatever the message held, and
 * a single merge would instead merge into it.
 */
export function foldMessageMetadata(prev: unknown, next: unknown): unknown | null {
  if (!isPlainObject(prev) || !isPlainObject(next)) return null
  const folded: Record<string, unknown> = { ...prev }
  for (const key of Object.keys(next)) {
    // The SDK's merge skips these as well.
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue
    const value = next[key]
    if (value === undefined) continue
    const before = prev[key]
    if (isPlainObject(value)) {
      if (before === undefined) {
        folded[key] = value
        continue
      }
      const inner = foldMessageMetadata(before, value)
      if (inner === null) return null
      folded[key] = inner
    } else {
      folded[key] = value
    }
  }
  return folded
}

function deltaTarget(chunk: UIMessageChunk): string | null {
  switch (chunk?.type) {
    case "text-delta":
    case "reasoning-delta":
      return typeof chunk.id === "string" && typeof chunk.delta === "string" ? chunk.id : null
    case "tool-input-delta":
      return typeof chunk.toolCallId === "string" && typeof chunk.inputTextDelta === "string" ? chunk.toolCallId : null
    default:
      return null
  }
}

function appendDelta(first: UIMessageChunk, second: UIMessageChunk): UIMessageChunk {
  if (first.type === "tool-input-delta") {
    return { ...first, inputTextDelta: first.inputTextDelta + second.inputTextDelta }
  }
  const merged = { ...first, delta: first.delta + second.delta }
  // The SDK keeps the newest provider metadata a delta carried.
  if (second.providerMetadata != null) merged.providerMetadata = second.providerMetadata
  return merged
}

export function createRunChunkBuffer(
  emit: (chunk: UIMessageChunk) => void,
  waitMs: number = RUN_CHUNK_COALESCE_MS,
): RunChunkBuffer {
  let deltas: UIMessageChunk[] = []
  let metadata: UIMessageChunk | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let releasedAt = Number.NEGATIVE_INFINITY

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (deltas.length === 0 && metadata === null) return
    const waiting = metadata === null ? deltas : [...deltas, metadata]
    deltas = []
    metadata = null
    releasedAt = Date.now()
    for (const chunk of waiting) emit(chunk)
  }

  const schedule = () => {
    if (timer !== null) return
    const wait = Math.min(waitMs, releasedAt + waitMs - Date.now())
    if (wait <= 0) flush()
    else timer = setTimeout(flush, wait)
  }

  return {
    push(chunk) {
      if (waitMs <= 0) {
        emit(chunk)
        return
      }
      if (chunk?.type === "message-metadata") {
        const folded = metadata === null ? null : foldMessageMetadata(metadata.messageMetadata, chunk.messageMetadata)
        if (metadata !== null && folded === null) deltas.push(metadata)
        metadata = folded === null ? chunk : { ...chunk, messageMetadata: folded }
        schedule()
        return
      }
      const target = deltaTarget(chunk)
      if (target === null) {
        flush()
        emit(chunk)
        return
      }
      const last = deltas[deltas.length - 1]
      if (last && last.type === chunk.type && deltaTarget(last) === target) {
        deltas[deltas.length - 1] = appendDelta(last, chunk)
      } else {
        deltas.push(chunk)
      }
      schedule()
    },
    flush,
    discard() {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      deltas = []
      metadata = null
    },
  }
}
