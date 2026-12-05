import { execFile, spawn as spawnChild } from "node:child_process"
import { randomBytes } from "node:crypto"
import { constants } from "node:fs"
import { access, realpath } from "node:fs/promises"
import { basename, isAbsolute, relative, resolve } from "node:path"
import type { Readable, Writable } from "node:stream"
import { DarwinPlatformProvider } from "../../platform/darwin"
import { macToolPaths } from "../../agent-tools/paths"
import {
  DEFAULT_TERMINAL_LIMIT_MS, MAX_MANAGED_SERVICES, RejectionCode, SERVICE_EXITED_KEEP, SERVICE_EXITED_KEEP_MS, isStandingGrant, operationArgsSchemas, type CommandEnvelope,
  type InstallSpec,
} from "../../../../shared/executor-protocol"
import type { ExecutorAuditInput, ExecutorAuditSink } from "../audit"
import type { DelegationVerifier, EffectiveScope } from "../delegation"
import type { GrantStore, OwnedWorkStopResult } from "../grant-store"
import { inspectPersistenceArgv, inspectPersistenceInput, type PersistenceRule } from "../persistence-policy"
import { runBindingRejection } from "./authority"
import type { ServiceLedgerEntry } from "../service-ledger"
import { ServiceRing, describeCommand, lastLines, summarizeArgv, viewOf, type ManagedService, type ManagedServiceView, type ServiceStopReason } from "./managed-services"

const CHUNK_BYTES = 64 * 1024
const OUTPUT_BYTES = 32 * 1024 * 1024
const INPUT_BYTES = 64 * 1024
const DEFAULT_PATH = "/usr/bin:/bin:/usr/sbin:/sbin"
/** How long service.start watches a fresh process before it answers: a server that dies at once (port busy, bad command) is reported, not listed. */
const SERVICE_SETTLE_MS = 1_500
const SERVICE_WATCH_MS = 2_000
const SERVICE_LOG_DEFAULT_BYTES = 16 * 1024
/** Grant ends that standing access carries a service through: a reconnect, Mac sleep, the daily renewal. Revocation and the end of standing access never do. */
const STANDING_CARRIES = new Set(["SUSPENDED", "DISCONNECTED", "EXPIRED"])
const FIXED_INSTALL_PROGRAMS = new Set(["brew", "codesign", "spctl", "pkgutil", "hdiutil", "ditto", "cp", "installer", "mas"])
const FIXED_INSTALL_ENV = new Set(["HOMEBREW_NO_AUTO_UPDATE", "HOMEBREW_NO_INSTALL_FROM_API", "HOMEBREW_NO_ENV_HINTS", "HOMEBREW_NO_INSTALL_UPGRADE", "HOMEBREW_NO_INSTALL_CLEANUP", "HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK", "CI"])

/** `started` is the OS start time (UTC, C locale, as `ps -o lstart` prints it) and `exe` the command path `ps` printed; both absent when not read. */
export interface TerminalProcessInfo { pid: number; ppid: number; pgid: number; name: string; started?: string; exe?: string }
export interface TerminalChild {
  readonly pid?: number
  readonly stdin: Writable
  readonly stdout: Readable
  readonly stderr: Readable
  on(event: "error", listener: (error: Error) => void): this
  on(event: "exit" | "close", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this
}
export interface TerminalSpawnOptions {
  cwd: string
  env: NodeJS.ProcessEnv
  detached: true
  stdio: ["pipe", "pipe", "pipe"]
  shell: false
}
export interface TerminalSurvivor { pid: number; name: string }
export interface TerminalCompletion {
  outcome: "success" | "error" | "cancelled" | "uncancellable"
  exitCode: number | null
  signal: NodeJS.Signals | null
  code?: RejectionCode
  survivors?: readonly TerminalSurvivor[]
  /** Group/known-PID probes were used; unobserved escaped children are unknown. */
  observationLimited?: boolean
  /** Why Gora itself stopped the command (absent when the command ended on its own). */
  stopReason?: TerminalStopReason
  /** The time limit that applied when `stopReason` is "time-limit". */
  limitMs?: number
}
/** time-limit: the command ran past its limit; run-cancelled: the agent's call or the run was cancelled; access-ended: the grant ended. */
export type TerminalStopReason = "time-limit" | "run-cancelled" | "access-ended"
/** How long the process-table snapshot of the watcher may take. A busy Mac (a build using every core) answers slowly;
 * that must never be taken for a reason to kill the build. */
const WATCH_OBSERVE_MS = 4_000
type TerminalEventPayload =
  | { type: "output"; stream: "stdout" | "stderr"; data: Uint8Array }
  | { type: "truncated"; notice: string }
  | { type: "exit"; result: TerminalCompletion }
  | { type: "uncancellable"; survivors: readonly TerminalSurvivor[] }
export type TerminalEvent = { commandId: string; grantId: string } & TerminalEventPayload
type TerminalRejection = { ok: false; code: RejectionCode; unavailable?: "interactive"; /** Which persistence rule matched (the agent and the owner are told in plain words). */ rule?: PersistenceRule; /** A service.* refusal: a sentence the model can act on, plus facts (exit code, output tail). */ details?: Record<string, unknown> }
export type TerminalResult = TerminalRejection | {
  ok: true
  commandId: string
  pid?: number
  pgid?: number
  bytesIn?: number
  completion?: Promise<TerminalCompletion>
  /** service.* answers. */
  data?: Record<string, unknown>
}

/** Local-only input, constructed after install identity review; never wire args. */
export interface FixedInstallCommand {
  argv: readonly string[]
  cwd: string
  env?: Readonly<Record<string, string>>
  onOutput?(stream: "stdout" | "stderr", data: Uint8Array): void
}
export interface TerminalExecutionContext {
  signal: AbortSignal
  /** Optional executor-channel observer; payloads contain JSON data only. */
  emit?(data: unknown): void
}

export interface TerminalCapabilityOptions {
  grantStore: Pick<GrantStore, "getStatus" | "peek" | "registerOwnedWork">
  /** Trusted local paths, never taken from command arguments or process.env. */
  homeDirectory: string
  cwdRoots?: readonly string[]
  /** Absolute, local PATH entries supplied by the platform provider. No cwd lookup. */
  path?: readonly string[]
  delegations?: DelegationVerifier
  audit: Pick<ExecutorAuditSink, "record">
  onEvent?(event: TerminalEvent): void
  onError?(error: unknown): void
  spawn?(program: string, args: string[], options: TerminalSpawnOptions): TerminalChild
  kill?(pid: number, signal: NodeJS.Signals | 0): void
  listProcesses?(): Promise<readonly TerminalProcessInfo[]>
  sleep?(ms: number): Promise<void>
  realpath?(path: string): Promise<string>
  access?(path: string, mode: number): Promise<void>
  /** True while the owner's standing access is on: a standing grant's services then outlive a reconnect, Mac sleep and grant renewal. Absent: nothing outlives its grant. */
  standingActive?(): boolean
  /** A service started, ended or was listed differently: the owner's panel redraws. */
  onServicesChanged?(): void
  serviceSettleMs?: number
  /** Remembers running service groups across a crash of Gora (service-ledger.ts). */
  ledger?: {
    add(entry: Pick<ServiceLedgerEntry, "pid" | "program" | "name"> & Partial<Pick<ServiceLedgerEntry, "command" | "cwd">>): Promise<void>
    remove(pid: number): Promise<void>
    /** Leftovers of an earlier launch: they count to the cap like running services. */
    leftovers?(): readonly unknown[]
  }
  /** Wall clock for service start/stop times (tests). */
  now?(): number
}

interface RunningCommand {
  command: CommandEnvelope
  scope: EffectiveScope
  program: string
  child?: TerminalChild
  pgid?: number
  parentExited: boolean
  stdioClosed: boolean
  observationLimited: boolean
  failed: boolean
  exitCode: number | null
  signal: NodeJS.Signals | null
  stopping: boolean
  done: boolean
  bytesOut: number
  bytesIn: number
  truncated: boolean
  pendingInput: string
  inputQueue: Promise<void>
  observed: Map<number, string>
  /** Start time of each observed pid, as first seen: a pid whose start time changes is another process and is not listed as ours (display only). */
  identities: Map<number, { started: string }>
  /** The group leader's pid now belongs to another process: the group number is no longer ours and its rows are not listed. */
  groupForeign: boolean
  ready: Promise<void>
  markReady(): void
  completion: Promise<TerminalCompletion>
  complete(result: TerminalCompletion): void
  unregister(): void
  removeAbortListener(): void
  stopPromise?: Promise<OwnedWorkStopResult>
  timer?: ReturnType<typeof setTimeout>
  /** Fires when the command has run for its whole limit. */
  limitTimer?: ReturnType<typeof setTimeout>
  limitMs: number
  stopReason?: TerminalStopReason
  startedAt: number
  fixedInstall?: FixedInstallCommand
  emit?(data: unknown): void
  /** Set for a managed service: not bound to the run, no time limit, output goes to the service's ring buffer. */
  managed?: ManagedService
}

/** Who is asking about services: the chat, profile and owner of the caller's grant. */
interface ServiceCaller { chatId: string; profileId: string; ownerId: string }

const safeId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,255}$/.test(value)
const inside = (path: string, root: string) => { const rel = relative(root, path); return rel === "" || (!rel.startsWith("../") && rel !== ".." && !isAbsolute(rel)) }
const samePath = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((part, index) => part === b[index])
const sameInstall = (a: InstallSpec | undefined, b: InstallSpec | undefined): boolean => !!a && !!b &&
  (["kind", "identifier", "displayName", "source", "expectedTeamId", "expectedSha256"] as const).every(key => a[key] === b[key])

const PS_LSTART = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(\S.*?)\s*$/
/**
 * Parses `ps -axo pid=,ppid=,pgid=,lstart=,comm=` (keywords valid on macOS BSD ps and Linux procps, C locale, UTC). A line
 * that does not match is skipped; output with content but no readable line is a parse failure (the caller treats the
 * listing as unavailable, so nothing is proven from it).
 */
export function parseProcessList(stdout: string): TerminalProcessInfo[] {
  const rows: TerminalProcessInfo[] = []
  let content = 0
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue
    content++
    const match = PS_LSTART.exec(line)
    if (match) rows.push({ pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]), started: match[4].replace(/\s+/g, " "), exe: match[5], name: basename(match[5]) })
  }
  if (content && !rows.length) throw new Error("unreadable ps output")
  return rows
}
/** A snapshot of comm names only: never obtain full argv or environment for auditing. */
async function listLocalProcesses(): Promise<TerminalProcessInfo[]> {
  return new Promise((done, fail) => {
    execFile("/bin/ps", ["-axo", "pid=,ppid=,pgid=,lstart=,comm="], {
      env: { PATH: DEFAULT_PATH, LANG: "C", LC_ALL: "C", TZ: "UTC" }, timeout: 5_000, maxBuffer: 8 * 1024 * 1024,
    }, (error, stdout) => {
      if (error) return fail(error)
      try { done(parseProcessList(stdout)) } catch (parseError) { fail(parseError) }
    })
  })
}

/**
 * Executes only already-admitted envelopes. Admission/replay is not repeated.
 * Spawn returns an internal handle; forward onEvent bytes as encrypted cmd.event
 * frames and await completion for the terminal result. There is no constrained
 * shell or PTY implementation. Broad access and this policy are not a sandbox.
 * Process snapshots can report observed escapes; they cannot prove no escape.
 */
export class TerminalCapability {
  readonly #options: TerminalCapabilityOptions
  readonly #realpath: (path: string) => Promise<string>
  readonly #roots: Promise<readonly string[] | undefined>
  readonly #path: string
  readonly #running = new Map<string, RunningCommand>()
  #processListingUnavailable = false

  constructor(options: TerminalCapabilityOptions) {
    this.#options = { ...options }
    this.#realpath = options.realpath ?? realpath
    const paths = options.path ?? [...new DarwinPlatformProvider().getPathConfig().commonPaths, resolve(options.homeDirectory, ".local/bin"), macToolPaths(options.homeDirectory).bin]
    if (!isAbsolute(options.homeDirectory) || options.homeDirectory.includes("\0") ||
      !paths.length || paths.some(path => !isAbsolute(path) || /[\0:\r\n]/.test(path) || path.split("/").includes(".."))) {
      throw new TypeError("Terminal paths must be trusted absolute local paths")
    }
    this.#path = paths.join(":")
    // Resolve trusted anchors once. Later root symlink rebinding cannot expand
    // authority. Catch here as construction may precede the first execute call.
    this.#roots = Promise.all((options.cwdRoots ?? [options.homeDirectory]).map(path => this.#realpath(path)))
      .then(roots => roots.length && roots.every(isAbsolute) ? Object.freeze(roots) : undefined)
      .catch(error => { this.#error(error); return undefined })
  }

  async execute(command: CommandEnvelope, effectiveScope: EffectiveScope, context?: TerminalExecutionContext): Promise<TerminalResult> {
    if (context?.signal.aborted) return this.#reject(command, RejectionCode.GRANT_REVOKED)
    const serviceOp = command.op.startsWith("service.")
    if ((command.scope !== "terminal" && command.scope !== "computer.full") ||
      !effectiveScope.scopes.includes(command.scope) || !(serviceOp || command.op.startsWith("terminal."))) return this.#reject(command, RejectionCode.SCOPE_DENIED)
    const authority = this.#authority(command, effectiveScope)
    if (authority) return this.#reject(command, authority)
    if (serviceOp) return this.#serviceOperation(command, effectiveScope, context)
    if (command.op === "terminal.stdin") return this.#stdin(command, effectiveScope, context?.signal)
    if (command.op !== "terminal.spawn") return this.#reject(command, RejectionCode.SCOPE_DENIED)
    const parsed = operationArgsSchemas["terminal.spawn"].safeParse(command.args)
    if (!parsed.success) return this.#reject(command, RejectionCode.SCOPE_DENIED)
    if (parsed.data.interactive) return { ...this.#reject(command, RejectionCode.SCOPE_DENIED), unavailable: "interactive" }
    return this.#spawnCommand(command, effectiveScope, parsed.data, undefined, context)
  }

  /**
   * Reuses process-group ownership without granting terminal authority to an
   * install grant. Only the local install adapter calls this method: the wire
   * still carries exactly install.run {}. Password/UI handoffs are not runnable
   * here, stdin is closed, and artifact/tool output stays with the local adapter.
   */
  async runFixedInstall(command: CommandEnvelope, effectiveScope: EffectiveScope, fixed: FixedInstallCommand, context?: TerminalExecutionContext): Promise<TerminalResult> {
    if (context?.signal.aborted) return this.#reject(command, RejectionCode.GRANT_REVOKED)
    if (command.scope !== "install.typed" || command.op !== "install.run" || !operationArgsSchemas["install.run"].safeParse(command.args).success) {
      return this.#reject(command, RejectionCode.SCOPE_DENIED)
    }
    const authority = this.#authority(command, effectiveScope)
    if (authority) return this.#reject(command, authority)
    const parsed = operationArgsSchemas["terminal.spawn"].safeParse({ argv: fixed.argv, cwd: fixed.cwd })
    if (!parsed.success || !isAbsolute(parsed.data.argv[0]) || Object.entries(fixed.env ?? {}).some(([key, value]) => !FIXED_INSTALL_ENV.has(key) || value !== "1")) {
      return this.#reject(command, RejectionCode.SCOPE_DENIED)
    }
    // Snapshot caller-owned values before the first asynchronous operation.
    const checked: FixedInstallCommand = { argv: [...parsed.data.argv], cwd: fixed.cwd,
      ...(fixed.env ? { env: { ...fixed.env } } : {}), ...(fixed.onOutput ? { onOutput: fixed.onOutput } : {}) }
    return this.#spawnCommand(command, effectiveScope, parsed.data, checked, context)
  }

  async #spawnCommand(command: CommandEnvelope, effectiveScope: EffectiveScope, request: { argv: readonly string[]; cwd?: string; timeoutMs?: number }, fixed?: FixedInstallCommand, context?: TerminalExecutionContext, managed?: ManagedService): Promise<TerminalResult> {
    // A managed service is not bound to the run: its abort signal is never listened to (service.start watches it only while it settles).
    const signal = managed ? undefined : context?.signal
    const argv = [...request.argv]
    const early = inspectPersistenceArgv(argv)
    if (!early.allowed) return this.#policy(command, early.rule)
    if (this.#running.has(command.commandId)) return this.#reject(command, RejectionCode.REPLAY_REJECTED)
    // Detached snapshots prevent a caller from changing the payload across awaits.
    const checked = { ...command, agentPath: [...command.agentPath], args: fixed ? {} : { ...request, argv } } as CommandEnvelope
    const checkedScope: EffectiveScope = {
      scopes: [...effectiveScope.scopes],
      ...(effectiveScope.fileRoots ? { fileRoots: effectiveScope.fileRoots.map(root => ({ ...root })) } : {}),
      ...(effectiveScope.install ? { install: { ...effectiveScope.install } } : {}),
    }
    let markReady!: () => void
    let complete!: (result: TerminalCompletion) => void
    const state: RunningCommand = {
      command: checked, scope: checkedScope, program: basename(argv[0]), parentExited: false, stdioClosed: false, observationLimited: false, failed: false,
      exitCode: null, signal: null, stopping: false, done: false, bytesOut: 0, bytesIn: 0, truncated: false,
      pendingInput: "", inputQueue: Promise.resolve(), observed: new Map(), identities: new Map(), groupForeign: false,
      ready: new Promise(resolve => { markReady = resolve }), markReady: () => markReady(),
      completion: new Promise(resolve => { complete = resolve }), complete: result => complete(result),
      unregister: () => undefined, removeAbortListener: () => undefined, startedAt: performance.now(),
      limitMs: "timeoutMs" in request && typeof request.timeoutMs === "number" ? request.timeoutMs : DEFAULT_TERMINAL_LIMIT_MS, ...(fixed ? { fixedInstall: fixed } : {}),
      ...(context?.emit && !managed ? { emit: context.emit } : {}), ...(managed ? { managed } : {}),
    }
    this.#running.set(command.commandId, state)
    try {
      // This placeholder owns even the pre-spawn window. Revocation marks it
      // stopping synchronously and waits for spawn/preflight to settle.
      state.unregister = this.#options.grantStore.registerOwnedWork(command.grantId, {
        id: managed ? `service:${managed.id}` : `terminal:${command.commandId}`, kind: "process-group",
        stop: stopContext => {
          // A task's end is not the end of what the owner asked to keep running: the service stays listed in the owner's panel
          // and under the owner's Stop; revocation, expiry, unpairing and access-off still stop it.
          if (managed && stopContext.reason === "COMPLETED") { managed.carried = true; return { outcome: "ABORTED" } }
          // Standing access owns its services: the grant under them may end (reconnect, sleep, renewal) while the mode stays on.
          if (managed?.standing && STANDING_CARRIES.has(stopContext.reason) && this.#options.standingActive?.()) { managed.carried = true; return { outcome: "ABORTED" } }
          if (managed) managed.stopReason ??= "access-ended"; else state.stopReason ??= "access-ended"
          return this.#stop(state)
        },
      })
    } catch {
      state.markReady()
      this.#running.delete(command.commandId)
      return this.#reject(command, this.#authority(checked, checkedScope) ?? RejectionCode.SCOPE_DENIED)
    }
    // Per-command cancellation reuses the reviewed group cleanup; it never
    // revokes the grant or affects a different command's process group.
    if (signal) {
      const abort = () => { state.stopReason ??= "run-cancelled"; void this.#stop(state) }
      signal.addEventListener("abort", abort, { once: true })
      state.removeAbortListener = () => signal.removeEventListener("abort", abort)
      if (signal.aborted) abort()
    }
    try {
      const cwd = await this.#cwd(request.cwd ?? this.#options.homeDirectory, checkedScope)
      const afterCwd = this.#authority(checked, checkedScope)
      if (afterCwd || state.stopping) return this.#abortPreflight(state, afterCwd ?? RejectionCode.GRANT_REVOKED)
      if (!cwd) return this.#abortPreflight(state, RejectionCode.PATH_OUTSIDE_ROOTS)
      const program = await this.#executable(argv[0], cwd)
      if (!program) return this.#abortPreflight(state, RejectionCode.SCOPE_DENIED)
      if (basename(program) === "sudo") return this.#abortPreflight(state, RejectionCode.ADMIN_REQUIRED)
      if (fixed && !FIXED_INSTALL_PROGRAMS.has(basename(program))) return this.#abortPreflight(state, RejectionCode.SCOPE_DENIED)
      const late = inspectPersistenceArgv([program, ...argv.slice(1)])
      if (!late.allowed) {
        this.#policy(checked, late.rule)
        return this.#abortPreflight(state, RejectionCode.PERSISTENCE_REJECTED, false, late.rule)
      }
      // Re-resolve immediately before spawn, including effective-root checks.
      const finalCwd = await this.#cwd(request.cwd ?? this.#options.homeDirectory, checkedScope)
      const finalAuthority = this.#authority(checked, checkedScope)
      if (finalAuthority || state.stopping) return this.#abortPreflight(state, finalAuthority ?? RejectionCode.GRANT_REVOKED)
      if (!finalCwd || finalCwd !== cwd) return this.#abortPreflight(state, RejectionCode.PATH_OUTSIDE_ROOTS)
      state.program = basename(program)
      const child = (this.#options.spawn ?? ((file, args, options) => spawnChild(file, args, options)))(program, argv.slice(1), {
        detached: true, shell: false, stdio: ["pipe", "pipe", "pipe"], cwd: finalCwd,
        env: { HOME: this.#options.homeDirectory, PATH: this.#path, LANG: "C", LC_ALL: "C",
          SUDO_ASKPASS: "/usr/bin/false", SSH_ASKPASS: "/usr/bin/false", GIT_TERMINAL_PROMPT: "0", ...(fixed?.env ?? {}) },
      })
      state.child = child
      if (Number.isSafeInteger(child.pid) && child.pid! > 1 && child.pid !== process.pid) {
        state.pgid = child.pid
        state.observed.set(child.pid!, state.program)
      }
      // Always install error handlers, including ENOENT children with no pid.
      child.on("error", error => { this.#error(error); state.failed = true; void this.#stop(state) })
      for (const stream of [child.stdin, child.stdout, child.stderr]) {
        stream.on("error", error => { this.#error(error); state.failed = true; void this.#stop(state) })
      }
      child.stdout.on("data", data => this.#output(state, "stdout", data))
      child.stderr.on("data", data => this.#output(state, "stderr", data))
      child.on("exit", (code, signal) => {
        state.parentExited = true; state.exitCode = code; state.signal = signal
        void this.#watch(state)
      })
      child.on("close", (code, signal) => {
        state.parentExited = true; state.stdioClosed = true; state.exitCode = code; state.signal = signal
        void this.#watch(state)
      })
      if (fixed) child.stdin.end()
      state.markReady()
      if (!state.pgid) { state.failed = true; await this.#stop(state); return this.#reject(checked, RejectionCode.SCOPE_DENIED) }
      const afterSpawn = this.#authority(checked, checkedScope)
      if (afterSpawn || state.stopping) { await this.#stop(state); return this.#reject(checked, afterSpawn ?? RejectionCode.GRANT_REVOKED) }
      this.#schedule(state)
      if (managed) { managed.pid = child.pid; managed.state = "running"; this.#ledger("add", state) }
      else {
        state.limitTimer = setTimeout(() => { state.limitTimer = undefined; if (state.done || state.stopping) return; state.stopReason = "time-limit"; void this.#stop(state) }, state.limitMs)
        state.limitTimer.unref?.()
      }
      return { ok: true, commandId: checked.commandId, pid: child.pid, pgid: state.pgid, completion: state.completion }
    } catch (error) {
      this.#error(error)
      state.failed = true
      state.markReady()
      await this.#stop(state)
      return this.#reject(checked, this.#authority(checked, checkedScope) ?? RejectionCode.SCOPE_DENIED)
    } finally { state.markReady() }
  }

  // ---- Managed services -------------------------------------------------------------------------------------------
  // A service is a process group started like terminal.spawn (same argv rules, same persistence policy, same group
  // cleanup) that is NOT tied to the agent's run and has no time limit. It is owned work of the grant that started it:
  // when that grant ends the service stops, except that standing access carries it through a reconnect, Mac sleep and
  // the daily renewal. The owner's Stop, switching access off and quitting Gora stop every service. Nothing is restarted
  // later and nothing is written to LaunchAgents.
  readonly #services = new Map<string, ManagedService>()
  #now(): number { return this.#options.now?.() ?? Date.now() }

  /** Running and recently ended services, newest first. With `caller`, only the services that caller's chat started. */
  listServices(caller?: ServiceCaller): ManagedServiceView[] {
    this.#pruneServices()
    return [...this.#services.values()].filter(service => service.state !== "failed" && (!caller || this.#mayUse(service, caller))).sort((a, b) => b.startedAt - a.startedAt).map(viewOf)
  }
  /** A service belongs to the chat (in the same profile and owner) whose grant started it; a later run of that chat may manage it. */
  #callerOf(command: CommandEnvelope): ServiceCaller | undefined {
    const grant = this.#options.grantStore.peek(command.grantId)?.grant
    return grant ? { chatId: grant.chatId, profileId: grant.profileId, ownerId: grant.ownerId } : undefined
  }
  #mayUse(service: ManagedService, caller: ServiceCaller): boolean { return service.chatId === caller.chatId && service.profileId === caller.profileId && service.ownerId === caller.ownerId }
  /** Services that still run on the Mac (this launch's, and an earlier launch's leftovers) that `caller` cannot list, read or stop. */
  #hiddenFrom(caller: ServiceCaller | undefined): number {
    const all = [...this.#services.values()].filter(service => this.#owned(service))
    const mine = caller ? all.filter(service => this.#mayUse(service, caller)).length : 0
    return all.length - mine + (this.#options.ledger?.leftovers?.().length ?? 0)
  }
  hasRunningServices(): boolean { return [...this.#services.values()].some(service => this.#owned(service)) }
  #active(service: ManagedService): boolean { return service.state === "starting" || service.state === "running" }
  /** Still ours to stop: running, or stopped with processes left behind (those stay listed until they are gone). */
  #owned(service: ManagedService): boolean { return this.#active(service) || !!service.survivors?.length }
  readonly #leftovers = new Map<string, RunningCommand>()
  #ledger(action: "add" | "remove", state: RunningCommand): void {
    const ledger = this.#options.ledger
    if (!ledger || !state.pgid) return
    try {
      const done = action === "add" ? ledger.add({ pid: state.pgid, program: state.program, name: state.managed?.name ?? state.program, command: state.managed?.command ?? "", cwd: state.managed?.cwd ?? "" }) : ledger.remove(state.pgid)
      void done.catch(error => this.#error(error))
    } catch (error) { this.#error(error) }
  }

  /** The owner's «Стоп» on one row. */
  async stopService(serviceId: string, reason: ServiceStopReason = "owner-stop"): Promise<{ ok: boolean; survivors?: readonly { pid: number; name: string }[] }> {
    const service = this.#services.get(serviceId)
    if (!service) return { ok: false }
    const survivors = await this.#stopManaged(service, reason)
    return survivors.length ? { ok: false, survivors } : { ok: true }
  }
  /** Stops every running service, or those matching `filter`. Resolves with whatever could not be killed. */
  async stopServices(reason: ServiceStopReason, filter: (service: ManagedService) => boolean = () => true): Promise<readonly { pid: number; name: string }[]> {
    const stopping = [...this.#services.values()].filter(service => this.#owned(service) && filter(service))
    const results = await Promise.all(stopping.map(service => this.#stopManaged(service, reason)))
    return results.flat()
  }
  /** The service started under this grant (standing ones are matched by `grantId` too). */
  stopServicesOfGrant(grantId: string, reason: ServiceStopReason): Promise<readonly { pid: number; name: string }[]> { return this.stopServices(reason, service => service.grantId === grantId) }
  stopStandingServices(reason: ServiceStopReason): Promise<readonly { pid: number; name: string }[]> { return this.stopServices(reason, service => service.standing) }

  async #stopManaged(service: ManagedService, reason: ServiceStopReason): Promise<readonly { pid: number; name: string }[]> {
    const state = this.#running.get(service.commandId)
    if (!state) return service.survivors?.length ? this.#retryLeftovers(service) : service.survivors ?? []
    service.stopReason ??= reason
    await this.#stop(state)
    return service.survivors ?? []
  }

  /**
   * A second «Стоп» on a service whose first stop left processes behind: NO signal. It only looks at the process list again.
   * Processes gone: the row clears. Still alive: the row stays (and may now be dismissed). An unreadable list changes nothing.
   */
  async #retryLeftovers(service: ManagedService): Promise<readonly { pid: number; name: string }[]> {
    const state = this.#leftovers.get(service.id)
    if (!state?.pgid) return service.survivors ?? []
    let current: readonly TerminalProcessInfo[] | undefined
    try { current = await this.#observeBounded(state, WATCH_OBSERVE_MS) } catch (error) { this.#error(error) }
    if (!current) return service.survivors ?? []
    const survivors = current.map(row => ({ pid: row.pid, name: state.observed.get(row.pid) ?? state.program }))
    if (survivors.length) { service.survivors = survivors; service.rechecked = true; this.#changedSafe(); return survivors }
    service.survivors = undefined
    service.rechecked = false
    this.#leftovers.delete(service.id)
    service.endedAt = this.#now()
    this.#ledger("remove", state)
    await this.#audit(state.command, "service.stopped", { outcome: "success", pathSummary: state.program })
    this.#changedSafe()
    return []
  }
  /** «Убрать из списка» on a stopped service whose processes the last look still found alive. Sends no signal. */
  async dismissService(serviceId: string): Promise<boolean> {
    const service = this.#services.get(serviceId)
    if (!service || !service.survivors?.length || !service.rechecked || this.#running.has(service.commandId)) return false
    const state = this.#leftovers.get(service.id)
    service.survivors = undefined
    service.rechecked = false
    this.#leftovers.delete(service.id)
    service.endedAt ??= this.#now()
    if (state) {
      this.#ledger("remove", state)
      await this.#audit(state.command, "service.leftover.dismissed", { outcome: "success", pathSummary: state.program })
    }
    this.#changedSafe()
    return true
  }
  #changedSafe(): void { try { this.#options.onServicesChanged?.() } catch (error) { this.#error(error) } }

  #pruneServices(): void {
    const now = this.#now()
    const ended = [...this.#services.values()].filter(service => !this.#owned(service)).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
    ended.forEach((service, index) => { if (index >= SERVICE_EXITED_KEEP || now - (service.endedAt ?? now) > SERVICE_EXITED_KEEP_MS) this.#services.delete(service.id); this.#leftovers.delete(service.id) })
  }

  #serviceRefusal(command: CommandEnvelope, code: RejectionCode, message: string, extra: Record<string, unknown> = {}): TerminalRejection {
    void this.#audit(command, "cmd.rejected", { decision: "rejected", reasonCode: code })
    return { ok: false, code, details: { message, ...extra } }
  }

  async #serviceOperation(command: CommandEnvelope, scope: EffectiveScope, context?: TerminalExecutionContext): Promise<TerminalResult> {
    if (command.op === "service.start") {
      const parsed = operationArgsSchemas["service.start"].safeParse(command.args)
      if (!parsed.success) return this.#reject(command, RejectionCode.SCOPE_DENIED)
      return this.#startService(command, scope, parsed.data, context)
    }
    this.#pruneServices()
    if (command.op === "service.list") {
      if (!operationArgsSchemas["service.list"].safeParse(command.args).success) return this.#reject(command, RejectionCode.SCOPE_DENIED)
      return { ok: true, commandId: command.commandId, data: (() => {
        const caller = this.#callerOf(command), hidden = this.#hiddenFrom(caller)
        return { services: this.listServices(caller ?? { chatId: "", profileId: "", ownerId: "" }), limit: MAX_MANAGED_SERVICES, ...(hidden ? { otherServices: hidden, note: `${hidden} more service${hidden === 1 ? "" : "s"} run on the Mac that you cannot manage from this chat (started in another chat or left from an earlier launch). If the owner wants one stopped, ask them to press Stop in the Mac panel.` } : {}) }
      })() }
    }
    if (command.op === "service.logs" || command.op === "service.stop") {
      const parsed = command.op === "service.logs" ? operationArgsSchemas["service.logs"].safeParse(command.args) : operationArgsSchemas["service.stop"].safeParse(command.args)
      if (!parsed.success) return this.#reject(command, RejectionCode.SCOPE_DENIED)
      const service = this.#services.get(parsed.data.serviceId)
      const caller = this.#callerOf(command)
      // Another chat's service is answered exactly like a service that does not exist.
      if (!service || service.state === "failed" || !caller || !this.#mayUse(service, caller)) return this.#serviceRefusal(command, RejectionCode.SERVICE_NOT_FOUND, "No such service in this chat. Call service.list to see the ids; an exited service is forgotten after 30 minutes. Services started in another chat or left from an earlier launch cannot be managed from here: if the owner wants one stopped, ask them to press Stop in the Mac panel.")
      if (command.op === "service.logs") {
        const tailBytes = (parsed.data as { tailBytes?: number }).tailBytes ?? SERVICE_LOG_DEFAULT_BYTES
        return { ok: true, commandId: command.commandId, data: { serviceId: service.id, name: service.name, state: viewOf(service).state, output: service.ring.tail(tailBytes), truncated: service.ring.totalBytes > Math.min(tailBytes, service.ring.size) } }
      }
      const wasActive = this.#active(service)
      const survivors = await this.#stopManaged(service, "agent-stop")
      if (survivors.length) return this.#serviceRefusal(command, RejectionCode.UNCANCELLABLE, "The service could not be fully stopped; some processes are still running (see survivors). The owner can see them in the Mac panel.", { serviceId: service.id, survivors })
      const view = viewOf(service)
      return { ok: true, commandId: command.commandId, data: { serviceId: service.id, name: service.name, state: view.state, ...(view.exitCode !== undefined ? { exitCode: view.exitCode } : {}), ...(view.stopReason ? { stopReason: view.stopReason } : {}), ...(wasActive ? {} : { note: "It had already ended." }) } }
    }
    return this.#reject(command, RejectionCode.SCOPE_DENIED)
  }

  async #startService(command: CommandEnvelope, scope: EffectiveScope, args: { name: string; argv: string[]; cwd?: string; port?: number }, context?: TerminalExecutionContext): Promise<TerminalResult> {
    this.#pruneServices()
    // Leftovers of an earlier launch still run on the Mac: they count to the cap until the owner has stopped or dismissed them.
    const active = [...this.#services.values()].filter(service => this.#owned(service)).length + (this.#options.ledger?.leftovers?.().length ?? 0)
    if (active >= MAX_MANAGED_SERVICES) {
      const hidden = this.#hiddenFrom(this.#callerOf(command))
      const text = hidden
        ? `At most ${MAX_MANAGED_SERVICES} services can run at once and ${active} already do; ${hidden} of them were started in other chats or left from an earlier launch and cannot be managed from this chat. Ask the owner to stop some with Stop in the Mac panel${active - hidden ? ", or stop your own with service.stop (see service.list)" : ""}, then start this one again.`
        : `At most ${MAX_MANAGED_SERVICES} services can run at once and ${active} already do. Stop one with service.stop (see service.list) and start this one again.`
      return this.#serviceRefusal(command, RejectionCode.SERVICE_LIMIT, text, { limit: MAX_MANAGED_SERVICES, ...(hidden ? { otherServices: hidden } : {}) })
    }
    const grant = this.#options.grantStore.peek(command.grantId)?.grant
    if (!grant) return this.#reject(command, RejectionCode.NO_GRANT)
    const id = `svc-${randomBytes(9).toString("base64url")}`
    const described = describeCommand(args.argv)
    const service: ManagedService = {
      id, name: args.name.trim(), summary: summarizeArgv(args.argv), command: described.command, commandTruncated: described.truncated, chatId: grant.chatId, profileId: grant.profileId, ownerId: grant.ownerId, cwd: args.cwd ?? this.#options.homeDirectory, ...(args.port ? { port: args.port } : {}),
      commandId: command.commandId, grantId: command.grantId, standing: isStandingGrant(grant), ring: new ServiceRing(), state: "starting", startedAt: this.#now(), carried: false,
    }
    // Reserved before the first await, so two quick starts cannot both pass the cap.
    this.#services.set(id, service)
    const started = await this.#spawnCommand(command, scope, { argv: args.argv, ...(args.cwd ? { cwd: args.cwd } : {}) }, undefined, context, service)
    if (!started.ok || !started.completion) { this.#services.delete(id); return started.ok ? this.#reject(command, RejectionCode.SCOPE_DENIED) : started }
    service.startedAt = this.#now()
    // Watch it for a moment: a server that dies at once is a failure to report, not a service to list.
    const outcome = await new Promise<"exited" | "up" | "aborted">(resolve => {
      const timer = setTimeout(() => resolve("up"), this.#options.serviceSettleMs ?? SERVICE_SETTLE_MS)
      timer.unref?.()
      const done = (value: "exited" | "aborted") => { clearTimeout(timer); resolve(value) }
      void started.completion!.then(() => done("exited"), () => done("exited"))
      const signal = context?.signal
      if (signal?.aborted) done("aborted"); else signal?.addEventListener("abort", () => done("aborted"), { once: true })
    })
    if (outcome === "aborted") {
      // The call itself was cancelled before it answered: nothing was promised to the agent, so nothing is left running.
      service.stopReason ??= "run-cancelled"
      const state = this.#running.get(command.commandId)
      if (state) await this.#stop(state)
      this.#services.delete(id)
      return this.#reject(command, RejectionCode.GRANT_REVOKED)
    }
    if (outcome === "exited") {
      this.#services.delete(id)
      const failure = this.#serviceRefusal(command, RejectionCode.SERVICE_FAILED, "The process ended right after it started, so nothing is running. Read the output, fix the cause (busy port, missing dependency, bad command) and start it again.", {
        exitCode: service.exitCode ?? null, ...(service.signal ? { signal: service.signal } : {}), output: lastLines(service.ring.tail(4096), 40, 3000),
        ...(service.stopReason ? { stopReason: service.stopReason } : {}),
      })
      return failure
    }
    // A grant that ended while the call settled (the task completed, access was revoked) never leaves a service behind:
    // only a service that was already running and listed when its task ended is carried on.
    const lateAuthority = service.carried ? RejectionCode.GRANT_REVOKED : this.#authority(command, scope)
    if (lateAuthority) {
      service.stopReason ??= "access-ended"
      const state = this.#running.get(command.commandId)
      if (state) await this.#stop(state)
      this.#services.delete(id)
      return this.#reject(command, lateAuthority)
    }
    await this.#audit(command, "service.started", { outcome: "success", pathSummary: service.summary.split(/\s+/)[0] ?? "service" })
    this.#options.onServicesChanged?.()
    return { ok: true, commandId: command.commandId, pid: started.pid, pgid: started.pgid, data: {
      serviceId: id, pid: started.pid, startedAt: service.startedAt, name: service.name, ...(service.port ? { port: service.port } : {}), cwd: service.cwd,
      note: "Running. It stays up after your turn ends, until you stop it with service.stop (check it with service.list / service.logs), the owner presses Stop, Mac access is switched off or revoked, or Gora quits.",
    } }
  }

  /** The process of a managed service ended (on its own, or because we stopped it). */
  async #settleService(state: RunningCommand, result: TerminalCompletion): Promise<void> {
    const service = state.managed!
    const wasStarting = service.state === "starting"
    service.exitCode = result.exitCode
    service.signal = result.signal
    service.endedAt = this.#now()
    if (result.survivors?.length) { service.survivors = result.survivors; this.#leftovers.set(service.id, state) } else this.#ledger("remove", state)
    if (wasStarting) {
      // Preflight refused it or it never spawned: service.start answers with the refusal; nothing was ever listed.
      service.state = "failed"
      return
    }
    // A service stops on request or ends by itself (a crash, or a clean exit); it is never retried.
    service.state = service.stopReason ? "stopped" : "exited"
    const event = service.stopReason ? "service.stopped" : "service.exited"
    await this.#audit(state.command, event, {
      outcome: result.outcome === "uncancellable" ? "unknown" : service.stopReason ? "cancelled" : result.exitCode === 0 ? "success" : "error",
      ...(result.code ? { reasonCode: result.code } : {}), ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
      pathSummary: state.program, durationMs: Math.max(0, service.endedAt - service.startedAt), bytesOut: service.ring.totalBytes,
    })
    try { this.#options.onServicesChanged?.() } catch (error) { this.#error(error) }
  }

  #authority(command: CommandEnvelope, effective: EffectiveScope): RejectionCode | undefined {
    const status = this.#options.grantStore.getStatus(command.grantId)
    if (!status.ok) return status.code
    const { grant, sessionId } = status.grant
    if (command.sessionId !== sessionId) return RejectionCode.STALE_SESSION
    const binding = runBindingRejection(grant, command)
    if (binding) return binding
    if (!grant.scopes.includes(command.scope) || !effective.scopes.includes(command.scope)) return RejectionCode.SCOPE_DENIED
    if (command.scope === "install.typed" && !sameInstall(grant.install, effective.install)) return RejectionCode.INSTALL_IDENTITY_MISMATCH
    if (command.delegationId) {
      const delegated = this.#options.delegations?.get(status.grant, command.delegationId)
      if (!delegated?.ok) return RejectionCode.DELEGATION_INVALID
      if (!samePath(command.agentPath, delegated.delegation.delegation.agentPath)) return RejectionCode.LINEAGE_DENIED
      if (!delegated.delegation.effectiveScope.scopes.includes(command.scope)) return RejectionCode.SCOPE_DENIED
      if (command.scope === "install.typed" && !sameInstall(grant.install, delegated.delegation.effectiveScope.install)) return RejectionCode.INSTALL_IDENTITY_MISMATCH
    }
    return undefined
  }

  async #cwd(requested: string, scope: EffectiveScope): Promise<string | undefined> {
    try {
      const roots = await this.#roots
      const path = await this.#realpath(requested)
      if (!isAbsolute(path) || !roots?.some(root => inside(path, root))) return undefined
      if (scope.fileRoots) {
        const effective = await Promise.all(scope.fileRoots.map(root => this.#realpath(root.path)))
        if (!effective.some(root => inside(path, root))) return undefined
      }
      return path
    } catch { return undefined }
  }

  async #executable(program: string, cwd: string): Promise<string | undefined> {
    const candidates = program.includes("/") ? [resolve(cwd, program)] : this.#path.split(":").map(path => resolve(path, program))
    for (const candidate of candidates) {
      try { await (this.#options.access ?? access)(candidate, constants.X_OK); return await this.#realpath(candidate) } catch { /* Try next trusted PATH entry. */ }
    }
    return undefined
  }

  #abortPreflight(state: RunningCommand, code: RejectionCode, audit = true, rule?: PersistenceRule): TerminalRejection {
    state.markReady()
    void this.#finish(state, { outcome: "error", exitCode: null, signal: null, code }, false)
    return audit ? this.#reject(state.command, code) : { ok: false, code, ...(rule ? { rule } : {}) }
  }

  async #stdin(command: Extract<CommandEnvelope, { op: "terminal.stdin" }>, scope: EffectiveScope, signal?: AbortSignal): Promise<TerminalResult> {
    const parsed = operationArgsSchemas["terminal.stdin"].safeParse(command.args)
    if (!parsed.success) return this.#reject(command, RejectionCode.SCOPE_DENIED)
    const state = this.#running.get(parsed.data.commandId)
    if (!state || state.done || state.stopping || state.parentExited || !state.child) return this.#reject(command, RejectionCode.NO_GRANT)
    const owner = state.command
    if (owner.grantId !== command.grantId || owner.taskId !== command.taskId || owner.runId !== command.runId ||
      owner.delegationId !== command.delegationId || !samePath(owner.agentPath, command.agentPath) || owner.scope !== command.scope) {
      return this.#reject(command, RejectionCode.LINEAGE_DENIED)
    }
    const operation = state.inputQueue.then(async (): Promise<TerminalResult> => {
      // A cancelled input operation does not cancel the referenced spawn.
      if (signal?.aborted) return this.#reject(command, RejectionCode.GRANT_REVOKED)
      const authority = this.#authority(command, scope) ?? this.#authority(owner, state.scope)
      if (authority || state.stopping || state.done) return this.#reject(command, authority ?? RejectionCode.GRANT_REVOKED)
      const input = state.pendingInput + parsed.data.data
      // Unsupported terminal controls and shell line continuations fail closed.
      // A shell receives no fragment until the whole logical line was checked.
      const inspected = Buffer.byteLength(input) > INPUT_BYTES || /[\x00-\x09\x0b-\x1f\x7f]|\\\n/.test(input) ? undefined : inspectPersistenceInput(input)
      if (!inspected || !inspected.allowed) {
        state.pendingInput = ""
        return this.#policy(command, inspected && !inspected.allowed ? inspected.rule : undefined)
      }
      // All v1 stdin is line-oriented text, including env/interpreter wrappers.
      // Raw terminal input needs a separately implemented PTY capability.
      const end = input.lastIndexOf("\n") + 1
      const writable = input.slice(0, end)
      state.pendingInput = input.slice(end)
      if (writable) {
        try { await new Promise<void>((done, fail) => { state.child!.stdin.write(writable, error => error ? fail(error) : done()) }) }
        catch (error) { this.#error(error); state.failed = true; void this.#stop(state); return this.#reject(command, RejectionCode.SCOPE_DENIED) }
        state.bytesIn += Buffer.byteLength(writable)
      }
      return { ok: true, commandId: command.commandId, bytesIn: Buffer.byteLength(writable) }
    })
    state.inputQueue = operation.then(() => undefined, () => undefined)
    return operation
  }

  #output(state: RunningCommand, stream: "stdout" | "stderr", value: Buffer | string): void {
    if (state.done || state.stopping) return
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value)
    if (state.managed) { state.managed.ring.append(bytes); return }
    const length = Math.min(bytes.byteLength, OUTPUT_BYTES - state.bytesOut)
    for (let offset = 0; offset < length; offset += CHUNK_BYTES) {
      if (state.done || state.stopping) return
      const data = Buffer.from(bytes.subarray(offset, Math.min(offset + CHUNK_BYTES, length)))
      state.bytesOut += data.byteLength
      if (state.fixedInstall) {
        try { state.fixedInstall.onOutput?.(stream, data) } catch (error) { this.#error(error); state.failed = true; void this.#stop(state) }
      } else this.#event(state, { type: "output", stream, data })
    }
    if (length < bytes.byteLength && !state.truncated) {
      state.truncated = true
      this.#event(state, { type: "truncated", notice: "Output truncated after 32 MiB." })
    }
  }

  async #observe(state: RunningCommand): Promise<readonly TerminalProcessInfo[]> {
    let rows: readonly TerminalProcessInfo[]
    if (this.#options.listProcesses) rows = await this.#options.listProcesses()
    else {
      try {
        if (this.#processListingUnavailable) return this.#probeOwned(state)
        rows = await listLocalProcesses()
      } catch (error) {
        // Restricted hosts can deny ps. Group/known-PID probes still retain and
        // kill owned work, but cannot discover previously unobserved escapes.
        this.#error(error)
        this.#processListingUnavailable = true
        return this.#probeOwned(state)
      }
    }
    const safeRows = rows.filter(row => Number.isSafeInteger(row.pid) && row.pid > 1 && Number.isSafeInteger(row.ppid) && Number.isSafeInteger(row.pgid) && typeof row.name === "string")
    // Include the entire group, even after the original group leader exits, and
    // recursively record observed children that have already changed groups.
    // A pid whose start time is not the one recorded belongs to another process now (pids are reused): forget it, and if it is
    // the group leader the group number is no longer ours. Nothing is ever matched by pid number alone.
    for (const row of safeRows) {
      const known = state.identities.get(row.pid)
      if (known && row.started && known.started !== row.started) {
        state.identities.delete(row.pid); state.observed.delete(row.pid)
        if (row.pid === state.pgid) state.groupForeign = true
      }
    }
    const inGroup = (row: TerminalProcessInfo) => !state.groupForeign && row.pgid === state.pgid
    let changed = true
    while (changed) {
      changed = false
      for (const row of safeRows) {
        if (inGroup(row) || state.observed.has(row.ppid) || state.observed.has(row.pid)) {
          if (!state.observed.has(row.pid)) changed = true
          state.observed.set(row.pid, basename(row.name).replace(/[\x00-\x1f\x7f]/g, "").slice(0, 200) || "process")
          if (row.started) {
            const known = state.identities.get(row.pid)
            // The executable may change at exec (npm to node); the start time never does.
            if (!known || known.started === row.started) state.identities.set(row.pid, { started: row.started })
          }
        }
      }
    }
    return safeRows.filter(row => inGroup(row) || state.observed.has(row.pid))
  }

  #probeOwned(state: RunningCommand): TerminalProcessInfo[] {
    state.observationLimited = true
    const alive = (pid: number): boolean => {
      try { (this.#options.kill ?? process.kill)(pid, 0); return true }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return false; throw error }
    }
    const current: TerminalProcessInfo[] = []
    if (state.pgid && alive(-state.pgid)) current.push({ pid: state.pgid, ppid: 0, pgid: state.pgid, name: state.program })
    for (const [pid, name] of state.observed) {
      if (!current.some(row => row.pid === pid) && alive(pid)) current.push({ pid, ppid: 0, pgid: -1, name })
    }
    return current
  }

  async #observeBounded(state: RunningCommand, boundMs = 250): Promise<readonly TerminalProcessInfo[]> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        this.#observe(state),
        new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("Process observation timed out")), boundMs) }),
      ])
    } finally { if (timer) clearTimeout(timer) }
  }

  #schedule(state: RunningCommand): void {
    if (state.timer || state.done || state.stopping) return
    state.timer = setTimeout(() => { state.timer = undefined; void this.#watch(state) }, state.managed ? SERVICE_WATCH_MS : 100)
    state.timer.unref?.()
  }

  async #watch(state: RunningCommand): Promise<void> {
    if (state.done || state.stopping) return
    try {
      // A managed service is held by its grant through the stop callback (and carried by standing access), not by this poll.
      const authority = state.managed ? undefined : this.#authority(state.command, state.scope)
      if (authority || state.stopping) { if (authority) state.stopReason ??= "access-ended"; await this.#stop(state); return }
      // A slow process listing is not a reason to stop the command. On a busy Mac (a build using every core) `ps` can take
      // longer than any short bound; this used to end the command with SIGTERM (outcome «error», no signal of ours in the
      // audit). The group and known-PID probes answer instead, and the next tick looks again.
      let current: readonly TerminalProcessInfo[]
      try { current = await this.#observeBounded(state, WATCH_OBSERVE_MS) }
      catch (error) { this.#error(error); current = this.#probeOwned(state) }
      if (state.done || state.stopping) return
      if (state.parentExited && state.stdioClosed && !current.some(row => row.pgid === state.pgid)) {
        if (current.length) {
          const survivors = current.map(row => ({ pid: row.pid, name: state.observed.get(row.pid)! }))
          await this.#finish(state, { outcome: "uncancellable", code: RejectionCode.UNCANCELLABLE, exitCode: state.exitCode, signal: state.signal, survivors })
        } else await this.#finish(state, { outcome: state.failed || state.exitCode !== 0 ? "error" : "success", exitCode: state.exitCode, signal: state.signal })
      } else this.#schedule(state)
    } catch (error) { this.#error(error); state.failed = true; await this.#stop(state) }
  }

  #stop(state: RunningCommand): Promise<OwnedWorkStopResult> {
    if (state.stopPromise) return state.stopPromise
    state.stopping = true
    if (state.timer) clearTimeout(state.timer)
    state.timer = undefined
    state.pendingInput = ""
    state.stopPromise = (async (): Promise<OwnedWorkStopResult> => {
      await state.ready
      if (!state.pgid || state.done) {
        await this.#finish(state, { outcome: state.failed ? "error" : "cancelled", exitCode: state.exitCode, signal: state.signal })
        return { outcome: "ABORTED" }
      }
      let uncertain = false
      // Observation must never delay TERM or escalation. Capture descendants
      // concurrently during the grace period; all observations have a bound.
      void this.#observeBounded(state).catch(error => { this.#error(error) })
      const signal = (value: NodeJS.Signals) => {
        try { (this.#options.kill ?? process.kill)(-state.pgid!, value) }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") { this.#error(error); uncertain = true } }
      }
      const sleep = this.#options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)))
      signal("SIGTERM")
      try { await sleep(2_000) } catch (error) { this.#error(error); uncertain = true }
      signal("SIGKILL")
      try { await sleep(500) } catch (error) { this.#error(error); uncertain = true }
      let current: readonly TerminalProcessInfo[] = []
      try { current = await this.#observeBounded(state); uncertain = false } catch (error) { this.#error(error); uncertain = true }
      const survivors: TerminalSurvivor[] = current.map(row => ({ pid: row.pid, name: state.observed.get(row.pid)! }))
      if (uncertain && !survivors.length) survivors.push({ pid: state.pgid, name: state.program })
      state.child?.stdin.destroy()
      state.child?.stdout.destroy()
      state.child?.stderr.destroy()
      if (survivors.length) {
        await this.#finish(state, { outcome: "uncancellable", exitCode: state.exitCode, signal: state.signal, code: RejectionCode.UNCANCELLABLE, survivors })
        return { outcome: "UNCANCELLABLE", identity: survivors.map(row => `${row.pid}:${row.name}`).join(", ") }
      }
      await this.#finish(state, { outcome: state.failed ? "error" : "cancelled", exitCode: state.exitCode, signal: state.signal })
      return { outcome: "ABORTED" }
    })().catch(async error => {
      this.#error(error)
      const survivors = state.pgid ? [{ pid: state.pgid, name: state.program }] : []
      await this.#finish(state, { outcome: "uncancellable", exitCode: state.exitCode, signal: state.signal, code: RejectionCode.UNCANCELLABLE, survivors })
      return { outcome: "UNCANCELLABLE", identity: survivors.map(row => `${row.pid}:${row.name}`).join(", ") || "terminal" }
    })
    return state.stopPromise
  }

  async #finish(state: RunningCommand, result: TerminalCompletion, audit = true): Promise<void> {
    if (state.done) return
    state.done = true
    if (state.observationLimited) result = { ...result, observationLimited: true }
    if (state.timer) clearTimeout(state.timer)
    state.timer = undefined
    if (state.limitTimer) clearTimeout(state.limitTimer)
    state.limitTimer = undefined
    // Gora's own reason for stopping the command reaches the agent, so a stop is never an unexplained exit code.
    if (state.stopReason && !result.stopReason) {
      result = { ...result, stopReason: state.stopReason, ...(state.stopReason === "time-limit" ? { limitMs: state.limitMs } : {}) }
      if (state.stopReason === "time-limit" && result.outcome === "cancelled") result = { ...result, outcome: "error" }
    }
    state.removeAbortListener()
    state.unregister()
    if (this.#running.get(state.command.commandId) === state) this.#running.delete(state.command.commandId)
    if (result.survivors?.length) this.#event(state, { type: "uncancellable", survivors: result.survivors })
    const event = result.outcome === "success" ? "cmd.completed" : result.outcome === "cancelled" ? "cmd.cancelled" : result.outcome === "uncancellable" ? "cmd.uncancellable" : "cmd.failed"
    // Successful verification/install subprocesses are internal steps of the
    // one install.run envelope. Only InstallCapability may audit that command
    // as completed; failures and cleanup uncertainty remain useful evidence.
    if (state.managed) await this.#settleService(state, result)
    else if (audit && (!state.fixedInstall || result.outcome !== "success")) await this.#audit(state.command, event, {
      outcome: result.outcome === "uncancellable" ? "unknown" : result.outcome,
      ...(result.code ? { reasonCode: result.code } : {}),
      ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
      pathSummary: state.program, durationMs: Math.max(0, performance.now() - state.startedAt), bytesIn: state.bytesIn, bytesOut: state.bytesOut,
    })
    this.#event(state, { type: "exit", result })
    state.emit = undefined
    state.complete(result)
  }

  #event(state: RunningCommand, event: TerminalEventPayload): void {
    // Install preflight runs share one wire command id. Only InstallCapability
    // may report that command's lifecycle; an intermediate codesign exit must
    // never be forwarded as the installation's completion.
    if (state.fixedInstall || state.managed) return
    // Snapshot before calling either observer: raw local event listeners must
    // not be able to mutate the bytes or metadata forwarded to the channel.
    const identity = { commandId: state.command.commandId, grantId: state.command.grantId }
    const wireEvent = event.type === "output"
      ? { ...identity, type: event.type, stream: event.stream, data: Buffer.from(event.data).toString("base64url"), encoding: "base64url" }
      : structuredClone({ ...event, ...identity })
    try { this.#options.onEvent?.({ ...event, commandId: state.command.commandId, grantId: state.command.grantId } as TerminalEvent) } catch (error) { this.#error(error) }
    try { state.emit?.(wireEvent) } catch (error) { this.#error(error) }
  }

  #reject(command: CommandEnvelope, code: RejectionCode): TerminalRejection {
    void this.#audit(command, "cmd.rejected", { decision: "rejected", reasonCode: code })
    return { ok: false, code }
  }

  #policy(command: CommandEnvelope, rule?: PersistenceRule): TerminalRejection {
    void this.#audit(command, "policy.hit", { decision: "rejected", reasonCode: RejectionCode.PERSISTENCE_REJECTED })
    return { ...this.#reject(command, RejectionCode.PERSISTENCE_REJECTED), ...(rule ? { rule } : {}) }
  }

  async #audit(command: CommandEnvelope, event: ExecutorAuditInput["event"], details: Partial<ExecutorAuditInput>): Promise<void> {
    const grant = this.#options.grantStore.peek(command.grantId)?.grant
    const input: ExecutorAuditInput = {
      event, serverId: safeId(grant?.serverId) ? grant.serverId : "unknown", deviceId: safeId(grant?.deviceId) ? grant.deviceId : "unknown",
      profileId: safeId(grant?.profileId) ? grant.profileId : "unknown", ...details,
      scope: command.scope, commandClass: command.op,
    }
    for (const key of ["commandId", "grantId", "delegationId", "taskId", "runId"] as const) if (safeId(command[key])) input[key] = command[key]
    if (command.agentPath.every(safeId)) input.agentPath = [...command.agentPath]
    try { await this.#options.audit.record(input) } catch (error) { this.#error(error) }
  }

  #error(error: unknown): void { try { this.#options.onError?.(error) } catch { /* Observers cannot change cleanup or authority. */ } }
}
