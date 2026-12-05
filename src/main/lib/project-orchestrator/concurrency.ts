import { ACP_SPECS } from "../acp-agents/specs"
import { isLocalCodingProviderId } from "../../../shared/local-coding"
import { isOpenAICompatibleProviderId } from "../../../shared/openai-compatible"
import { isPrivateNetworkUrl } from "../../../shared/private-network"
export { isPrivateNetworkUrl }
import { kv, type KvSqlite } from "../db/kv"
import { getProviderCredentialService } from "../provider-credentials"

/** The handle the setting is stored through (tests pass their own). */
export type KvLike = KvSqlite

/**
 * How many tasks of a project run at once, and how many of them an engine can
 * carry. One setting for the project (Settings → AI → Behavior, kept on the
 * runtime that runs the agents), refined per engine by what the engine can
 * really do: a local llama.cpp connection serves one request at a time, a
 * subscription engine is held back by its usage-limit headroom, the rest
 * follow the project setting. Pure policy: the runner supplies the counts.
 */

export const PROJECT_TASK_LIMIT_DEFAULT = 8
export const PROJECT_TASK_LIMIT_MIN = 1
export const PROJECT_TASK_LIMIT_MAX = 50

const KEY = "project_task_concurrency"

export function isProjectTaskLimit(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= PROJECT_TASK_LIMIT_MIN && value <= PROJECT_TASK_LIMIT_MAX
}

/** The stored limit; the default when nothing valid is stored or no profile is open. */
export function getProjectTaskLimit(sqlite?: KvSqlite): number {
  try {
    const stored = Number(kv.get(KEY, sqlite))
    return isProjectTaskLimit(stored) ? stored : PROJECT_TASK_LIMIT_DEFAULT
  } catch {
    return PROJECT_TASK_LIMIT_DEFAULT
  }
}

export function setProjectTaskLimit(limit: number, sqlite?: KvSqlite): number {
  if (!isProjectTaskLimit(limit)) {
    throw new Error(`Parallel tasks must be a whole number from ${PROJECT_TASK_LIMIT_MIN} to ${PROJECT_TASK_LIMIT_MAX}`)
  }
  kv.set(KEY, String(limit), sqlite)
  return limit
}

/** What the usage limits say about one engine right now. */
export interface EngineHeadroom {
  /** The provider refuses requests (a run failed on its limit). */
  limited: boolean
  /** `limited` is only a window reading: tasks still start, carefully. */
  advisory?: boolean
  /** How much of its tightest window is used; null = unknown. */
  usedPercent: number | null
  /** When the limit lifts, if known. */
  until?: number | null
  /** The usage windows as read (a plan's 5 hour / weekly windows): what orchestrators see with their reset times. */
  windows?: EngineUsageWindow[]
}

export interface EngineUsageWindow {
  kind: string
  usedPercent: number | null
  /** Epoch ms when the window resets; null = unknown. */
  resetsAt: number | null
}

export type SlotKind = "local" | "subscription" | "other"

/** Subscription engines: a plan with usage windows the whole owner shares. */
const SUBSCRIPTION_PROVIDERS: ReadonlySet<string> = new Set(["claude-code", "codex", "kimi", ...ACP_SPECS.filter(spec => spec.costKind === "subscription").map(spec => spec.providerId)])

const CAPS_KEY = "provider_task_caps"

/**
 * The owner's own cap per provider: how many tasks of that engine run at once (all projects). Absent = the
 * built-in rule below (project limit, cut by usage headroom; a local model one). It replaces that rule's number,
 * but never lifts a hard usage limit (a provider that refuses requests keeps cap 0).
 */
export function getProviderTaskCaps(sqlite?: KvSqlite): Record<string, number> {
  try {
    const parsed = JSON.parse(kv.get(CAPS_KEY, sqlite) ?? "{}") as unknown
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
    const out: Record<string, number> = {}
    for (const [provider, value] of Object.entries(parsed)) if (isProjectTaskLimit(value)) out[provider] = value
    return out
  } catch {
    return {}
  }
}

/** Set (a number) or clear (null) the cap of one provider; returns all caps. */
export function setProviderTaskCap(provider: string, cap: number | null, sqlite?: KvSqlite): Record<string, number> {
  if (!provider || provider.length > 200) throw new Error("Unknown provider")
  if (cap !== null && !isProjectTaskLimit(cap)) {
    throw new Error(`Tasks per provider must be a whole number from ${PROJECT_TASK_LIMIT_MIN} to ${PROJECT_TASK_LIMIT_MAX}`)
  }
  const caps = getProviderTaskCaps(sqlite)
  if (cap === null) delete caps[provider]
  else caps[provider] = cap
  kv.set(CAPS_KEY, JSON.stringify(caps), sqlite)
  return caps
}

export function getProviderTaskCap(provider: string, sqlite?: KvSqlite): number | null {
  return getProviderTaskCaps(sqlite)[provider] ?? null
}

/**
 * The cap that applies to a provider slot: providers that share one slot (local agents on one server) get one
 * answer, the smallest cap any of them has; null when none is capped.
 */
export function getSlotTaskCap(provider: string, slotKeyOf: (provider: string) => string, sqlite?: KvSqlite): number | null {
  const caps = getProviderTaskCaps(sqlite)
  const own = caps[provider]
  if (slotKind(provider) !== "local") return own ?? null
  const key = slotKeyOf(provider)
  let best: number | null = null
  for (const [id, value] of Object.entries(caps)) {
    if (id !== provider && (slotKind(id) !== "local" || slotKeyOf(id) !== key)) continue
    best = best == null ? value : Math.min(best, value)
  }
  return best
}

/** The base URL of a local `openai:<id>` connection (a model served on this machine or network), null for a hosted one or when the connections cannot be read. */
export function localApiBaseUrlOf(provider: string): string | null {
  try {
    const connection = getProviderCredentialService().peekSecrets().openaiCompatible?.find(item => item.id === provider)
    return connection && connection.enabled !== false && isPrivateNetworkUrl(connection.baseUrl) ? connection.baseUrl : null
  } catch {
    return null
  }
}

let localApiBaseUrl: (provider: string) => string | null = localApiBaseUrlOf

/**
 * Where the connection behind an `openai:<id>` provider lives when it is a model on this machine or network (llama.cpp
 * in a container): such an API agent shares its server's one slot exactly like the `acp:local-…` alias of the same connection.
 * Read from the saved connections by default (no setup needed); tests replace it, `null` restores the default.
 */
export function setLocalApiBaseUrlResolver(resolve: ((provider: string) => string | null) | null): void {
  localApiBaseUrl = resolve ?? localApiBaseUrlOf
}

export function slotKind(provider: string): SlotKind {
  if (isLocalCodingProviderId(provider)) return "local"
  if (isOpenAICompatibleProviderId(provider)) {
    let local: string | null = null
    try { local = localApiBaseUrl(provider) } catch { local = null }
    if (local) return "local"
  }
  return SUBSCRIPTION_PROVIDERS.has(provider) ? "subscription" : "other"
}

export interface EngineSlotCap {
  kind: SlotKind
  /** How many tasks may run on this provider at once (across all projects). */
  cap: number
  /** Why the cap is below the project limit. */
  note?: string
  /** The owner set this cap: it counts over all projects, whatever the project limit is. */
  ownerCapped?: boolean
}

/**
 * The most tasks an engine runs at once. A local connection: one (its server
 * runs one request at a time, a second task would only wait inside it). A
 * subscription engine: the project limit, cut by its usage-limit headroom: a
 * provider that hit its limit gets 0, one close to it fewer.
 */
export function engineSlotCap(provider: string, projectLimit: number, headroom: EngineHeadroom | null, ownerCap: number | null = null): EngineSlotCap {
  const kind = slotKind(provider)
  if (ownerCap != null) {
    if (kind === "subscription" && headroom?.limited && !headroom.advisory) return { kind, cap: 0, note: "usage limit reached", ownerCapped: true }
    return { kind, cap: ownerCap, note: "the owner cap for this provider", ownerCapped: true }
  }
  if (kind === "local") return { kind, cap: 1, note: "a local model serves one request at a time" }
  if (kind === "other" || !headroom) return { kind, cap: projectLimit }
  if (headroom.limited && !headroom.advisory) {
    return { kind, cap: 0, note: "usage limit reached" }
  }
  if (headroom.limited) {
    return { kind, cap: Math.min(1, projectLimit), note: "its usage window reads as used up (only a reading: one task at a time until a run proves otherwise)" }
  }
  const used = headroom.usedPercent
  if (used == null || used < 70) return { kind, cap: projectLimit }
  const percent = Math.round(used)
  if (used >= 95) return { kind, cap: Math.min(1, projectLimit), note: `usage window ${percent}% used` }
  if (used >= 85) return { kind, cap: Math.max(1, Math.ceil(projectLimit / 4)), note: `usage window ${percent}% used` }
  return { kind, cap: Math.max(1, Math.ceil(projectLimit / 2)), note: `usage window ${percent}% used` }
}

/**
 * What one slot of an engine is: a subscription engine's slots are its own id;
 * a local model's is its server (host and port), because the server, not the
 * Gora connection, serves one request at a time: two connections or two model
 * aliases on one llama.cpp container share one slot.
 */
export function engineSlotKey(provider: string, resolveBaseUrl: (provider: string) => string | null): string {
  if (slotKind(provider) !== "local") return provider
  let baseUrl: string | null = null
  try { baseUrl = resolveBaseUrl(provider) } catch { baseUrl = null }
  if (!baseUrl) return provider
  try {
    const url = new URL(baseUrl)
    const host = ["127.0.0.1", "[::1]", "::1", "0.0.0.0"].includes(url.hostname.toLowerCase()) ? "localhost" : url.hostname.toLowerCase()
    const port = url.port || (url.protocol === "https:" ? "443" : "80")
    return `local:${host}:${port}`
  } catch {
    return provider
  }
}

type HeadroomSource = (providers: readonly string[]) => Promise<Map<string, EngineHeadroom>>
let headroomSource: HeadroomSource | null = null
let headroomWaiters: Array<() => void> = []

/** The usage-limits runtime tells the scheduler where to read headroom from (null when it stops). */
export function registerHeadroomSource(source: HeadroomSource | null): void {
  headroomSource = source
  if (source) {
    const waiters = headroomWaiters
    headroomWaiters = []
    for (const wake of waiters) wake()
  }
}

/**
 * Resolves once a headroom source is registered, or after `timeoutMs`. A
 * restart resumes tasks before the usage-limits runtime may be up; scheduling
 * on an empty headroom would hand a limited engine its full share.
 */
export function whenHeadroomSourceReady(timeoutMs: number): Promise<void> {
  if (headroomSource) return Promise.resolve()
  return new Promise<void>(resolve => {
    const wake = () => { clearTimeout(timer); resolve() }
    const timer = setTimeout(() => {
      headroomWaiters = headroomWaiters.filter(item => item !== wake)
      resolve()
    }, timeoutMs)
    timer.unref?.()
    headroomWaiters.push(wake)
  })
}

/** How long a scheduling pass waits for a usage reading before it goes on without one. */
export const HEADROOM_TIMEOUT_MS = 5_000

/** `work`, or `fallback` when it rejects or takes longer than `ms`: a stalled reading must never stall scheduling. */
export async function withinTimeout<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<T>(resolve => {
    timer = setTimeout(() => resolve(fallback), ms)
    timer.unref?.()
  })
  try {
    return await Promise.race([work.catch(() => fallback), timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** The headroom of the given subscription engines; an engine nothing is known about is absent (the project limit applies). */
export async function loadEngineHeadroom(providers: readonly string[]): Promise<Map<string, EngineHeadroom>> {
  const wanted = [...new Set(providers)].filter(provider => slotKind(provider) === "subscription")
  if (!wanted.length || !headroomSource) return new Map()
  // No reading (it failed or stalled) means the project limit.
  return withinTimeout(Promise.resolve().then(() => headroomSource!(wanted)), HEADROOM_TIMEOUT_MS, new Map<string, EngineHeadroom>())
}
