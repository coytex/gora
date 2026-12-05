import { useEffect, useMemo, useRef, useState } from "react"
import { resolveContextUsage } from "../../../../shared/context-usage"

export interface ContextTokenData {
  totalInputTokens: number
  totalOutputTokens: number
  totalCostUsd: number
  messageCount: number
  contextWindow: number | null
  estimated: boolean
}

type UsageMessage = { id?: string; role?: string; metadata?: unknown; parts?: unknown[] }

/** While a turn streams, the meter is recomputed at most this often (it used to be once per chunk). */
export const STREAMING_TOKEN_REFRESH_MS = 1500

export function computeContextTokenData(messages: ReadonlyArray<UsageMessage>, provider: string | null | undefined): ContextTokenData {
  const usage = resolveContextUsage(messages, provider)
  return {
    totalInputTokens: usage.tokens,
    totalOutputTokens: usage.outputTokens,
    totalCostUsd: usage.costUsd,
    // Keep this tied to rendered messages for memo comparator stability.
    messageCount: messages.length,
    contextWindow: usage.window,
    estimated: usage.estimated,
  }
}

/**
 * The numbers of the context meter in the composer. `resolveContextUsage` walks every message and, for engines
 * that report no usage, serialises every tool part to estimate; running it per streamed chunk also changed the
 * estimate each time and so re-rendered the whole composer. While streaming the result is reused until the
 * message count changes, or until STREAMING_TOKEN_REFRESH_MS passed. When the
 * stream ends the next render computes it fresh.
 */
export function useContextTokenData(messages: ReadonlyArray<UsageMessage>, provider: string | null | undefined, isStreaming: boolean): ContextTokenData {
  const cache = useRef<{ data: ContextTokenData; at: number; count: number; provider: string | null | undefined } | null>(null)
  // Set when a render reused the cached value: a trailing timer then recomputes it once the throttle has passed
  const reused = useRef(false)
  const [tick, setTick] = useState(0)
  const fresh = useMemo(() => {
    const held = cache.current
    const now = Date.now()
    if (
      isStreaming && held &&
      held.count === messages.length && held.provider === provider &&
      now - held.at < STREAMING_TOKEN_REFRESH_MS
    ) {
      reused.current = true
      return held.data
    }
    reused.current = false
    const data = computeContextTokenData(messages, provider)
    // Same numbers: keep the object, so identity-based consumers stay quiet.
    const kept = held && sameTokenData(held.data, data) ? held.data : data
    cache.current = { data: kept, at: now, count: messages.length, provider }
    return kept
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, provider, isStreaming, tick])
  useEffect(() => {
    const held = cache.current
    if (!isStreaming || !reused.current || !held) return
    const timer = setTimeout(() => setTick((value) => value + 1), Math.max(0, STREAMING_TOKEN_REFRESH_MS - (Date.now() - held.at)) + 10)
    return () => clearTimeout(timer)
  }, [messages, provider, isStreaming, tick])
  return fresh
}

function sameTokenData(a: ContextTokenData, b: ContextTokenData): boolean {
  return a.totalInputTokens === b.totalInputTokens && a.totalOutputTokens === b.totalOutputTokens && a.totalCostUsd === b.totalCostUsd &&
    a.messageCount === b.messageCount && a.contextWindow === b.contextWindow && a.estimated === b.estimated
}
