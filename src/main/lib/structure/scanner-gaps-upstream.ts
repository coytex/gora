/**
 * Scanner gaps, vendor link. Sender (customer install): every 6 h it posts the NEW or CHANGED open patterns,
 * anonymously, to `${GORA_VENDOR_URL}/v1/scanner-gaps`; one masked example only when the owner clicks.
 * Receiver (vendor server, `GORA_ACCEPT_SCANNER_GAPS=1`): validation, rate limits and the merge into the same tracker.
 */
import { randomUUID } from "node:crypto"
import { basename } from "node:path"
import { get as kvGet, getJson, set as kvSet, setJson, type KvSqlite } from "../db/kv"
import { SCANNER_GAPS_EXAMPLE_PATH, SCANNER_GAPS_PATH, type ScannerGapsUpstreamView, type UpstreamExamplePayload, type UpstreamPayload, type UpstreamPattern } from "../../../shared/structure-gaps"
import { vendorEndpoint } from "../vendor-config"
import { loadGapsState, maskSecrets, saveGapsState, stripSignature, type StoredPattern } from "./scanner-gaps"

export const GAPS_INSTALL_ID_KEY = "scannerGaps.installId"
export const GAPS_ENABLED_KEY = "scannerGaps.upstream.enabled"
export const GAPS_UPSTREAM_STATE_KEY = "scannerGaps.upstream.state.v1"

export const SEND_INTERVAL_MS = 6 * 3600_000
export const FIRST_SEND_DELAY_MS = 60_000
const REQUEST_TIMEOUT_MS = 15_000
const BACKOFF_BASE_MS = 5 * 60_000

let currentAppVersion = "0.0.0"
/** The app version the sender reports; set once at start-up. */
export function setScannerGapsAppVersion(version: string): void { currentAppVersion = version.slice(0, 40) }

interface UpstreamState { lastSentAt: number | null; lastError: string | null; failures: number; nextAttemptAt: number }

// ---- settings ----
/** Defaults to ON: the anonymous pattern report is part of how the scanner improves. */
export function isUpstreamEnabled(sqlite?: KvSqlite): boolean {
  const v = kvGet(GAPS_ENABLED_KEY, sqlite)
  return v === null ? true : v !== "0"
}
export function setUpstreamEnabled(enabled: boolean, sqlite?: KvSqlite): boolean {
  kvSet(GAPS_ENABLED_KEY, enabled ? "1" : "0", sqlite)
  return enabled
}
/** A random UUID created once. */
export function getInstallId(sqlite?: KvSqlite): string {
  const existing = kvGet(GAPS_INSTALL_ID_KEY, sqlite)
  if (existing) return existing
  const id = randomUUID()
  kvSet(GAPS_INSTALL_ID_KEY, id, sqlite)
  return id
}

const loadState = (sqlite?: KvSqlite): UpstreamState => ({ lastSentAt: null, lastError: null, failures: 0, nextAttemptAt: 0, ...(getJson<Partial<UpstreamState>>(GAPS_UPSTREAM_STATE_KEY, sqlite) ?? {}) })
const saveState = (s: UpstreamState, sqlite?: KvSqlite) => setJson(GAPS_UPSTREAM_STATE_KEY, s, sqlite)

// ---- what is sent ----
const isLocal = (p: StoredPattern) => p.count > 0
const changedSinceSent = (p: StoredPattern) => !p.sent || p.sent.count !== p.count || p.sent.projects !== p.projects

/** Open patterns of this install that were never sent or changed since. */
export function pendingPatterns(patterns: StoredPattern[]): StoredPattern[] {
  return patterns.filter((p) => p.status === "open" && isLocal(p) && changedSinceSent(p))
}

/** The wire form of a pattern: nothing but its shape (no path, snippet, project name or key). */
export function toWirePattern(p: StoredPattern): UpstreamPattern {
  return { id: p.id, kind: p.kind, language: p.language, stacks: p.stacks.slice(0, 8), signature: stripSignature(p.signature), count: p.count, projects: p.projects }
}

export function buildAnonymousPayload(patterns: StoredPattern[], installId: string, appVersion: string): UpstreamPayload {
  return { installId, appVersion, patterns: patterns.map(toWirePattern) }
}

export function buildExamplePayload(p: StoredPattern, exampleIndex: number, installId: string, appVersion: string): UpstreamExamplePayload | null {
  const local = p.examples.filter((e) => !e.installId)
  const e = local[exampleIndex]
  if (!e) return null
  const wire = toWirePattern(p)
  return {
    installId, appVersion, id: wire.id, kind: wire.kind, language: wire.language, stacks: wire.stacks, signature: wire.signature,
    example: { snippet: maskSecrets(e.snippet).slice(0, 200), file: basename(e.file).slice(0, 120) },
  }
}

export function getUpstreamView(sqlite?: KvSqlite, env: NodeJS.ProcessEnv = process.env): ScannerGapsUpstreamView {
  const s = loadState(sqlite)
  return {
    enabled: isUpstreamEnabled(sqlite), endpoint: vendorEndpoint(env), installId: getInstallId(sqlite),
    lastSentAt: s.lastSentAt, pending: pendingPatterns(loadGapsState(sqlite).patterns).length, lastError: s.lastError,
  }
}

// ---- sender ----
export interface SenderDeps {
  sqlite?: KvSqlite
  env?: NodeJS.ProcessEnv
  fetch?: typeof fetch
  now?: () => number
  appVersion?: string
}
export type SendOutcome = "inactive" | "disabled" | "idle" | "backoff" | "sent" | "error"

async function post(url: string, body: unknown, deps: SenderDeps): Promise<void> {
  const res = await (deps.fetch ?? fetch)(url, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`vendor answered ${res.status}`)
}

/** One send round. Inactive without an endpoint (patterns wait); network errors back off and land in `lastError`. Never throws. */
export async function sendPendingScannerGaps(deps: SenderDeps = {}): Promise<SendOutcome> {
  const now = (deps.now ?? Date.now)()
  const endpoint = vendorEndpoint(deps.env)
  if (!endpoint) return "inactive"
  if (!isUpstreamEnabled(deps.sqlite)) return "disabled"
  const st = loadState(deps.sqlite)
  if (now < st.nextAttemptAt) return "backoff"
  const pending = pendingPatterns(loadGapsState(deps.sqlite).patterns).slice(0, 200)
  if (pending.length === 0) return "idle"
  const payload = buildAnonymousPayload(pending, getInstallId(deps.sqlite), deps.appVersion ?? currentAppVersion)
  try {
    await post(endpoint + SCANNER_GAPS_PATH, payload, deps)
  } catch (error) {
    const failures = st.failures + 1
    saveState({ ...st, failures, lastError: (error instanceof Error ? error.message : String(error)).slice(0, 200), nextAttemptAt: now + Math.min(SEND_INTERVAL_MS, BACKOFF_BASE_MS * 2 ** Math.min(failures - 1, 8)) }, deps.sqlite)
    return "error"
  }
  // reload: the tracker may have changed while the request was in flight
  const state = loadGapsState(deps.sqlite)
  const sent = new Map(payload.patterns.map((p) => [p.id, p]))
  for (const p of state.patterns) {
    const w = sent.get(p.id)
    if (w) { p.sent = { count: w.count, projects: w.projects }; p.sentAt = now }
  }
  saveGapsState(state, deps.sqlite)
  saveState({ lastSentAt: now, lastError: null, failures: 0, nextAttemptAt: 0 }, deps.sqlite)
  return "sent"
}

export type ExampleOutcome = { ok: true } | { ok: false; error: "no_endpoint" | "not_found" | "failed"; message?: string }

/** The explicit «send this example» click: ONE masked example, then `exampleSentAt` is recorded. */
export async function sendScannerGapExample(id: string, exampleIndex: number, deps: SenderDeps = {}): Promise<ExampleOutcome> {
  const endpoint = vendorEndpoint(deps.env)
  if (!endpoint) return { ok: false, error: "no_endpoint" }
  const p = loadGapsState(deps.sqlite).patterns.find((x) => x.id === id)
  const payload = p ? buildExamplePayload(p, exampleIndex, getInstallId(deps.sqlite), deps.appVersion ?? currentAppVersion) : null
  if (!payload) return { ok: false, error: "not_found" }
  try {
    await post(endpoint + SCANNER_GAPS_EXAMPLE_PATH, payload, deps)
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 200)
    saveState({ ...loadState(deps.sqlite), lastError: message }, deps.sqlite)
    return { ok: false, error: "failed", message }
  }
  const state = loadGapsState(deps.sqlite)
  const target = state.patterns.find((x) => x.id === id)
  if (target) { target.exampleSentAt = (deps.now ?? Date.now)(); saveGapsState(state, deps.sqlite) }
  return { ok: true }
}

/** Starts the periodic sender (first round a minute after start, then every 6 h, sooner after an error). Returns a stop function. */
export function startScannerGapsSender(deps: SenderDeps & { log?: (message: string) => void } = {}): () => void {
  if (deps.appVersion) setScannerGapsAppVersion(deps.appVersion)
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  const schedule = (ms: number) => {
    if (stopped) return
    timer = setTimeout(round, ms)
    timer.unref?.()
  }
  const round = () => {
    sendPendingScannerGaps(deps)
      .then((outcome) => { if (outcome === "error") deps.log?.("[structure] scanner gaps upstream failed; will retry with backoff") })
      .catch(() => {})
      .finally(() => {
        const wait = loadState(deps.sqlite).nextAttemptAt - (deps.now ?? Date.now)()
        schedule(wait > 0 ? Math.min(SEND_INTERVAL_MS, wait + 1000) : SEND_INTERVAL_MS)
      })
  }
  schedule(FIRST_SEND_DELAY_MS)
  return () => { stopped = true; if (timer) clearTimeout(timer) }
}
