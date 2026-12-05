/**
 * A health probe for providers that run on this machine or network (a llama.cpp container Gora manages, a LAN server).
 * A connection that is gone (container removed, port closed) must never be handed work: the routing walks on to the next
 * engine and says why. Hosted APIs are not probed (a failing hosted call has its own limit and error handling).
 */
import { getLocalCodingAgent } from "../local-coding-agents"
import { isPrivateNetworkUrl } from "../../../shared/private-network"
import { localApiBaseUrlOf } from "../project-orchestrator/slot-key"
import { getProviderCredentialService } from "../provider-credentials"

const OK_TTL_MS = 3_000
const DEAD_TTL_MS = 4_000
const PROBE_TIMEOUT_MS = 5_000
const cache = new Map<string, { at: number; reason: string | null }>()

export function resetProviderHealthCacheForTests(): void { cache.clear() }

function localBaseUrl(provider: string): { baseUrl: string; apiKey?: string } | null {
  try { return localBaseUrlUnsafe(provider) } catch { return null }
}

function localBaseUrlUnsafe(provider: string): { baseUrl: string; apiKey?: string } | null {
  const agent = getLocalCodingAgent(provider)
  const id = agent?.connectionId ?? provider
  const baseUrl = agent?.baseUrl ?? localApiBaseUrlOf(provider)
  if (!baseUrl || !isPrivateNetworkUrl(baseUrl)) return null
  let apiKey: string | undefined
  try { apiKey = getProviderCredentialService().peekSecrets().openaiCompatible?.find(item => item.id === id)?.apiKey || undefined } catch { /* no key */ }
  return { baseUrl, ...(apiKey ? { apiKey } : {}) }
}

/**
 * null: the provider answers (any HTTP answer counts, a 401 or 404 included: the server is up) or it is not probed.
 * A string: why it does not answer, in words an agent and the owner can read.
 */
export async function probeProviderHealth(provider: string, signal?: AbortSignal, fetcher: typeof fetch = fetch, now: () => number = Date.now): Promise<string | null> {
  const target = localBaseUrl(provider)
  return target ? probeBaseUrl(target, signal, fetcher, now) : null
}

/** The probe itself: `GET <baseUrl>/models`, answered or not (cached for a few seconds so four helpers cost one request). */
export async function probeBaseUrl(target: { baseUrl: string; apiKey?: string }, signal?: AbortSignal, fetcher: typeof fetch = fetch, now: () => number = Date.now): Promise<string | null> {
  const key = target.baseUrl
  const hit = cache.get(key)
  if (hit && now() - hit.at < (hit.reason ? DEAD_TTL_MS : OK_TTL_MS)) return hit.reason
  let reason: string | null = null
  try {
    const timeout = AbortSignal.timeout(PROBE_TIMEOUT_MS)
    await fetcher(`${target.baseUrl.replace(/\/+$/, "")}/models`, {
      method: "GET", redirect: "error",
      headers: target.apiKey ? { authorization: `Bearer ${target.apiKey}` } : undefined,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    // No answer within the probe time is a busy server (llama.cpp chewing a long prompt, a model loading), not a dead one: only a
    // refused, reset or unreachable connection means the container is gone. A busy server is never reported dead (and its helpers queue).
    if ((error as { name?: string } | undefined)?.name === "TimeoutError") { cache.set(key, { at: now(), reason: null }); return null }
    const cause = (error as { cause?: { code?: string } } | undefined)?.cause?.code
    reason = `${new URL(target.baseUrl).host} did not answer (${cause ?? (error instanceof Error ? error.message : "no connection")}); the model's container may be stopped or removed`
  }
  cache.set(key, { at: now(), reason })
  return reason
}
