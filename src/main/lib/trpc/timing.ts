/**
 * Slow-call log for tRPC procedures: path, duration and an approximate result
 * size for every query or mutation that takes `SLOW_CALL_MS` or longer. Never
 * inputs, results or error text. One process serves every client on a single
 * JS thread, so a slow or heavy procedure is felt by all of them (terminal
 * echo included); this names it.
 */
export const SLOW_CALL_MS = 100

const SIZE_NODE_BUDGET = 20_000

/**
 * Rough serialized size of a procedure result, in characters: string lengths
 * plus a few bytes per key and scalar. Visits at most `maxNodes` values
 * (`truncated` when there were more), so sizing a large result stays cheap;
 * the bulk of one (transcripts, file contents) is a few long strings.
 */
export function approximateSize(value: unknown, maxNodes = SIZE_NODE_BUDGET): { chars: number; truncated: boolean } {
  let chars = 0
  let nodes = 0
  let truncated = false
  const stack: unknown[] = [value]
  const push = (item: unknown) => {
    if (stack.length + nodes < maxNodes) stack.push(item)
    else truncated = true
  }
  while (stack.length > 0) {
    const current = stack.pop()
    nodes += 1
    if (typeof current === "string") chars += current.length + 2
    else if (typeof current === "number" || typeof current === "bigint") chars += 8
    else if (typeof current === "boolean" || current === null) chars += 4
    else if (typeof current !== "object") continue
    else if (current instanceof Date) chars += 26
    else if (ArrayBuffer.isView(current)) chars += current.byteLength
    else if (Array.isArray(current)) {
      chars += 2
      for (const item of current) {
        if (truncated) break
        push(item)
      }
    } else if (current instanceof Map || current instanceof Set) {
      for (const item of current.values()) {
        if (truncated) break
        push(item)
      }
    } else {
      for (const key in current as Record<string, unknown>) {
        if (truncated) break
        chars += key.length + 3
        push((current as Record<string, unknown>)[key])
      }
    }
  }
  return { chars, truncated }
}

function formatSize(chars: number): string {
  if (chars >= 1_000_000) return `${(chars / 1_000_000).toFixed(1)}MB`
  if (chars >= 1_000) return `${(chars / 1_000).toFixed(1)}KB`
  return `${chars}B`
}

/** Log line for a finished call, or null when it was fast. */
export function slowCallLine(call: {
  path: string
  type: string
  durationMs: number
  ok: boolean
  data?: unknown
}): string | null {
  if (call.durationMs < SLOW_CALL_MS) return null
  let outcome = "error"
  if (call.ok) {
    const size = approximateSize(call.data)
    outcome = `~${formatSize(size.chars)}${size.truncated ? "+" : ""}`
  }
  return `[perf] slow ${call.type} ${call.path} ${Math.round(call.durationMs)}ms ${outcome}`
}
