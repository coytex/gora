/**
 * Gora-managed SSH tunnel to the headless server (server-runtime slice S9).
 *
 * The owner decided that the desktop spawns the system `ssh` itself:
 *
 *   ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=5
 *       -o ServerAliveCountMax=4 -o TCPKeepAlive=yes -o StrictHostKeyChecking=yes
 *       -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=10
 *       -i <identityFile> -L 127.0.0.1:<localPort>:127.0.0.1:4820 <user>@<host>
 *
 * Defaults: identity `~/.ssh/gora_server_tunnel_ed25519`, user `gora-tunnel`
 * (a nologin account that may only forward to 127.0.0.1:4820). The host key
 * must already be in known_hosts: `StrictHostKeyChecking=yes` plus BatchMode
 * make ssh refuse an unknown or changed key, which is reported as
 * "host key not trusted" and never retried. Nothing here ever accepts a key.
 *
 * Transient failures (network, remote closed) reconnect with exponential
 * backoff; authentication and configuration failures stop the tunnel. The
 * tunnel is killed on app quit (lifecycle shutdown step) and on target change.
 * Backoff, stderr classification, up-probing and child termination come from
 * the shared SSH supervision kit (lib/ssh/supervisor.ts).
 */
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process"
import { homedir } from "node:os"
import { join } from "node:path"
import {
  SSH_INITIAL_BACKOFF_MS,
  SSH_KILL_GRACE_MS,
  SSH_MAX_BACKOFF_MS,
  SSH_UP_TIMEOUT_MS,
  SshBackoff,
  StderrTail,
  allocateLoopbackPort,
  classifySshStderr,
  describeSshFailure,
  pollUntilUp,
  probeLoopbackPort,
  sshSpawnEnv,
  terminateChild,
  type SpawnLike,
  type SshFailureReason,
} from "../lib/ssh/supervisor"

export { allocateLoopbackPort, classifySshStderr, probeLoopbackPort, type SpawnLike }

export const DEFAULT_TUNNEL_USER = "gora-tunnel"
export const DEFAULT_TUNNEL_IDENTITY_FILE_NAME = join(".ssh", "gora_server_tunnel_ed25519")
export const DEFAULT_TUNNEL_REMOTE_PORT = 4820
export const TUNNEL_INITIAL_BACKOFF_MS = SSH_INITIAL_BACKOFF_MS
export const TUNNEL_MAX_BACKOFF_MS = SSH_MAX_BACKOFF_MS
/** How long a freshly spawned ssh may take to bind the local forward. */
export const TUNNEL_UP_TIMEOUT_MS = SSH_UP_TIMEOUT_MS
const UP_PROBE_INTERVAL_MS = 100
/**
 * Reconnect delay while the Mac sleeps. A sleeping Mac wakes briefly on its
 * own (dark wakes); without this each of them respawned ssh every backoff
 * step. `wake()` cuts the wait short.
 */
export const TUNNEL_SLEEP_RETRY_MS = 5 * 60_000
/**
 * ssh keep-alive probe interval and the number of unanswered probes that kill the session (5 s x 4 = 20 s, down from
 * 30 s). Replies queue behind bulk data on a slow link (about 0.4 MB/s), so a tighter budget would drop a live tunnel
 * in the middle of a big transfer.
 */
export const TUNNEL_SERVER_ALIVE_INTERVAL_S = 5
export const TUNNEL_SERVER_ALIVE_COUNT_MAX = 4
export const TUNNEL_CONNECT_TIMEOUT_S = 10
/** While a window is visible nobody waits longer than this for the next reconnect attempt. */
export const TUNNEL_VISIBLE_MAX_BACKOFF_MS = 10_000

export type TunnelFailureReason = SshFailureReason

export type TunnelState =
  | { status: "stopped" }
  | { status: "starting"; attempt: number; localPort: number }
  | { status: "up"; localPort: number; pid: number; since: number }
  | { status: "reconnecting"; attempt: number; delayMs: number; localPort: number; lastError: string | null }
  | { status: "failed"; reason: TunnelFailureReason; message: string }

export interface SshTunnelTarget {
  host: string
  user?: string
  identityFile?: string
  /** Remote loopback port (default 4820). */
  remotePort?: number
  /** SSH daemon port (`-p`); default: ssh's own default. */
  sshPort?: number
  /** Gora's own known_hosts (the installer pins the confirmed fingerprint there); default: the user's ssh files. */
  knownHostsFile?: string
}

export interface SshTunnelOptions extends SshTunnelTarget {
  /** Home directory used for the default identity file (default os.homedir()). */
  home?: string
  /** Injected in tests. */
  spawn?: SpawnLike
  /** Injected in tests: pick a free loopback port. */
  allocatePort?: () => Promise<number>
  /** Injected in tests: true once the local forward accepts TCP connections. */
  probeLocalPort?: (port: number) => Promise<boolean>
  initialBackoffMs?: number
  maxBackoffMs?: number
  upTimeoutMs?: number
  /**
   * When the very first attempt fails for a transient reason (network, remote
   * closed, timeout), keep retrying with backoff instead of rejecting
   * `start()`; `start()` then resolves as soon as the retry is scheduled.
   * Non-retryable failures (host key, auth, identity) always reject.
   * Default false (interactive `connect` wants a fast answer).
   */
  retryFirstAttempt?: boolean
  log?: (message: string) => void
  onStateChange?: (state: TunnelState) => void
}

export class TunnelError extends Error {
  constructor(
    readonly reason: TunnelFailureReason | "timeout" | "stopped",
    message: string,
  ) {
    super(message)
    this.name = "TunnelError"
  }
}

export function defaultIdentityFile(home = homedir()): string {
  return join(home, DEFAULT_TUNNEL_IDENTITY_FILE_NAME)
}

/** Expands a leading `~` or `~/` (the owner's home only; `~user` is left as typed). */
export function expandHomePath(path: string | undefined, home = homedir()): string | undefined {
  if (!path) return path
  if (path === "~") return home
  if (path.startsWith("~/")) return join(home, path.slice(2))
  return path
}

/** The exact ssh argument vector (exported so the test can pin it). */
export function buildSshArgs(target: SshTunnelTarget & { localPort: number; identityFile: string }): string[] {
  const user = target.user ?? DEFAULT_TUNNEL_USER
  const remotePort = target.remotePort ?? DEFAULT_TUNNEL_REMOTE_PORT
  const args = [
    "-N",
    "-o",
    "ExitOnForwardFailure=yes",
    // Dead-link detection: a silent path is noticed after 5 s x 4 = 20 s (was 30 s); TCPKeepAlive covers a
    // half-open socket the application keep-alives cannot see.
    "-o",
    `ServerAliveInterval=${TUNNEL_SERVER_ALIVE_INTERVAL_S}`,
    "-o",
    `ServerAliveCountMax=${TUNNEL_SERVER_ALIVE_COUNT_MAX}`,
    "-o",
    "TCPKeepAlive=yes",
    "-o",
    "StrictHostKeyChecking=yes",
    "-o",
    "IdentitiesOnly=yes",
    "-o",
    "BatchMode=yes",
    "-o",
    `ConnectTimeout=${TUNNEL_CONNECT_TIMEOUT_S}`,
    // Everything (chat transcripts, terminal output) shares this one connection at ~0.4 MB/s; JSON compresses ~3x.
    "-o",
    "Compression=yes",
    // Never share a connection: a user's ~/.ssh/config with ControlMaster/ControlPersist for this host turns the
    // tunnel into a background master (or a mux client) that exits 0 while an orphan keeps the local port, so every
    // retry then fails on ExitOnForwardFailure.
    "-o",
    "ControlMaster=no",
    "-o",
    "ControlPath=none",
    "-i",
    target.identityFile,
  ]
  if (target.sshPort !== undefined) args.push("-p", String(target.sshPort))
  if (target.knownHostsFile) args.push("-o", `UserKnownHostsFile=${target.knownHostsFile}`, "-o", "GlobalKnownHostsFile=/dev/null")
  args.push("-L", `127.0.0.1:${target.localPort}:127.0.0.1:${remotePort}`, `${user}@${target.host}`)
  return args
}

export const describeTunnelFailure = describeSshFailure

export class SshTunnel {
  private readonly options: SshTunnelOptions
  private readonly spawnImpl: SpawnLike
  private readonly allocatePort: () => Promise<number>
  private readonly probe: (port: number) => Promise<boolean>
  private readonly log: (message: string) => void
  private readonly listeners = new Set<(state: TunnelState) => void>()
  private readonly backoff: SshBackoff
  private state: TunnelState = { status: "stopped" }
  private child: ChildProcess | null = null
  private localPort: number | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private stopping = false
  private generation = 0
  private starting = false
  private stopPromise: Promise<void> | null = null
  private retiring: { child: ChildProcess; promise: Promise<void> } | null = null
  private cancelPendingAttempt: (() => void) | null = null
  private asleep = false
  private replacing = false
  private visible = false
  private reconnectDueAt = 0

  constructor(options: SshTunnelOptions) {
    this.options = options
    this.spawnImpl = options.spawn ?? (nodeSpawn as SpawnLike)
    this.allocatePort = options.allocatePort ?? allocateLoopbackPort
    this.probe = options.probeLocalPort ?? probeLoopbackPort
    this.log = options.log ?? ((message) => console.log(message))
    this.backoff = new SshBackoff({ initialMs: options.initialBackoffMs, maxMs: options.maxBackoffMs })
    if (options.onStateChange) this.listeners.add(options.onStateChange)
  }

  getState(): TunnelState {
    return this.state
  }

  /** The local port once allocated (stable across reconnects). */
  getLocalPort(): number | null {
    return this.localPort
  }

  onStateChange(listener: (state: TunnelState) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** The exact arguments the next spawn would use (identity resolved). */
  describeCommand(): { command: string; args: string[] } | null {
    if (this.localPort === null) return null
    return { command: "ssh", args: this.buildArgs(this.localPort) }
  }

  /** Allocate (once) the local port the forward binds; stable across reconnects. */
  async ensureLocalPort(): Promise<number> {
    if (this.localPort === null) this.localPort = await this.allocatePort()
    return this.localPort
  }

  /**
   * Spawn ssh and resolve once the local forward accepts connections. Rejects
   * with `TunnelError` on a non-retryable failure, or when the first attempt
   * does not come up and `retryFirstAttempt` is off; later drops reconnect on
   * their own with exponential backoff.
   */
  async start(): Promise<{ localPort: number }> {
    if (this.starting || this.stopPromise || this.retiring || this.child || this.reconnectTimer) {
      throw new Error("Tunnel already started")
    }
    this.starting = true
    this.stopping = false
    this.backoff.reset()
    const generation = ++this.generation
    try {
      const localPort = await this.ensureLocalPort()
      if (this.stopping || generation !== this.generation) throw new TunnelError("stopped", "Tunnel stopped")
      await this.spawnOnce(generation, localPort, true)
      return { localPort }
    } finally {
      this.starting = false
    }
  }

  /** Kill ssh and cancel any pending reconnect. Idempotent. */
  stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise
    this.stopping = true
    this.generation += 1
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.cancelPendingAttempt?.()
    const child = this.child
    const stopped = Promise.resolve().then(async () => {
      if (child) await this.terminateChild(child)
      this.setState({ status: "stopped" })
    })
    this.stopPromise = stopped
    void stopped.then(() => {
      if (this.stopPromise === stopped) this.stopPromise = null
    })
    return stopped
  }

  /** The Mac is going to sleep: until `wake()` a dropped forward waits `TUNNEL_SLEEP_RETRY_MS`. */
  sleep(): void {
    this.asleep = true
  }

  /** The Mac woke up: a reconnect that is waiting out its delay runs now. */
  wake(): void {
    this.asleep = false
    if (this.stopping || !this.reconnectTimer || this.localPort === null) return
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
    this.backoff.reset()
    this.spawnOnce(this.generation, this.localPort, false).catch(() => {
      // Failures are reflected in the state; nothing else to do here.
    })
  }

  /**
   * A window is (not) visible. While one is, the delay between reconnect attempts is capped at
   * {@link TUNNEL_VISIBLE_MAX_BACKOFF_MS}, and a longer wait that is already running is shortened to it.
   */
  setVisible(visible: boolean): void {
    if (this.visible === visible) return
    this.visible = visible
    if (!visible || this.stopping || this.asleep || !this.reconnectTimer || this.localPort === null) return
    const remaining = this.reconnectDueAt - Date.now()
    if (remaining <= TUNNEL_VISIBLE_MAX_BACKOFF_MS) return
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
    this.armReconnect(this.generation, this.localPort, TUNNEL_VISIBLE_MAX_BACKOFF_MS)
  }

  /**
   * The forward is up but dead (its session did not survive a sleep): kill
   * this ssh and spawn the next one at once, instead of waiting for ssh's own
   * keep-alives (ServerAliveInterval 5 s x 4) and then the backoff.
   */
  replace(reason: string): void {
    const child = this.child
    if (this.stopping || !child || this.state.status !== "up") return
    this.log(`[server-connection] ssh tunnel to ${this.options.host}: ${reason}; replacing ssh now`)
    this.replacing = true
    void this.terminateChild(child)
  }

  /** A signal is not an exit: retain ownership and share retirement with stop(). */
  private terminateChild(child: ChildProcess): Promise<void> {
    if (this.retiring?.child === child) return this.retiring.promise
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
      if (this.child === child) this.child = null
      return Promise.resolve()
    }
    // Ownership is recorded before the signal: a child that exits synchronously
    // on SIGTERM must still clear the retirement it belongs to.
    const retirement = { child, promise: Promise.resolve() }
    this.retiring = retirement
    child.once("exit", () => {
      if (this.retiring === retirement) this.retiring = null
    })
    retirement.promise = terminateChild(child, SSH_KILL_GRACE_MS)
    return retirement.promise
  }

  private buildArgs(localPort: number): string[] {
    return buildSshArgs({
      host: this.options.host,
      user: this.options.user,
      identityFile: this.options.identityFile ?? defaultIdentityFile(this.options.home),
      remotePort: this.options.remotePort,
      sshPort: this.options.sshPort,
      knownHostsFile: this.options.knownHostsFile,
      localPort,
    })
  }

  private setState(state: TunnelState): void {
    this.state = state
    for (const listener of [...this.listeners]) {
      try {
        listener(state)
      } catch (error) {
        console.error("[server-connection] tunnel listener failed:", error)
      }
    }
  }

  private spawnOnce(generation: number, localPort: number, firstAttempt: boolean): Promise<void> {
    if (this.stopping || generation !== this.generation) return Promise.reject(new TunnelError("stopped", "Tunnel stopped"))
    if (this.child || this.retiring) return Promise.reject(new Error("Tunnel already started"))
    return new Promise<void>((resolve, reject) => {
      const attempt = this.backoff.starting()
      this.setState({ status: "starting", attempt, localPort })
      if (this.stopping || generation !== this.generation) {
        reject(new TunnelError("stopped", "Tunnel stopped"))
        return
      }
      const args = this.buildArgs(localPort)
      let child: ChildProcess
      try {
        child = this.spawnImpl("ssh", args, {
          stdio: ["ignore", "ignore", "pipe"],
          // Only what ssh needs; never the desktop's full environment.
          env: sshSpawnEnv(this.options.home ?? homedir()),
          windowsHide: true,
        })
      } catch (error) {
        const failure = describeTunnelFailure("spawn-failed", error instanceof Error ? error.message : String(error))
        this.setState({ status: "failed", reason: "spawn-failed", message: failure })
        reject(new TunnelError("spawn-failed", failure))
        return
      }
      this.child = child
      const stderr = new StderrTail()
      stderr.attach(child)
      let settled = false
      let timeoutMessage: string | null = null
      let terminalFailure: TunnelError | null = null
      let poller: { cancel(): void } | null = null
      const upTimeoutMs = this.options.upTimeoutMs ?? TUNNEL_UP_TIMEOUT_MS

      const settle = (fn: () => void) => {
        if (settled) return
        settled = true
        poller?.cancel()
        poller = null
        if (this.cancelPendingAttempt === cancel) this.cancelPendingAttempt = null
        fn()
      }
      const cancel = () => settle(() => reject(new TunnelError("stopped", "Tunnel stopped")))
      this.cancelPendingAttempt = cancel

      child.once("error", (error: NodeJS.ErrnoException) => {
        if (this.stopping || generation !== this.generation) { cancel(); return }
        const reason: TunnelFailureReason = error.code === "ENOENT" ? "ssh-not-found" : "spawn-failed"
        const message = describeTunnelFailure(reason, error.message)
        terminalFailure = new TunnelError(reason, message)
        if (child.pid === undefined) {
          if (this.child === child) this.child = null // spawn failed: no OS process exists
        } else {
          void this.terminateChild(child)
        }
        this.setState({ status: "failed", reason, message })
        settle(() => reject(terminalFailure!))
      })

      child.once("exit", (code, signal) => {
        if (this.child === child) this.child = null
        if (this.stopping || generation !== this.generation) {
          settle(() => reject(new TunnelError("stopped", "Tunnel stopped")))
          return
        }
        if (terminalFailure) return
        const detail = stderr.lastLines(3)
        const reason = classifySshStderr(stderr.text)
        if (reason) {
          const message = describeTunnelFailure(reason, detail)
          this.log(`[server-connection] ssh tunnel to ${this.options.host} failed: ${message}`)
          this.setState({ status: "failed", reason, message })
          settle(() => reject(new TunnelError(reason, message)))
          return
        }
        const summary = timeoutMessage ?? `ssh exited (${signal ?? code ?? "unknown"})${detail ? `: ${detail}` : ""}`
        this.backoff.down(Date.now())
        if (firstAttempt && !settled && !this.options.retryFirstAttempt) {
          // First attempt never came up: report instead of silently retrying.
          this.setState({ status: "failed", reason: "spawn-failed", message: summary })
          settle(() => reject(new TunnelError(timeoutMessage ? "timeout" : "spawn-failed", summary)))
          return
        }
        this.scheduleReconnect(generation, localPort, summary)
        // Background start: the caller learns "reconnecting" through the state.
        settle(() => resolve())
      })

      poller = pollUntilUp({
        probe: () => this.probe(localPort),
        intervalMs: UP_PROBE_INTERVAL_MS,
        deadlineAt: Date.now() + upTimeoutMs,
        isLive: () =>
          !settled && !this.stopping && generation === this.generation &&
          child.exitCode === null && child.signalCode === null,
        onUp: () => {
          const upSince = Date.now()
          this.backoff.up(upSince)
          this.log(`[server-connection] ssh tunnel to ${this.options.host} up on 127.0.0.1:${localPort}`)
          this.setState({ status: "up", localPort, pid: child.pid ?? 0, since: upSince })
          settle(() => resolve())
        },
        onTimeout: () => {
          timeoutMessage = `ssh did not establish the forward within ${Math.round(upTimeoutMs / 1000)}s${
            stderr.text.trim() ? `: ${stderr.lastLines(3)}` : ""
          }`
          // Only the confirmed exit handler may schedule the next attempt.
          // A late exit must not create a second retry or orphan this child.
          void this.terminateChild(child)
        },
      })
    })
  }

  private scheduleReconnect(generation: number, localPort: number, lastError: string | null): void {
    if (this.stopping || generation !== this.generation || this.child || this.reconnectTimer) return
    const replacing = this.replacing
    this.replacing = false
    if (replacing) this.backoff.reset()
    const stepMs = this.backoff.delayMs()
    const delayMs = replacing
      ? 0
      : this.asleep
        ? Math.max(stepMs, TUNNEL_SLEEP_RETRY_MS)
        : this.visible
          ? Math.min(stepMs, TUNNEL_VISIBLE_MAX_BACKOFF_MS)
          : stepMs
    this.log(
      `[server-connection] ssh tunnel to ${this.options.host} down (${lastError ?? "unknown"}); reconnecting in ${delayMs}ms`,
    )
    this.setState({ status: "reconnecting", attempt: this.backoff.attempt, delayMs, localPort, lastError })
    this.armReconnect(generation, localPort, delayMs)
  }

  private armReconnect(generation: number, localPort: number, delayMs: number): void {
    this.reconnectDueAt = Date.now() + delayMs
    const timer = setTimeout(() => {
      if (this.reconnectTimer !== timer) return
      this.reconnectTimer = null
      if (this.stopping || generation !== this.generation || this.child) return
      this.spawnOnce(generation, localPort, false).catch(() => {
        // Failures are reflected in the state; nothing else to do here.
      })
    }, delayMs)
    this.reconnectTimer = timer
  }
}
