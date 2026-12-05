/**
 * The preview runner: «Запустить превью» for a project, server side.
 *
 * One entry per project, one running preview per project (a restart replaces
 * it). A start goes: detect how (detect.ts: saved recipe, launch.json, stacks;
 * offline) → allocate a port of the runner's range → install steps → the dev
 * server in its own process group, niced, bound to 127.0.0.1:<port> → wait until
 * the port answers HTTP → running. The preview proxy then shows it: the process
 * works in the project folder, so the port is the project's own (preview-ports).
 *
 * When nothing is detected the folder looks like an app we have no recipe for,
 * or a start failed and the owner asks, a short AI helper (agent-engines.ts)
 * works out the command with ONE tool, `preview`, which goes through the same
 * recipe checks, and the recipe it proves is saved to `.gora/preview.json` so
 * the next start needs no AI.
 *
 * State is in memory plus `.gora/preview-state.json` while running: after a
 * server restart the processes are gone, so the entry reads as stopped («был
 * остановлен перезапуском»); nothing is restarted by itself. A preview nobody
 * looks at (no pane pinging its status, no proxied request) for the idle limit (10 min) is stopped, and a project keeps
 * at most PREVIEW_RUNNER_MAX_PER_PROJECT previews running (a new one evicts the oldest idle one). The runner only ever signals
 * process groups it created itself.
 */
import { access, readFile, realpath, rm } from "node:fs/promises"
import { join } from "node:path"
import {
  PREVIEW_RUNNER_BIND_HOST,
  PREVIEW_RUNNER_BUSY_PHASES,
  PREVIEW_RUNNER_IDLE_MINUTES,
  PREVIEW_RUNNER_MAX_PER_PROJECT,
  PREVIEW_RUNNER_PROXY_TTL_MS,
  PREVIEW_RUNNER_VIEWER_TTL_MS,
  type PreviewFailureCode,
  type PreviewNothingReason,
  type PreviewRecipeSource,
  type PreviewRunnerPhase,
  type PreviewRunnerStatus,
  type PreviewStepInfo,
} from "../../../shared/preview-runner"
import { logicalPreviewUrl } from "../../../shared/preview-proxy"
import { createPreviewAgentTools, type PreviewToolHost } from "./agent-tools"
import { previewAgentPrompt, PREVIEW_AGENT_SYSTEM, type PreviewAgent } from "./agent-engines"
import { readRunGuide } from "./run-guide"
import { detectPreview, missingNodeInstall } from "./detect"
import { allocatePort, clearDevServerCaches, LogBuffer, ManagedProcess, outsideFolder, portIsFree, portOwnedByTree, portOwnerCwd, runToEnd, waitForHttp } from "./process"
import { displayCommand, ensureGoraDir, expandArgv, PreviewRecipeError, recipeEnv, saveRecipe, validateRecipe, type PreviewRecipe } from "./recipe"
import { writeFresh } from "./safe-fs"
import type { PreviewTrustStore } from "./trust-store"

const STATE_FILE = ".gora/preview-state.json"
const LOG_FILE = ".gora/preview.log"
const NOTHING_MARK = "NOTHING_TO_PREVIEW:"

export interface PreviewRunnerDeps {
  /** The project's folder, or null when there is no such project. */
  resolveProject: (projectId: string) => { path: string; name: string } | null
  /** The preview's port rule: below 1024, Gora's own and service ports. */
  isReserved?: (port: number) => boolean
  /** Is nothing listening on the port (tests replace it). */
  isPortFree?: (port: number) => Promise<boolean>
  /** The AI helper's engine for this moment; null: not available. */
  agent?: () => Promise<PreviewAgent | null>
  now?: () => number
  /** How long the dev server may take to answer (default 120 s). */
  readyTimeoutMs?: number
  /** How long one install step may take (default 10 min). */
  installTimeoutMs?: number
  /** Idle limit, fixed (tests). Without it `limits` and then the default (PREVIEW_RUNNER_IDLE_MINUTES) apply. */
  idleMs?: number
  /** The owner's settings, read at each decision so a change applies at once. */
  limits?: () => PreviewRunnerLimits
  /** The project a runner key belongs to (a chat's own copy counts for its project); default: the key itself. */
  projectOf?: (key: string) => string | null
  /** The AI helper's overall limit (default 6 min). */
  aiTimeoutMs?: number
  /** Where processes are started from (default: process.env without secrets). */
  baseEnv?: () => Record<string, string>
  /** The project's secrets as environment variables for the app (preview runner key -> NAME/value). */
  secretsEnv?: (projectKey: string) => Record<string, string>
  /** Redacts secret values out of a log line of this project's preview. */
  redactLog?: (projectKey: string, line: string) => string
  /** Extra seconds the SIGTERM grace takes before SIGKILL (tests). */
  stopGraceMs?: number
  /**
   * Which projects may run their own code. Without a store every project counts as allowed (tests, embedding);
   * the app always passes one (preview-runner/index.ts).
   */
  trust?: PreviewTrustStore
  /** Least time between two «Попросить ИИ» runs of one project (default 30 s). */
  aiCooldownMs?: number
  /** «Попросить ИИ» runs per project and hour (default 6). */
  aiHourlyLimit?: number
}

export interface PreviewRunnerLimits {
  idleMinutes?: number
  maxPerProject?: number
}

/** The project's previews are all in use right now and the cap is reached: nothing was started. */
export class PreviewCapError extends Error {
  override readonly name = "PreviewCapError"
  constructor(readonly cap: number, readonly inUse: number) {
    super(`The project already has ${inUse} previews running and all of them are being looked at (limit ${cap}). Close one of the previews or stop it, then start again.`)
  }
}

/** One running or starting preview, as the process panel and the pid watchdog see it. */
export interface PreviewInfo {
  key: string
  projectId: string
  chatId: string | null
  name: string
  phase: PreviewRunnerPhase
  port: number | null
  pid: number | null
  startedAt: number | null
  lastUsedAt: number
  viewerActive: boolean
}

export type PreviewStartOptions = {
  /** The person pressed the button knowing it runs the project's own code: remembered for this project. */
  trust?: boolean
  /** The interface language, for what the AI helper writes back. */
  locale?: string
  /** Run the install first even when the dependencies look present (added work changed them). */
  reinstall?: boolean
}

interface Entry {
  projectId: string
  root: string
  name: string
  phase: PreviewRunnerPhase
  steps: PreviewStepInfo[]
  port: number | null
  command: string | null
  source: PreviewRecipeSource | null
  startedAt: number | null
  readyAt: number | null
  failure: { code: PreviewFailureCode; message?: string; recipeCode?: string } | null
  nothing: { reason: PreviewNothingReason; message?: string } | null
  stoppedReason: "restart" | "idle" | "evicted" | null
  proc: ManagedProcess | null
  log: LogBuffer
  /** Bumped by every start and stop: work of an older start sees it and gives up. */
  token: number
  abort: AbortController | null
  lastUsed: number
  /** Open preview panes (and agents) that pinged the status lately: viewer id -> time. */
  viewers: Map<string, number>
  /** The last request that went through the preview proxy to this port. */
  proxyAt: number
  aiTried: boolean
  aiRunning: boolean
  /** The one read of the state file, shared by every caller (a second caller must not run ahead of it). */
  hydration: Promise<void> | null
  /** Stops in progress (a number: a helper stop and a button stop may overlap): an exiting process is not a crash while it is above 0. */
  stopping: number
  /** Start, stop, restart and ask of one project run one after another. */
  queue: Promise<unknown>
  /** The helper's `preview` tool calls run one after another. */
  toolQueue: Promise<unknown>
  locale: string | null
  trusted: boolean
  /** Times of the AI helper's runs (last hour). */
  aiRuns: number[]
  /** The running page is served from this folder, outside `root` (a launcher pointed at another copy); null when not. */
  outsideRoot: string | null
  /** The next start installs first (added work changed the dependencies). */
  reinstall?: boolean
}

const ANONYMOUS_VIEWER = "anonymous"

const SECRET_ENV = /(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE|CREDENTIAL|BOOTSTRAP|COOKIE|SESSION)/i

/** The server's environment for a dev server: no Gora or Electron variables, nothing that looks like a secret. */
export function defaultBaseEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined || name === "NODE_ENV" || name.startsWith("GORA_") || name.startsWith("ELECTRON_") || SECRET_ENV.test(name)) continue
    env[name] = value
  }
  return env
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300)
}

export class PreviewRunner {
  private readonly entries = new Map<string, Entry>()
  private readonly deps: PreviewRunnerDeps
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(deps: PreviewRunnerDeps) {
    this.deps = deps
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  /** Begin watching for idle previews (the server calls this once). */
  startIdleWatch(everyMs = 60_000): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.stopIdle(), everyMs)
    this.timer.unref?.()
  }

  /** Stop every preview and the idle watch (server shutdown). */
  async dispose(): Promise<void> {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    await this.stopAll()
  }

  private async entryFor(projectId: string): Promise<Entry> {
    const project = this.deps.resolveProject(projectId)
    if (!project) throw new PreviewProjectMissingError(projectId)
    let entry = this.entries.get(projectId)
    if (!entry) {
      entry = {
        projectId, root: project.path, name: project.name, phase: "idle", steps: [], port: null, command: null, source: null, startedAt: null, readyAt: null,
        failure: null, nothing: null, stoppedReason: null, proc: null, log: new LogBuffer(), token: 0, abort: null, lastUsed: this.now(), viewers: new Map(), proxyAt: 0, aiTried: false, aiRunning: false,
        hydration: null, stopping: 0, queue: Promise.resolve(), toolQueue: Promise.resolve(), locale: null, trusted: !this.deps.trust, aiRuns: [], outsideRoot: null,
      }
      const redactLog = this.deps.redactLog
      if (redactLog) entry.log.setFilter(line => redactLog(projectId, line))
      this.entries.set(projectId, entry)
    }
    entry.root = project.path
    entry.name = project.name
    if (this.deps.trust) entry.trusted = this.deps.trust.has(projectId, await realpath(project.path).catch(() => project.path))
    entry.hydration ??= this.hydrate(entry)
    await entry.hydration
    return entry
  }

  /** A state file of a running preview that this process did not start: the server restarted, the process is gone. */
  private async hydrate(entry: Entry): Promise<void> {
    const file = join(entry.root, STATE_FILE)
    let text: string
    try {
      text = await readFile(file, "utf8")
    } catch {
      return
    }
    // Nothing is killed here: after a restart the pid may belong to something else.
    await rm(file, { force: true }).catch(() => {})
    try {
      const state = JSON.parse(text) as { port?: number; startedAt?: number }
      entry.phase = "stopped"
      entry.stoppedReason = "restart"
      entry.port = typeof state.port === "number" ? state.port : null
      entry.startedAt = typeof state.startedAt === "number" ? state.startedAt : null
    } catch {
      /* unreadable: treat as no state */
    }
  }

  private view(entry: Entry): PreviewRunnerStatus {
    const running = entry.phase === "running" && entry.port !== null
    return {
      projectId: entry.projectId,
      phase: entry.phase,
      steps: entry.steps.map((step) => ({ ...step, ...(step.params ? { params: { ...step.params } } : {}) })),
      port: entry.port,
      previewPath: running ? `/preview/${entry.port}/` : null,
      url: running ? logicalPreviewUrl(entry.port!) : null,
      command: entry.command,
      source: entry.source,
      startedAt: entry.startedAt,
      readyAt: entry.readyAt,
      failure: entry.failure,
      nothing: entry.nothing,
      stoppedReason: entry.stoppedReason,
      logTail: entry.log.tail(40),
      trusted: entry.trusted,
      aiAvailable: this.aiAllowed(entry),
      aiTried: entry.aiTried,
      aiRunning: entry.aiRunning,
      outsideRoot: running ? entry.outsideRoot : null,
    }
  }

  /** The helper may run: not already, not while something starts or runs fine, not twice in a row, not without limit. */
  private aiAllowed(entry: Entry): boolean {
    if (!entry.trusted || entry.aiRunning || PREVIEW_RUNNER_BUSY_PHASES.includes(entry.phase)) return false
    if (entry.phase === "running" && entry.proc?.isRunning()) return false
    return this.aiBudgetLeft(entry)
  }

  /** The helper's rate limits only (not the state of the start): a few runs per hour, not twice in a row. */
  private aiBudgetLeft(entry: Entry): boolean {
    const now = this.now()
    entry.aiRuns = entry.aiRuns.filter((at) => now - at < 3_600_000)
    if (entry.aiRuns.length >= (this.deps.aiHourlyLimit ?? 6)) return false
    const last = entry.aiRuns.at(-1)
    return last === undefined || now - last >= (this.deps.aiCooldownMs ?? 30_000)
  }

  /** One operation at a time per project: a second press waits for the first instead of racing it. */
  private exclusive<T>(entry: Entry, run: () => Promise<T>): Promise<T> {
    const result = entry.queue.then(run)
    entry.queue = result.catch(() => undefined)
    return result
  }

  /** `viewing`: a pane that is open on screen (or an agent) asks; `viewerId` tells one pane from another so a release is its own. */
  async status(projectId: string, options: { viewing?: boolean; viewerId?: string } = {}): Promise<PreviewRunnerStatus> {
    const entry = await this.entryFor(projectId)
    if (options.viewing) {
      entry.lastUsed = this.now()
      entry.viewers.set(options.viewerId ?? ANONYMOUS_VIEWER, this.now())
    }
    return this.view(entry)
  }

  /** A pane closed, hid or moved to another chat: it no longer holds this preview. The idle clock runs from its last ping. */
  releaseViewer(projectId: string, viewerId: string): void {
    this.entries.get(projectId)?.viewers.delete(viewerId)
  }

  /** Someone is looking at this preview right now: a pane pinged lately, or a page request went through the proxy. */
  private viewerActive(entry: Entry): boolean {
    const now = this.now()
    for (const [id, at] of entry.viewers) {
      if (now - at >= PREVIEW_RUNNER_VIEWER_TTL_MS) entry.viewers.delete(id)
    }
    return entry.viewers.size > 0 || now - entry.proxyAt < PREVIEW_RUNNER_PROXY_TTL_MS
  }

  private idleLimitMs(): number {
    if (this.deps.idleMs !== undefined) return this.deps.idleMs
    const minutes = this.deps.limits?.().idleMinutes
    return (minutes !== undefined && minutes > 0 ? minutes : PREVIEW_RUNNER_IDLE_MINUTES) * 60_000
  }

  private capPerProject(): number {
    const cap = this.deps.limits?.().maxPerProject
    return cap !== undefined && Number.isInteger(cap) && cap >= 1 ? cap : PREVIEW_RUNNER_MAX_PER_PROJECT
  }

  private groupOf(entry: Entry): string {
    try {
      return this.deps.projectOf?.(entry.projectId) ?? entry.projectId
    } catch {
      return entry.projectId
    }
  }

  /** Previews that take a slot of their project: starting ones and running ones. */
  private inUse(entry: Entry): boolean {
    return PREVIEW_RUNNER_BUSY_PHASES.includes(entry.phase) || (entry.phase === "running" && !!entry.proc?.isRunning())
  }

  /** Every preview that is up or coming up, for the process panel and the pid watchdog. */
  list(): PreviewInfo[] {
    const out: PreviewInfo[] = []
    for (const entry of this.entries.values()) {
      if (!this.inUse(entry)) continue
      out.push({
        key: entry.projectId,
        projectId: this.groupOf(entry),
        chatId: entry.projectId.startsWith("chat:") ? entry.projectId.slice(5) : null,
        name: entry.name,
        phase: entry.phase,
        port: entry.port,
        pid: entry.proc?.pid ?? null,
        startedAt: entry.startedAt,
        lastUsedAt: entry.lastUsed,
        viewerActive: this.viewerActive(entry),
      })
    }
    return out
  }

  /**
   * Stop a running preview that nobody is looking at (the cap, the pid watchdog). Looks again when its turn comes:
   * a preview someone opened meanwhile stays. True when it was stopped.
   */
  async evict(key: string): Promise<boolean> {
    const entry = this.entries.get(key)
    if (!entry || entry.phase !== "running") return false
    return this.exclusive(entry, async () => {
      if (entry.phase !== "running" || this.viewerActive(entry)) return false
      await this.reset(entry)
      entry.phase = "stopped"
      entry.stoppedReason = "evicted"
      entry.steps = []
      return true
    })
  }

  async logs(projectId: string, lines = 200): Promise<string[]> {
    return (await this.entryFor(projectId)).log.tail(Math.max(1, Math.min(lines, 500)))
  }

  /** The preview was used (a request to its port went through the proxy): it is not idle. */
  touchPort(port: number): void {
    for (const entry of this.entries.values()) {
      if (entry.port !== port || entry.phase !== "running") continue
      entry.lastUsed = this.now()
      entry.proxyAt = this.now()
    }
  }

  /** Root pids of the running previews: the preview's port rule treats them as project processes, not as Gora's own children. */
  rootPids(): Set<number> {
    const pids = new Set<number>()
    for (const entry of this.entries.values()) if (entry.proc?.pid && entry.proc.isRunning()) pids.add(entry.proc.pid)
    return pids
  }

  private takenPorts(except?: string): Set<number> {
    const ports = new Set<number>()
    for (const entry of this.entries.values()) if (entry.projectId !== except && entry.port !== null && (entry.proc?.isRunning() || PREVIEW_RUNNER_BUSY_PHASES.includes(entry.phase))) ports.add(entry.port)
    return ports
  }

  // ── start / stop ──────────────────────────────────────────────────────────

  /** Start the project's preview (or restart it). Returns once the start is under way; the status shows the progress. */
  async start(projectId: string, options: PreviewStartOptions = {}): Promise<PreviewRunnerStatus> {
    const entry = await this.entryFor(projectId)
    return this.exclusive(entry, () => this.startLocked(entry, options))
  }

  /** Is the project allowed to run its own code (remembering the confirmation that comes with this request)? */
  private async allowed(entry: Entry, options: PreviewStartOptions): Promise<boolean> {
    if (entry.trusted) return true
    if (!options.trust || !this.deps.trust) return false
    this.deps.trust.add(entry.projectId, await realpath(entry.root).catch(() => entry.root))
    entry.trusted = true
    return true
  }

  /**
   * A slot in the project's cap. Others over the cap that nobody looks at go, oldest first; when every one is in use the
   * start is refused. The last check and the reservation (phase "detecting") happen in one synchronous step, so two
   * starts of one project never both pass the check.
   */
  private async admit(entry: Entry): Promise<void> {
    const cap = this.capPerProject()
    const group = this.groupOf(entry)
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const others = [...this.entries.values()].filter((other) => other !== entry && this.groupOf(other) === group && this.inUse(other))
      if (others.length < cap) {
        entry.phase = "detecting"
        return
      }
      const victim = others.filter((other) => other.phase === "running" && !this.viewerActive(other)).sort((a, b) => a.lastUsed - b.lastUsed)[0]
      if (!victim) throw new PreviewCapError(cap, others.length)
      await this.evict(victim.projectId)
    }
    throw new PreviewCapError(cap, cap)
  }

  private async startLocked(entry: Entry, options: PreviewStartOptions): Promise<PreviewRunnerStatus> {
    if (!(await this.allowed(entry, options))) return this.view(entry)
    if (options.locale) entry.locale = options.locale
    if (options.reinstall) entry.reinstall = true
    if (PREVIEW_RUNNER_BUSY_PHASES.includes(entry.phase)) return this.view(entry)
    if (entry.phase === "running" && entry.proc?.isRunning()) return this.view(entry)
    await this.admit(entry)
    try {
      await this.reset(entry)
    } catch (error) {
      entry.phase = "failed"
      throw error
    }
    const token = entry.token
    entry.phase = "detecting"
    entry.startedAt = this.now()
    entry.lastUsed = this.now()
    this.setSteps(entry, [{ code: "detect", state: "active" }])
    void this.runStart(entry, token).catch((error) => this.fail(entry, token, "start-failed", errorText(error)))
    return this.view(entry)
  }

  /** Added work changed the dependencies: the next start installs first, and a running preview restarts now. */
  async dependenciesChanged(projectId: string): Promise<void> {
    const entry = await this.entryFor(projectId)
    entry.reinstall = true
    if (entry.phase === "running" && entry.proc?.isRunning()) await this.restart(projectId, { reinstall: true })
  }

  /** Stop and start again. */
  async restart(projectId: string, options: PreviewStartOptions = {}): Promise<PreviewRunnerStatus> {
    const entry = await this.entryFor(projectId)
    return this.exclusive(entry, async () => {
      if (!entry.trusted) return this.startLocked(entry, options)
      await this.reset(entry)
      entry.phase = "idle"
      return this.startLocked(entry, options)
    })
  }

  async stop(projectId: string): Promise<PreviewRunnerStatus> {
    const entry = await this.entryFor(projectId)
    return this.exclusive(entry, async () => {
      await this.reset(entry)
      entry.phase = "stopped"
      entry.stoppedReason = null
      entry.steps = []
      return this.view(entry)
    })
  }

  /** Stop every preview of the given projects (project deleted); unknown ids are ignored. */
  async stopProjects(projectIds: readonly string[]): Promise<void> {
    for (const id of projectIds) {
      const entry = this.entries.get(id)
      if (!entry) continue
      await this.exclusive(entry, async () => {
        await this.reset(entry)
        entry.phase = "stopped"
        entry.steps = []
      })
    }
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.entries.values()].map((entry) =>
      this.exclusive(entry, async () => {
        await this.reset(entry)
        entry.phase = "stopped"
      }),
    ))
  }

  /** Stop the previews nobody used for the idle limit. Returns the stopped project ids. */
  async stopIdle(): Promise<string[]> {
    const limit = this.idleLimitMs()
    const stopped: string[] = []
    const unused = (entry: Entry) => entry.phase !== "running" || this.now() - entry.lastUsed < limit || this.viewerActive(entry)
    for (const entry of [...this.entries.values()]) {
      if (unused(entry)) continue
      await this.exclusive(entry, async () => {
        // Looked at while this waited its turn?
        if (unused(entry)) return
        await this.reset(entry)
        entry.phase = "stopped"
        entry.stoppedReason = "idle"
        stopped.push(entry.projectId)
      })
    }
    return stopped
  }

  /** Kill what runs, cancel what is in flight, forget the progress. Never touches a process this runner did not start. */
  private async reset(entry: Entry): Promise<void> {
    entry.token += 1
    entry.abort?.abort()
    entry.abort = null
    await this.killProc(entry)
    entry.aiRunning = false
    entry.failure = null
    entry.nothing = null
    entry.stoppedReason = null
    entry.readyAt = null
    entry.port = null
    await rm(join(entry.root, STATE_FILE), { force: true }).catch(() => {})
    entry.log.closeFile()
  }

  /** Stop the entry's process (its whole group) without it counting as a crash. */
  private async killProc(entry: Entry): Promise<void> {
    const proc = entry.proc
    entry.proc = null
    if (!proc) return
    entry.stopping += 1
    try {
      await proc.stop(this.deps.stopGraceMs)
    } finally {
      entry.stopping -= 1
    }
  }

  // ── progress ──────────────────────────────────────────────────────────────

  /** The phase as it is now (async work in between may have changed it; the compiler's narrowing cannot see that). */
  private phaseOf(entry: Entry): PreviewRunnerPhase {
    return entry.phase
  }

  private failureOf(entry: Entry): Entry["failure"] {
    return entry.failure
  }

  private setSteps(entry: Entry, steps: PreviewStepInfo[]): void {
    entry.steps = steps
  }

  private step(entry: Entry, code: PreviewStepInfo["code"], params?: PreviewStepInfo["params"]): void {
    for (const step of entry.steps) if (step.state === "active") step.state = "done"
    entry.steps.push({ code, ...(params ? { params } : {}), state: "active" })
    if (entry.steps.length > 12) entry.steps.splice(0, entry.steps.length - 12)
  }

  private fail(entry: Entry, token: number, code: PreviewFailureCode, message?: string, recipeCode?: string): void {
    if (entry.token !== token) return
    for (const step of entry.steps) if (step.state === "active") step.state = "failed"
    // While the helper works the owner sees its progress; the failure goes back to it as the tool's answer.
    entry.phase = entry.aiRunning ? "asking-ai" : "failed"
    entry.failure = { code, ...(message ? { message } : {}), ...(recipeCode ? { recipeCode } : {}) }
  }

  /** A process that is gone: a Python program that could not import what it needs says so, and this server cannot install it. */
  private crashCode(entry: Entry): PreviewFailureCode {
    return entry.log.tail(40).some((line) => /ModuleNotFoundError|No module named/.test(line)) ? "python-deps" : "crashed"
  }

  private finishSteps(entry: Entry): void {
    for (const step of entry.steps) if (step.state === "active") step.state = "done"
  }

  // ── the start itself ──────────────────────────────────────────────────────

  private async runStart(entry: Entry, token: number): Promise<void> {
    const dir = await ensureGoraDir(entry.root).catch(() => null)
    if (dir) entry.log.openFile(join(entry.root, LOG_FILE))
    entry.log.clear()
    const detection = await detectPreview(entry.root)
    if (entry.token !== token) return
    if (detection.kind === "nothing") {
      if (detection.reason === "unknown" && !entry.aiTried && (await this.agentAvailable())) {
        // An app we have no recipe for: ask the helper without waiting for another press.
        await this.runAi(entry, token, null)
        return
      }
      this.finishSteps(entry)
      entry.phase = "nothing"
      entry.nothing = { reason: detection.reason }
      return
    }
    entry.source = detection.source
    // A guess from the stack (often only the front end) or from a launch.json is not a recipe somebody confirmed. The helper
    // goes first: it follows .gora/RUN.md when there is one, otherwise reads the project, starts every part the app needs
    // (api, database, web) and writes the guide; what it starts is saved as the recipe. The guess stays as the fallback.
    if (detection.source !== "recipe" && !entry.aiTried && this.aiBudgetLeft(entry) && (await this.agentAvailable())) {
      await this.runAi(entry, token, null)
      if (entry.token !== token) return
      const phase = this.phaseOf(entry)
      if (phase === "running" || phase === "nothing") return
      entry.failure = null
      entry.phase = "detecting"
    }
    await this.launch(entry, token, detection.recipe, detection.source, detection.label)
  }

  private async agentAvailable(): Promise<boolean> {
    try {
      return (await this.deps.agent?.()) != null
    } catch {
      return false
    }
  }

  /** Order: base, then the project's secrets, then the recipe's own (PORT and host names stay the recipe's). */
  private childEnv(extra: Record<string, string>, projectKey?: string): Record<string, string> {
    const secrets = projectKey ? (this.deps.secretsEnv?.(projectKey) ?? {}) : {}
    return { ...(this.deps.baseEnv?.() ?? defaultBaseEnv()), ...secrets, ...extra }
  }

  /**
   * Install, start, wait. Resolves "running" or "failed" (the entry says why); never throws for a
   * bad recipe or a crash. A start that was superseded (token changed) resolves "failed" silently.
   */
  private async launch(entry: Entry, token: number, raw: unknown, source: PreviewRecipeSource, label?: string): Promise<"running" | "failed"> {
    let validated
    try {
      validated = await validateRecipe(raw, entry.root)
    } catch (error) {
      this.fail(entry, token, "bad-recipe", errorText(error), error instanceof PreviewRecipeError ? error.code : undefined)
      return "failed"
    }
    const recipe = validated.recipe
    const port = await allocatePort({
      preferred: recipe.port,
      seed: entry.projectId,
      taken: this.takenPorts(entry.projectId),
      reserved: (candidate) => this.deps.isReserved?.(candidate) ?? false,
      isFree: this.deps.isPortFree ?? portIsFree,
    })
    if (entry.token !== token) return "failed"
    if (port === null) {
      this.fail(entry, token, "no-free-port")
      return "failed"
    }
    entry.port = port
    entry.source = source
    entry.command = displayCommand(recipe.command)
    const what = label ?? recipe.label ?? "app"
    const values = { port, host: PREVIEW_RUNNER_BIND_HOST }
    // The helper's own abort (set by runAi) stays the one a stop cancels.
    const abort = source === "ai" && entry.abort ? entry.abort : new AbortController()
    if (source !== "ai") entry.abort = abort
    const push = (line: string) => entry.log.push(line)
    entry.outsideRoot = null

    // A recipe without install steps (a launcher) in a fresh copy of a chat: the project's own install first.
    let installSteps = recipe.install ?? []
    let installCwds = validated.installCwds
    const reinstall = entry.reinstall === true
    entry.reinstall = false
    let installNeeded = installSteps.length > 0 && (reinstall || !(recipe.installUnless && (await exists(join(validated.cwd, recipe.installUnless)))))
    if (!installSteps.length) {
      const missing = await missingNodeInstall(entry.root, { evenIfPresent: reinstall })
      if (missing) {
        installSteps = [{ command: missing }]
        installCwds = [entry.root]
        installNeeded = true
      }
    }
    if (reinstall) {
      // pnpm can read a tree that lacks a newly needed package as in sync: relink everything
      installSteps = installSteps.map((step) => (step.command[0]?.split("/").pop() === "pnpm" && step.command[1] === "install" && !step.command.includes("--force") ? { ...step, command: [...step.command, "--force"] } : step))
      await clearDevServerCaches(entry.root)
    }
    if (entry.token !== token) return "failed"
    if (installNeeded) {
      entry.phase = "installing"
      this.step(entry, "install", { manager: installSteps[0]!.command[0]!.split("/").pop()! })
      for (const [index, step] of installSteps.entries()) {
        push(`$ ${displayCommand(step.command)}`)
        const exit = await runToEnd({
          argv: expandArgv(step.command, values),
          cwd: installCwds[index]!,
          env: this.childEnv(recipeEnv(recipe.env, values), entry.projectId),
          onLine: push,
          timeoutMs: this.deps.installTimeoutMs ?? 10 * 60_000,
          signal: abort.signal,
        })
        if (entry.token !== token) return "failed"
        if (exit.timedOut || exit.code !== 0) {
          this.fail(entry, token, "install-failed", exit.error ?? (exit.timedOut ? "timeout" : `exit ${exit.code ?? exit.signal}`))
          return "failed"
        }
      }
    }

    entry.phase = "starting"
    this.step(entry, "start", { label: what })
    push(`$ ${displayCommand(recipe.command)}  (port ${port})`)
    const proc = ManagedProcess.start({ argv: expandArgv(recipe.command, values), cwd: validated.cwd, env: this.childEnv(recipeEnv(recipe.env, values), entry.projectId), onLine: push })
    entry.proc = proc
    void proc.exited.then((exit) => {
      if (entry.proc !== proc || entry.token !== token || entry.stopping > 0) return
      // The leader is gone. Its children may still serve (a wrapper that forked): only a silent group is a crash.
      if (proc.groupAlive()) return
      const reason = exit.error ?? (exit.signal ? `signal ${exit.signal}` : `exit ${exit.code}`)
      entry.proc = null
      this.fail(entry, token, this.crashCode(entry), reason)
    })
    entry.phase = "waiting"
    this.step(entry, "wait", { port })
    const ready = await waitForHttp({
      port,
      path: recipe.readyPath,
      timeoutMs: this.deps.readyTimeoutMs ?? 120_000,
      alive: () => entry.token === token && (proc.isRunning() || proc.groupAlive()),
      owned: () => portOwnedByTree(port, proc.pid),
      signal: abort.signal,
    })
    if (entry.token !== token) return "failed"
    if (!ready) {
      if (this.phaseOf(entry) !== "failed") {
        const alive = proc.isRunning() || proc.groupAlive()
        this.fail(entry, token, alive ? "not-ready" : this.crashCode(entry), alive ? undefined : entry.log.tail(1)[0])
      }
      // Whatever it left running is no use without an answer.
      if (entry.proc === proc) await this.killProc(entry)
      return "failed"
    }
    // Where the page really comes from: a launcher may serve another copy (a temp checkout of a branch), and then the
    // preview — and «Было/Стало» — show something else than this folder. Said in the status, never refused.
    const servedFrom = portOwnerCwd(port, proc.pid)
    entry.outsideRoot = servedFrom && outsideFolder(servedFrom, entry.root) ? servedFrom : null
    if (entry.outsideRoot) push(`[gora] the page is served from ${entry.outsideRoot}, outside ${entry.root}`)
    // Saved first, then announced: whoever sees «running» can rely on the state file and the recipe being there.
    try {
      writeFresh(join(entry.root, STATE_FILE), JSON.stringify({ port, pid: proc.pid, startedAt: entry.startedAt }))
    } catch {
      /* no state file: after a restart the preview just reads as stopped */
    }
    if (source === "ai") await saveRecipe(entry.root, { ...recipe, port }).catch(() => {})
    if (entry.token !== token) return "failed"
    this.finishSteps(entry)
    entry.phase = "running"
    entry.readyAt = this.now()
    entry.lastUsed = this.now()
    entry.failure = null
    return "running"
  }

  // ── the AI helper ─────────────────────────────────────────────────────────

  /** «Попросить ИИ»: the helper works out how to start the project and starts it. */
  async askAi(projectId: string, options: PreviewStartOptions = {}): Promise<PreviewRunnerStatus> {
    const entry = await this.entryFor(projectId)
    return this.exclusive(entry, async () => {
      // Not for a project that has not been allowed to run, a healthy running preview (a reset would kill it), or past the limits.
      if (!entry.trusted || !this.aiAllowed(entry)) return this.view(entry)
      if (options.locale) entry.locale = options.locale
      const previousFailure = entry.failure
      const previousLog = entry.log.tail(25)
      await this.reset(entry)
      const token = entry.token
      entry.phase = "asking-ai"
      entry.startedAt = this.now()
      entry.lastUsed = this.now()
      this.setSteps(entry, [])
      void this.runAi(entry, token, previousFailure ? { failure: previousFailure.message ?? previousFailure.code, log: previousLog } : null).catch((error) =>
        this.fail(entry, token, "ai-failed", errorText(error)),
      )
      return this.view(entry)
    })
  }

  private async runAi(entry: Entry, token: number, previous: { failure: string; log: string[] } | null): Promise<void> {
    entry.aiTried = true
    entry.aiRuns.push(this.now())
    entry.aiRunning = true
    entry.phase = "asking-ai"
    this.setSteps(entry, [{ code: "ai-look", state: "active" }])
    if (!entry.log.tail(1).length) {
      const dir = await ensureGoraDir(entry.root).catch(() => null)
      if (dir) entry.log.openFile(join(entry.root, LOG_FILE))
    }
    let agent: PreviewAgent | null = null
    try {
      agent = (await this.deps.agent?.()) ?? null
    } catch {
      agent = null
    }
    if (entry.token !== token) return
    if (!agent) {
      entry.aiRunning = false
      this.fail(entry, token, "ai-unavailable")
      return
    }
    const abort = new AbortController()
    entry.abort = abort
    const timeout = setTimeout(() => abort.abort(), this.deps.aiTimeoutMs ?? 6 * 60_000)
    timeout.unref?.()
    const host = this.toolHost(entry, token)
    const runGuide = await readRunGuide(entry.root)
    if (entry.token !== token) return
    const tools = createPreviewAgentTools(entry.root, host, { onStart: () => entry.token === token && this.step(entry, "ai-run") })
    let text = ""
    try {
      text = await agent({ system: PREVIEW_AGENT_SYSTEM, prompt: previewAgentPrompt({ projectName: entry.name, failure: previous?.failure, log: previous?.log, locale: entry.locale, runGuide }), tools, signal: abort.signal })
    } catch (error) {
      clearTimeout(timeout)
      if (entry.token !== token) return
      entry.aiRunning = false
      this.fail(entry, token, "ai-failed", abort.signal.aborted ? "timeout" : errorText(error))
      return
    }
    clearTimeout(timeout)
    if (entry.token !== token) return
    entry.aiRunning = false
    if (this.phaseOf(entry) === "running") return
    const mark = text.split("\n").find((line) => line.trim().startsWith(NOTHING_MARK))
    if (mark) {
      this.finishSteps(entry)
      entry.phase = "nothing"
      entry.nothing = { reason: "unknown", message: mark.trim().slice(NOTHING_MARK.length).trim().slice(0, 300) }
      entry.failure = null
      return
    }
    this.fail(entry, token, "ai-failed", text.trim().slice(0, 400))
  }

  /** What the helper's `preview` tool does: the same start, stop, status as the owner's buttons, on this one project. */
  private toolHost(entry: Entry, token: number): PreviewToolHost {
    const alive = () => entry.token === token
    // The model may call the tool twice at once: one call at a time, or the second launch would overwrite the first one's process.
    const serial = <T>(run: () => Promise<T>): Promise<T> => {
      const result = entry.toolQueue.then(run)
      entry.toolQueue = result.catch(() => undefined)
      return result
    }
    return {
      start: (raw) =>
        serial(async () => {
          if (!alive()) return { status: "cancelled" }
          await this.killProc(entry)
          if (!alive()) return { status: "cancelled" }
          entry.failure = null
          entry.phase = "starting"
          entry.log.push("--- the helper starts the preview ---")
          const outcome = await this.launch(entry, token, raw, "ai", (raw as { label?: string })?.label)
          if (outcome === "running") return { status: "running", port: entry.port, saved: true }
          const failure = this.failureOf(entry)
          return { status: "failed", reason: failure?.code ?? "start-failed", message: failure?.message ?? null, logTail: entry.log.tail(30) }
        }),
      stop: () =>
        serial(async () => {
          await this.killProc(entry)
          if (alive()) entry.phase = "asking-ai"
          return { status: "stopped" }
        }),
      status: () => ({ phase: entry.phase, port: entry.port, failure: entry.failure, running: entry.proc?.isRunning() ?? false, logTail: entry.log.tail(15) }),
      logs: (lines) => entry.log.tail(lines),
    }
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

export class PreviewProjectMissingError extends Error {
  constructor(readonly projectId: string) {
    super(`project ${projectId} not found`)
  }
}

export type { PreviewRecipe }
