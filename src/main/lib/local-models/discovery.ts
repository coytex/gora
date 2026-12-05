/**
 * Local model servers the manager did not install: the OpenAI-compatible
 * connections of «Подключения» that point at this machine or network. Each one
 * is asked for its /models with a short timeout, so «Установленные» can say
 * whether a model really answers. Read-only: nothing here touches containers or
 * files, and the connection is the only thing the owner may remove.
 */
import { tm } from "../i18n"
import { isLocalBaseUrl, type ConnectionSummary } from "./manual"

export const PROBE_TIMEOUT_MS = 1500

export type ProbeResult =
  | { ok: true; modelIds: string[] }
  | { ok: false; reason: string }

export type Probe = (baseUrl: string, timeoutMs: number) => Promise<ProbeResult>

/** A local server that is not one of the manager's models. */
export interface DiscoveredModel {
  origin: "connection"
  /** Never started or stopped from here. */
  controllable: false
  /** The first connection's id (what the UI shows keys and removal by). */
  id: string
  /** Every connection that points at this host:port (deduped into one row). */
  connectionIds: string[]
  name: string
  baseUrl: string
  /** host:port, the dedupe key. */
  address: string
  status: "running" | "unreachable"
  /** Why it is unreachable, in the interface language. */
  reason: string | null
  modelIds: string[]
  enabled: boolean
}

/** Names that all mean "this machine" (loopback and the docker host alias), so one server is not listed twice. */
function canonicalHost(hostname: string): string {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "")
  if (host === "localhost" || host === "host.docker.internal" || host === "::1" || host === "0.0.0.0" || /^127\.\d+\.\d+\.\d+$/.test(host)) return "local"
  return host
}

/** `host:port` of a base URL (default ports filled in, loopback aliases merged), or null when it is not a URL. */
export function addressOf(baseUrl: string): string | null {
  try {
    const url = new URL(baseUrl)
    const port = url.port || (url.protocol === "https:" ? "443" : "80")
    return `${canonicalHost(url.hostname)}:${port}`
  } catch {
    return null
  }
}

/** The addresses a managed model blocks: its own, and the same port on this machine under any loopback name (the managed one listens on the docker host). */
export function managedAddresses(baseUrls: string[]): Set<string> {
  const out = new Set<string>()
  for (const baseUrl of baseUrls) {
    const address = addressOf(baseUrl)
    if (!address) continue
    out.add(address)
    out.add(`local:${address.slice(address.lastIndexOf(":") + 1)}`)
  }
  return out
}

const trimSlash = (text: string) => text.replace(/\/+$/, "")

/**
 * GET {baseUrl}/models. "Running" needs an OpenAI-style answer: a 200 with a `data` array, or a 401/403 whose
 * JSON body has an `error` (a server that wants a key). Redirects are not followed (a local URL must not send
 * the probe elsewhere); an HTML page or any other body is "not a model server".
 */
export const httpProbe: Probe = async (baseUrl, timeoutMs) => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`${trimSlash(baseUrl)}/models`, { signal: controller.signal, redirect: "manual", headers: { accept: "application/json" } })
    if (response.status >= 300 && response.status < 400) return { ok: false, reason: tm("localModels.probe.notModel") }
    const body = (await response.json().catch(() => null)) as { data?: unknown; error?: unknown } | null
    const isObject = !!body && typeof body === "object" && !Array.isArray(body)
    if (response.status === 401 || response.status === 403) {
      return isObject && body.error !== undefined ? { ok: true, modelIds: [] } : { ok: false, reason: tm("localModels.probe.notModel") }
    }
    if (!response.ok) return { ok: false, reason: tm("localModels.probe.http", { status: String(response.status) }) }
    if (!isObject || !Array.isArray(body.data)) return { ok: false, reason: tm("localModels.probe.notModel") }
    const modelIds = (body.data as Array<{ id?: unknown }>).map((m) => m?.id).filter((id): id is string => typeof id === "string" && id.length > 0)
    return { ok: true, modelIds }
  } catch (error) {
    const timedOut = controller.signal.aborted || (error instanceof Error && error.name === "AbortError")
    return { ok: false, reason: timedOut ? tm("localModels.probe.timeout", { sec: String(Math.round(timeoutMs / 100) / 10) }) : tm("localModels.probe.down") }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Remembers probe answers per host:port. A fresh answer is reused (every open page polls, one probe per
 * address per TTL is enough); a stale one is returned at once while a single background probe refreshes it,
 * so only the very first look at an address waits. Concurrent asks share one in-flight probe.
 */
export class ProbeCache {
  readonly #entries = new Map<string, { result?: ProbeResult; at: number; inflight?: Promise<ProbeResult> }>()
  readonly #ttlMs: number
  readonly #now: () => number
  constructor(ttlMs = 10_000, now: () => number = Date.now) {
    this.#ttlMs = ttlMs
    this.#now = now
  }

  async get(address: string, run: () => Promise<ProbeResult>): Promise<ProbeResult> {
    const entry = this.#entries.get(address) ?? { at: 0 }
    this.#entries.set(address, entry)
    if (entry.result !== undefined && this.#now() - entry.at < this.#ttlMs) return entry.result
    if (!entry.inflight) {
      const store = (result: ProbeResult): ProbeResult => { entry.result = result; entry.at = this.#now(); return result }
      entry.inflight = run()
        .then(store, () => store({ ok: false, reason: tm("localModels.probe.down") }))
        .finally(() => { entry.inflight = undefined })
    }
    return entry.result !== undefined ? entry.result : entry.inflight
  }

  /** Forget addresses that are no longer listed. */
  retain(addresses: Set<string>): void {
    for (const key of [...this.#entries.keys()]) if (!addresses.has(key)) this.#entries.delete(key)
  }
}

/**
 * Local connections that are not owned by the registry, one entry per host:port,
 * each probed in parallel. `skipAddresses` are the managed models' own addresses.
 */
export async function discoverLocalModels(
  all: ConnectionSummary[],
  managedProviderIds: Set<string>,
  options: { probe?: Probe; timeoutMs?: number; skipAddresses?: Set<string>; cache?: ProbeCache } = {},
): Promise<DiscoveredModel[]> {
  const probe = options.probe ?? httpProbe
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS
  const groups = new Map<string, ConnectionSummary[]>()
  for (const c of all) {
    if (managedProviderIds.has(c.id) || !isLocalBaseUrl(c.baseUrl)) continue
    const address = addressOf(c.baseUrl)
    if (!address || options.skipAddresses?.has(address)) continue
    groups.set(address, [...(groups.get(address) ?? []), c])
  }
  options.cache?.retain(new Set(groups.keys()))
  return Promise.all([...groups].map(async ([address, members]): Promise<DiscoveredModel> => {
    const first = members.find((c) => c.enabled) ?? members[0]
    const saved = [...new Set(members.flatMap((c) => c.models))]
    const run = () => probe(first.baseUrl, timeoutMs)
    const result = options.cache ? await options.cache.get(address, run) : await run().catch((): ProbeResult => ({ ok: false, reason: tm("localModels.probe.down") }))
    return {
      origin: "connection",
      controllable: false,
      id: first.id,
      connectionIds: members.map((c) => c.id),
      name: first.name,
      baseUrl: first.baseUrl,
      address,
      status: result.ok ? "running" : "unreachable",
      reason: result.ok ? null : result.reason,
      modelIds: result.ok && result.modelIds.length ? result.modelIds : saved,
      enabled: members.some((c) => c.enabled),
    }
  }))
}
