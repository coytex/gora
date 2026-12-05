/** One ControlMaster lifecycle per server: start, up-detection, backoff reconnect, idle close (design §2.2). */
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process"
import { chmod, mkdir, rm, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import {
  SSH_UP_TIMEOUT_MS,
  SshBackoff,
  StderrTail,
  allocateLoopbackPort,
  classifySshStderr,
  describeSshFailure,
  pollUntilUp,
  terminateChild,
  type SpawnLike,
  type SshFailureReason,
} from "../ssh/supervisor"
import { runProcess } from "./exec"
import { writeKnownHostsFile } from "./known-hosts"
import {
  buildCheckArgs,
  buildForwardArgs,
  buildMasterArgs,
  controlPath,
  identityPath,
  sshEnv,
  type ViaHop,
} from "./ssh-args"
import type { ConnectionTarget, ServerStatus } from "./types"

export const SESSION_IDLE_MS = 10 * 60_000
const CHECK_INTERVAL_MS = 250

export type SessionFailureReason = SshFailureReason | "host-key-unpinned" | "timeout" | "unreachable"

export type SshSessionState =
  | { status: "stopped" }
  | { status: "idle" }
  | { status: "starting"; attempt: number }
  | { status: "up"; pid: number; since: number }
  | { status: "reconnecting"; attempt: number; delayMs: number; lastError: string | null }
  | { status: "failed"; reason: SessionFailureReason; message: string }

export class SshSessionError extends Error {
  constructor(readonly reason: SessionFailureReason | "stopped", readonly serverStatus: ServerStatus, message: string) {
    super(message)
    this.name = "SshSessionError"
  }
}

export function serverStatusFor(reason: SessionFailureReason | "stopped"): ServerStatus {
  switch (reason) {
    case "host-key-not-trusted": return "host-key-changed"
    case "host-key-unpinned": return "host-key-unpinned"
    case "auth-failed": return "auth-failed"
    case "identity-missing": return "secret-unavailable"
    default: return "unreachable"
  }
}

export function isRetryableReason(reason: SessionFailureReason | "stopped"): boolean {
  return reason === "timeout" || reason === "unreachable" || reason === "spawn-failed"
}

export function sessionStatusToServerStatus(state: SshSessionState): ServerStatus {
  switch (state.status) {
    case "up": return "reachable"
    case "failed": return serverStatusFor(state.reason)
    case "reconnecting": return "unreachable"
    default: return "unknown"
  }
}

export interface SshSessionOptions {
  target: ConnectionTarget
  dataDir: string
  /** Decrypted private key (vault); null = unavailable. Never logged. */
  readPrivateKey: (serverId: string) => Promise<string | null>
  /** Session of the jump host when `target.via` is set. */
  via?: SshSession
  home?: string
  spawn?: SpawnLike
  allocatePort?: () => Promise<number>
  probe?: (port: number) => Promise<boolean>
  now?: () => number
  initialBackoffMs?: number
  maxBackoffMs?: number
  upTimeoutMs?: number
  idleMs?: number
  checkIntervalMs?: number
  onStateChange?: (state: SshSessionState) => void
}

interface ForwardRecord {
  localPort: number
  remoteHost: string
  remotePort: number
}

export class SshSession {
  private state: SshSessionState = { status: "stopped" }
  private child: ChildProcess | null = null
  private generation = 0
  private starting: Promise<void> | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private cancelAttempt: (() => void) | null = null
  private active = 0
  private holds = 0
  private readonly backoff: SshBackoff
  private viaHeld = false
  private readonly forwards = new Map<number, ForwardRecord>()
  private readonly waiters: Array<{ resolve: () => void; reject: (e: Error) => void }> = []
  readonly ctlPath: string
  private readonly spawnImpl: SpawnLike
  private readonly now: () => number

  constructor(private readonly options: SshSessionOptions) {
    this.ctlPath = controlPath(options.dataDir, options.target.serverId)
    this.spawnImpl = options.spawn ?? nodeSpawn
    this.now = options.now ?? Date.now
    this.backoff = new SshBackoff({ initialMs: options.initialBackoffMs, maxMs: options.maxBackoffMs })
  }

  get target(): ConnectionTarget { return this.options.target }
  get spawnFn(): SpawnLike { return this.spawnImpl }
  get currentState(): SshSessionState { return this.state }
  get env(): NodeJS.ProcessEnv { return sshEnv(this.options.home) }
  private get demand(): boolean { return this.active > 0 || this.holds > 0 || this.forwards.size > 0 }

  private setState(state: SshSessionState): void {
    this.state = state
    try { this.options.onStateChange?.(state) } catch { /* listener bugs must not break the session */ }
  }

  /** Resolves once the master is up; starts it when needed. Rejects with SshSessionError. */
  ensureUp(): Promise<void> {
    if (this.state.status === "up" && this.child) return Promise.resolve()
    if (this.starting) return this.starting
    if (this.state.status === "reconnecting") {
      return new Promise<void>((resolve, reject) => this.waiters.push({ resolve, reject }))
    }
    const generation = ++this.generation
    const p = this.startFresh(generation).finally(() => {
      if (this.starting === p) this.starting = null
    })
    this.starting = p
    return p
  }

  /** Runs `fn` with the master up; counts as demand (blocks idle close, enables reconnect). */
  async use<T>(fn: () => Promise<T>): Promise<T> {
    this.clearIdle()
    this.active += 1
    try {
      await this.ensureUp()
      return await fn()
    } finally {
      this.active -= 1
      this.armIdle()
    }
  }

  hold(): void { this.holds += 1; this.clearIdle() }
  release(): void { this.holds = Math.max(0, this.holds - 1); this.armIdle() }

  private async startFresh(generation: number): Promise<void> {
    this.backoff.reset()
    if (this.options.via) {
      await this.options.via.ensureUp()
      this.options.via.hold()
      this.viaHeld = true
    }
    try {
      await this.launch(generation)
    } catch (error) {
      this.releaseVia()
      throw error
    }
  }

  private releaseVia(): void {
    if (this.viaHeld) {
      this.viaHeld = false
      this.options.via?.release()
    }
  }

  private fail(reason: SessionFailureReason, detail?: string): SshSessionError {
    const message = reason === "host-key-unpinned"
      ? "The server's host key is not pinned yet; confirm its fingerprint first"
      : reason === "timeout"
        ? "Timed out waiting for the SSH connection"
        : reason === "unreachable"
          ? `The server is unreachable${detail ? `: ${detail}` : ""}`
          : describeSshFailure(reason, detail)
    return new SshSessionError(reason, serverStatusFor(reason), message)
  }

  private viaHop(): ViaHop | null {
    const via = this.options.via
    if (!via) return null
    return { user: via.target.username, host: via.target.host, port: via.target.sshPort, ctlPath: via.ctlPath }
  }

  private endpoint() {
    const t = this.options.target
    return { user: t.username, host: t.host, port: t.sshPort }
  }

  private async cleanupIdentity(file: string): Promise<void> {
    await rm(file, { force: true }).catch(() => undefined)
  }

  private async launch(generation: number): Promise<void> {
    const t = this.options.target
    this.setState({ status: "starting", attempt: this.backoff.starting() })
    const stale = () => generation !== this.generation
    if (!t.hostKeys) {
      const err = this.fail("host-key-unpinned")
      this.setState({ status: "failed", reason: "host-key-unpinned", message: err.message })
      throw err
    }
    const keyFile = identityPath(this.options.dataDir, t.serverId)
    let privateKey: string | null
    try { privateKey = await this.options.readPrivateKey(t.serverId) } catch { privateKey = null }
    if (stale()) throw new SshSessionError("stopped", "unknown", "Session stopped")
    if (!privateKey) {
      const err = this.fail("identity-missing", "private key unavailable")
      this.setState({ status: "failed", reason: "identity-missing", message: err.message })
      throw err
    }
    let khFile: string
    try {
      await mkdir(dirname(keyFile), { recursive: true, mode: 0o700 })
      await mkdir(dirname(this.ctlPath), { recursive: true, mode: 0o700 })
      khFile = await writeKnownHostsFile(this.options.dataDir, t.serverId, t.hostKeys.split(/\r?\n/))
      await rm(this.ctlPath, { force: true })
      await writeFile(keyFile, privateKey, { mode: 0o600 })
      await chmod(keyFile, 0o600)
    } catch (error) {
      await this.cleanupIdentity(keyFile)
      const err = this.fail("spawn-failed", error instanceof Error ? error.message : String(error))
      this.setState({ status: "failed", reason: "spawn-failed", message: err.message })
      throw err
    }
    if (stale()) {
      await this.cleanupIdentity(keyFile)
      throw new SshSessionError("stopped", "unknown", "Session stopped")
    }

    const args = buildMasterArgs({ ...this.endpoint(), ctlPath: this.ctlPath, identityFile: keyFile, knownHostsFile: khFile, via: this.viaHop() })
    let child: ChildProcess
    try {
      child = this.spawnImpl("ssh", args, { stdio: ["ignore", "ignore", "pipe"], env: this.env, windowsHide: true })
    } catch (error) {
      await this.cleanupIdentity(keyFile)
      const err = this.fail("spawn-failed", error instanceof Error ? error.message : String(error))
      this.setState({ status: "failed", reason: "spawn-failed", message: err.message })
      throw err
    }
    this.child = child

    await new Promise<void>((resolve, reject) => {
      const stderr = new StderrTail()
      stderr.attach(child)
      let settled = false
      let poller: { cancel(): void } | null = null
      const settle = (fn: () => void) => {
        if (settled) return
        settled = true
        poller?.cancel()
        if (this.cancelAttempt === cancel) this.cancelAttempt = null
        // The identity file is gone before the caller observes up/failure.
        void this.cleanupIdentity(keyFile).then(fn)
      }
      const cancel = () => settle(() => reject(new SshSessionError("stopped", "unknown", "Session stopped")))
      this.cancelAttempt = cancel
      const failWith = (reason: SessionFailureReason, detail?: string) => {
        const err = this.fail(reason, detail)
        if (!stale()) this.setState({ status: "failed", reason, message: err.message })
        settle(() => reject(err))
      }
      child.once("error", (error: NodeJS.ErrnoException) => {
        if (this.child === child) this.child = null
        failWith(error.code === "ENOENT" ? "ssh-not-found" : "spawn-failed", error.message)
      })
      child.once("exit", () => {
        if (this.child === child) this.child = null
        if (!settled) {
          const reason = classifySshStderr(stderr.text) ?? "unreachable"
          failWith(reason, stderr.lastLine())
          return
        }
        this.onMasterExit(generation, stderr)
      })
      poller = pollUntilUp({
        probe: () => this.check(),
        intervalMs: this.options.checkIntervalMs ?? CHECK_INTERVAL_MS,
        firstDelayMs: 0,
        deadlineAt: this.now() + (this.options.upTimeoutMs ?? SSH_UP_TIMEOUT_MS),
        now: this.now,
        isLive: () => !settled && !stale(),
        onUp: () => {
          const upSince = this.now()
          this.backoff.up(upSince)
          this.setState({ status: "up", pid: child.pid ?? 0, since: upSince })
          settle(() => resolve())
        },
        onTimeout: () => {
          void terminateChild(child)
          failWith("timeout")
        },
      })
    })
    this.armIdle()
    await this.restoreForwards()
    for (const w of this.waiters.splice(0)) w.resolve()
  }

  /** `ssh -O check`: true when the master answers. */
  async check(): Promise<boolean> {
    const res = await runProcess("ssh", buildCheckArgs({ ...this.endpoint(), ctlPath: this.ctlPath }), {
      spawn: this.spawnImpl, env: this.env, timeoutMs: 5_000, maxOutputBytes: 4_096, now: this.now,
    })
    return res.exitCode === 0
  }

  private onMasterExit(generation: number, stderr: StderrTail): void {
    if (generation !== this.generation) return
    this.backoff.down(this.now())
    const reason = classifySshStderr(stderr.text)
    if (reason && !isRetryableReason(reason)) {
      const message = describeSshFailure(reason, stderr.lastLine())
      this.setState({ status: "failed", reason, message })
      this.rejectWaiters(new SshSessionError(reason, serverStatusFor(reason), message))
      this.releaseVia()
      return
    }
    if (!this.demand) {
      this.setState({ status: "stopped" })
      this.releaseVia()
      return
    }
    this.scheduleReconnect(generation, stderr.lastLine() || null)
  }

  private scheduleReconnect(generation: number, lastError: string | null): void {
    const delayMs = this.backoff.delayMs()
    this.setState({ status: "reconnecting", attempt: this.backoff.attempt, delayMs, lastError })
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (generation !== this.generation) return
      this.launch(generation).catch((error: unknown) => {
        if (generation !== this.generation) return
        if (error instanceof SshSessionError && isRetryableReason(error.reason) && this.demand) {
          this.scheduleReconnect(generation, error.message)
          return
        }
        this.rejectWaiters(error instanceof Error ? error : new Error(String(error)))
      })
    }, delayMs)
  }

  private rejectWaiters(error: Error): void {
    for (const w of this.waiters.splice(0)) w.reject(error)
  }

  private async restoreForwards(): Promise<void> {
    for (const f of this.forwards.values()) {
      await this.runForward("forward", f).catch(() => undefined)
    }
  }

  private async runForward(op: "forward" | "cancel", f: ForwardRecord): Promise<{ ok: boolean; stderr: string }> {
    const res = await runProcess("ssh", buildForwardArgs({ ...this.endpoint(), ctlPath: this.ctlPath, localPort: f.localPort, remoteHost: f.remoteHost, remotePort: f.remotePort, op }), {
      spawn: this.spawnImpl, env: this.env, timeoutMs: 15_000, maxOutputBytes: 8_192, now: this.now,
    })
    return { ok: res.exitCode === 0, stderr: res.stderr.toString("utf8") }
  }

  /** Adds an -L forward on the master; `release` cancels it. */
  async forward(target: { host: string; port: number }): Promise<{ localPort: number; release: () => Promise<void> }> {
    await this.ensureUp()
    const localPort = await (this.options.allocatePort ?? allocateLoopbackPort)()
    const record: ForwardRecord = { localPort, remoteHost: target.host, remotePort: target.port }
    const res = await this.runForward("forward", record)
    if (!res.ok) throw new Error(`Could not open the port forward: ${lastLine(res.stderr) || "ssh -O forward failed"}`)
    if (this.options.probe) {
      // Optional readiness check (the listener is bound by the master).
      await this.options.probe(localPort).catch(() => false)
    }
    this.forwards.set(localPort, record)
    this.clearIdle()
    let released = false
    return {
      localPort,
      release: async () => {
        if (released) return
        released = true
        this.forwards.delete(localPort)
        if (this.state.status === "up") await this.runForward("cancel", record).catch(() => undefined)
        this.armIdle()
      },
    }
  }

  private clearIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
  }

  private armIdle(): void {
    this.clearIdle()
    if (this.state.status !== "up" || this.demand) return
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (!this.demand && this.state.status === "up") void this.stop("idle")
    }, this.options.idleMs ?? SESSION_IDLE_MS)
  }

  /** Kill the master and cancel pending work. Idempotent. */
  async stop(final: "stopped" | "idle" = "stopped"): Promise<void> {
    this.generation += 1
    this.clearIdle()
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
    this.cancelAttempt?.()
    if (final === "stopped") this.forwards.clear()
    this.rejectWaiters(new SshSessionError("stopped", "unknown", "Session stopped"))
    const child = this.child
    this.child = null
    if (child) await terminateChild(child)
    await rm(this.ctlPath, { force: true }).catch(() => undefined)
    await this.cleanupIdentity(identityPath(this.options.dataDir, this.options.target.serverId))
    this.releaseVia()
    this.setState(final === "idle" ? { status: "idle" } : { status: "stopped" })
  }
}

function lastLine(text: string): string {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  return lines[lines.length - 1] ?? ""
}
