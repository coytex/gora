/**
 * ACP provider processes per sub-chat. A chat turn reuses the provider of
 * its sub-chat while the engine, cwd and launch identity (auth, binary, MCP
 * servers) are unchanged; anything else restarts the agent. Children and
 * discovery create their own providers and clean them up themselves.
 *
 * An agent holds a lock on its session until its process is gone (Kimi: "This
 * session is in use by another Kimi Code CLI instance"), so dropping a provider
 * waits for the process to exit, and a new provider of the same sub-chat is
 * never created before that.
 */
import { withBrowserRuntime } from "../../agent-tools/browser-runtime"
import type { ChildProcess } from "node:child_process"
import { createACPProvider, type ACPProvider } from "@mcpc-tech/acp-ai-provider"
import { demoBlocked, isDemoMode } from "../../demo"
import { markCancelIntent } from "../../runs/cancel-intent"
import { getRunRegistry } from "../../runs/registry"
import { canLoadSession, capsFingerprint, filterMcpServers, observeAcpConnection, readAcpCaps, recordAuthRequired, recordInitialize, recordSession } from "../../acp-agents/capabilities"
import { specForProvider } from "../../acp-agents/specs"
import { isAcpEngineProvider, resolveAcpLaunch, type AcpLaunch, type AcpLaunchContext, type AnyAcpEngine } from "./definitions"

type ProviderSession = {
  provider: ACPProvider
  engine: AnyAcpEngine
  cwd: string
  fingerprint: string
}

const providerSessions = new Map<string, ProviderSession>()
/** Agent processes of a sub-chat that were told to stop and have not exited yet. */
const exiting = new Map<string, Promise<void>>()

/** How long a stopped agent may take to exit on its own before it is killed. */
export const ACP_AGENT_EXIT_GRACE_MS = 3_000
const ACP_AGENT_KILL_WAIT_MS = 2_000

/**
 * How long an agent process may sit idle (no run in its sub-chat) before it is
 * closed. A cached agent used to live for days: five Kimi processes held 2.1 GB,
 * and an idle one woke on a background-job notification and worked unseen.
 * The next turn resumes the session by id. 0 turns it off.
 * `GORA_ACP_IDLE_EVICT_MS` overrides it.
 */
export const ACP_IDLE_EVICT_MS = 15 * 60_000
const idleEvictMs = () => {
  const configured = Number(process.env.GORA_ACP_IDLE_EVICT_MS)
  return Number.isFinite(configured) && process.env.GORA_ACP_IDLE_EVICT_MS?.trim() ? configured : ACP_IDLE_EVICT_MS
}
const idleTimers = new Map<string, NodeJS.Timeout>()

function cancelIdleEviction(subChatId: string): void {
  const timer = idleTimers.get(subChatId)
  if (timer) clearTimeout(timer)
  idleTimers.delete(subChatId)
}

/**
 * Close the sub-chat's agent after the idle period unless a run is using it
 * again by then (`isBusy`). Call when a turn ends and the agent stays cached.
 * `onEvict` runs before the agent is closed.
 */
export function scheduleIdleEviction(subChatId: string, isBusy: () => boolean, onEvict?: () => void, explicitMs?: number): void {
  cancelIdleEviction(subChatId)
  // A heavy agent says how long it may idle (spec `limits.idleEvictMs`); the env override and the default apply otherwise.
  const ms = explicitMs ?? specForProvider(providerSessions.get(subChatId)?.engine)?.limits?.idleEvictMs ?? idleEvictMs()
  if (!(ms > 0) || !providerSessions.has(subChatId)) return
  const timer = setTimeout(() => {
    idleTimers.delete(subChatId)
    if (isBusy()) return scheduleIdleEviction(subChatId, isBusy, onEvict, ms)
    onEvict?.()
    void cleanupSubChatProvider(subChatId)
  }, ms)
  timer.unref?.()
  idleTimers.set(subChatId, timer)
}

export interface CreateProviderOptions {
  existingSessionId?: string
  persistSession: boolean
  /**
   * The engine (provider id) the agent is started for: its capability record (acp-agents/capabilities.ts) decides what the
   * session is given (a resume only when the agent loads sessions, MCP servers only on transports it speaks), and what its
   * `initialize` answer says is recorded under it.
   */
  engine?: string
}

export function createAcpProvider(launch: AcpLaunch, cwd: string, options: CreateProviderOptions): ACPProvider {
  // Demo mode: no ACP agent process (Codex, Kimi, Cursor, OpenCode, Qwen, custom) is spawned.
  if (isDemoMode()) demoBlocked("ACP agents")
  const caps = options.engine ? readAcpCaps(options.engine) : null
  const provider = createACPProvider({
    command: launch.command,
    args: launch.args,
    env: launch.env ? withBrowserRuntime(launch.env) : launch.env,
    ...(launch.authMethodId ? { authMethodId: launch.authMethodId } : {}),
    session: { cwd, mcpServers: filterMcpServers(launch.mcpServers, caps) as never },
    // An agent that is known not to load sessions is given a fresh one; an unknown one is asked (a refusal retries fresh).
    ...(options.existingSessionId && canLoadSession(caps) ? { existingSessionId: options.existingSessionId } : {}),
    persistSession: options.persistSession,
  })
  if (options.engine) watchInitialize(provider, options.engine, launch)
  return provider
}

/** Record what the agent says in `initialize` and `session/new` each time it connects (the record is replaced when its binary changes). */
function watchInitialize(provider: ACPProvider, engine: string, launch: AcpLaunch): void {
  const original = provider.languageModel.bind(provider)
  const fingerprint = capsFingerprint([launch.command, ...launch.args])
  provider.languageModel = ((...args: Parameters<typeof original>) => {
    const model = original(...args)
    observeAcpConnection((provider as unknown as { model?: object | null }).model ?? null, {
      onInitialize: (init) => { recordInitialize(engine, init, fingerprint) },
      onSession: (session) => { recordSession(engine, session) },
      onAuthRequired: () => { recordAuthRequired(engine) },
    })
    return model
  }) as typeof provider.languageModel
}

const exited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null

function waitForExit(child: ChildProcess, ms: number): Promise<boolean> {
  if (exited(child)) return Promise.resolve(true)
  return new Promise((resolve) => {
    const onExit = () => { clearTimeout(timer); resolve(true) }
    const timer = setTimeout(() => { child.removeListener("exit", onExit); resolve(exited(child)) }, ms)
    child.once("exit", onExit)
  })
}

/**
 * Stop a provider's agent process and wait until it is gone: the library's
 * cleanup (SIGTERM, stdio closed), then SIGKILL when the agent does not exit
 * within `graceMs`. The process is the library's private `model.agentProcess`
 * (as acp-process-watch.ts reads it); without one this is the plain cleanup.
 */
export async function stopAcpProvider(provider: ACPProvider, graceMs = ACP_AGENT_EXIT_GRACE_MS): Promise<void> {
  const child = (provider as unknown as { model?: { agentProcess?: ChildProcess | null } }).model?.agentProcess ?? null
  try { provider.cleanup() } catch { /* already gone */ }
  if (!child || typeof child.once !== "function") return
  if (await waitForExit(child, graceMs)) return
  try { child.kill("SIGKILL") } catch { /* already gone */ }
  await waitForExit(child, ACP_AGENT_KILL_WAIT_MS)
}

function stopSession(subChatId: string, session: ProviderSession): Promise<void> {
  // Stopping the agent under a live turn is a stop on purpose: its exit must not be recorded as a crash.
  try { if (getRunRegistry().isActive(subChatId)) markCancelIntent(subChatId) } catch { /* the registry is optional here */ }
  const previous = exiting.get(subChatId) ?? Promise.resolve()
  const stopped: Promise<void> = Promise.all([previous, stopAcpProvider(session.provider)]).then(() => {
    if (exiting.get(subChatId) === stopped) exiting.delete(subChatId)
  })
  exiting.set(subChatId, stopped)
  return stopped
}

/** The agent session the sub-chat's cached provider holds; null without a provider or before its first session. */
export function subChatProviderSessionId(subChatId: string): string | null {
  return providerSessions.get(subChatId)?.provider.getSessionId() ?? null
}

/**
 * What the agent process wrote to its stderr so far (the library keeps it for its own error messages);
 * null while there is no process. The first-output watchdog quotes its last line.
 */
export function acpAgentLogTail(provider: ACPProvider): string | null {
  const chunks = (provider as unknown as { model?: { stderrChunks?: unknown } }).model?.stderrChunks
  return Array.isArray(chunks) ? chunks.filter((chunk): chunk is string => typeof chunk === "string").join("") : null
}

/** The sub-chat's provider for this launch, created (or restarted) when the launch identity changed. */
export async function getOrCreateSubChatProvider(subChatId: string, context: AcpLaunchContext, existingSessionId: string | undefined): Promise<ACPProvider> {
  const launch = await resolveAcpLaunch(context)
  cancelIdleEviction(subChatId)
  const existing = providerSessions.get(subChatId)
  if (existing && existing.engine === context.engine && existing.cwd === context.cwd && existing.fingerprint === launch.fingerprint) {
    return existing.provider
  }
  if (existing) {
    providerSessions.delete(subChatId)
    void stopSession(subChatId, existing)
  }
  // The previous agent of this sub-chat must be gone before the next one opens its session.
  await exiting.get(subChatId)
  evictForProcessLimit(context.engine, subChatId)
  const provider = createAcpProvider(launch, context.cwd, { existingSessionId, persistSession: true, engine: context.engine })
  providerSessions.set(subChatId, { provider, engine: context.engine, cwd: context.cwd, fingerprint: launch.fingerprint })
  return provider
}

/**
 * A heavy agent (spec `limits.maxProcesses`) keeps at most that many cached processes: when a new one is about to start,
 * the oldest cached ones whose sub-chat is not running a turn are closed (their next turn resumes the session by id).
 * Running ones are never closed, so the limit can be exceeded while all of them work.
 */
function evictForProcessLimit(engine: AnyAcpEngine, keep: string): void {
  const max = specForProvider(engine)?.limits?.maxProcesses
  if (!max) return
  const others = [...providerSessions].filter(([id, session]) => id !== keep && session.engine === engine)
  let excess = others.length + 1 - max
  for (const [id] of others) {
    if (excess <= 0) break
    let running = false
    try { running = getRunRegistry().isActive(id) } catch { /* the registry is optional here */ }
    if (running) continue
    void cleanupSubChatProvider(id)
    excess--
  }
}

/** The sub-chat's running agent, if there is one; never starts one. */
export function getCachedSubChatProvider(subChatId: string): ACPProvider | null {
  return providerSessions.get(subChatId)?.provider ?? null
}

/** Drop the sub-chat's provider; resolves once its agent process has exited. */
export function cleanupSubChatProvider(subChatId: string): Promise<void> {
  cancelIdleEviction(subChatId)
  const existing = providerSessions.get(subChatId)
  if (!existing) return exiting.get(subChatId) ?? Promise.resolve()
  providerSessions.delete(subChatId)
  return stopSession(subChatId, existing)
}

/** Drop every cached provider process (shutdown / reload); `onlyAcpEngines` keeps Codex providers. */
export function cleanupAllSubChatProviders(filter: (engine: AnyAcpEngine) => boolean = () => true): void {
  for (const [subChatId, session] of providerSessions) {
    if (!filter(session.engine)) continue
    cancelIdleEviction(subChatId)
    providerSessions.delete(subChatId)
    void stopSession(subChatId, session)
  }
}

export const isNonCodexAcpEngine = (engine: AnyAcpEngine) => isAcpEngineProvider(engine)

/**
 * Whether the provider's next prompt starts a new agent session (true) or goes
 * to a running/resumed one (false); undefined when unknown. In
 * @mcpc-tech/acp-ai-provider 0.3.3 the system messages reach the agent only on
 * a fresh session (`convertAiSdkMessagesToAcp`), and the flag is private — this
 * is the one place that reads it. Call it after `initSession`.
 */
export function acpSessionIsFresh(provider: ACPProvider): boolean | undefined {
  const flag = (provider as unknown as { model?: { isFreshSession?: unknown } }).model?.isFreshSession
  return typeof flag === "boolean" ? flag : undefined
}
