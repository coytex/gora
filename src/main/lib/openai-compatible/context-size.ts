import { isDemoMode } from "../demo"
import type { StoredOpenAICompatibleProvider } from "../provider-credentials"
import { isLoopbackHostname } from "../network-policy"
import { boundedJson } from "./config"

/** A server on this machine or its network (loopback, private ranges, a docker/LAN name without a domain): local models run on slow CPUs. */
export function isLocalBaseUrl(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, "").toLowerCase()
    if (isLoopbackHostname(host)) return true
    if (/^(10|127)\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^169\.254\./.test(host)) return true
    if (/^(fc|fd)[0-9a-f]{2}:/.test(host) || /^fe80:/.test(host)) return true
    return (!host.includes(".") && !host.includes(":")) || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".lan")
  } catch {
    return false
  }
}

const contextCache = new Map<string, { at: number; size: number | null }>()
const CONTEXT_CACHE_MS = 10 * 60_000

/**
 * The context size (tokens) a llama.cpp server runs with: `/props` → `default_generation_settings.n_ctx`.
 * Any other server, an error or a timeout gives null (the caller assumes a safe default). Cached per address.
 */
export async function probeOpenAICompatibleContextSize(
  provider: Pick<StoredOpenAICompatibleProvider, "baseUrl" | "apiKey">,
  request: typeof fetch = fetch,
  options: { timeoutMs?: number; now?: number } = {},
): Promise<number | null> {
  if (isDemoMode()) return null
  const now = options.now ?? Date.now()
  const hit = contextCache.get(provider.baseUrl)
  if (hit && now - hit.at < CONTEXT_CACHE_MS) return hit.size
  let size: number | null = null
  try {
    const origin = new URL(provider.baseUrl).origin
    const response = await request(`${origin}/props`, {
      headers: { Accept: "application/json", ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}) },
      redirect: "error",
      signal: AbortSignal.timeout(options.timeoutMs ?? 1500),
    })
    if (response.ok) {
      const payload = await boundedJson(response) as { default_generation_settings?: { n_ctx?: unknown }; n_ctx?: unknown }
      const n = Number(payload?.default_generation_settings?.n_ctx ?? payload?.n_ctx)
      size = Number.isFinite(n) && n >= 512 ? Math.floor(n) : null
    } else await response.body?.cancel().catch(() => {})
  } catch {
    size = null
  }
  contextCache.set(provider.baseUrl, { at: now, size })
  return size
}

export function resetContextSizeCacheForTests() { contextCache.clear() }
