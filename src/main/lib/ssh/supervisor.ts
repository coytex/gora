/**
 * The one SSH supervision kit shared by the server tunnel
 * (server-connection/tunnel.ts), the Connected Servers ControlMaster sessions
 * (lib/servers/ssh-session.ts) and the server-connection reconnect policy:
 * the retry backoff, the stderr classification of ssh failures, the bounded
 * stderr tail, the up-probe loop, child termination, loopback helpers and the
 * minimal environment ssh is spawned with. Each caller keeps its own state
 * machine (a persistent forward vs. a demand-driven master), but there is one
 * implementation of every piece they used to duplicate.
 */
import { type ChildProcess, type SpawnOptions } from "node:child_process"
import { createServer, connect as netConnect } from "node:net"
import { homedir } from "node:os"

export const SSH_INITIAL_BACKOFF_MS = 1_000
export const SSH_MAX_BACKOFF_MS = 30_000
/** How long a freshly spawned ssh may take to come up (bind the forward / answer -O check). */
export const SSH_UP_TIMEOUT_MS = 20_000
/** A connection that stayed up at least this long forgives the earlier failures. */
export const SSH_STABLE_UP_MS = 30_000
/** SIGTERM → SIGKILL grace. */
export const SSH_KILL_GRACE_MS = 2_000
export const SSH_STDERR_TAIL_BYTES = 16_384

export type SpawnLike = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess

export type SshFailureReason =
  | "host-key-not-trusted"
  | "auth-failed"
  | "identity-missing"
  | "ssh-not-found"
  | "spawn-failed"

/** Map ssh's stderr to a non-retryable reason, or null when it is transient. */
export function classifySshStderr(stderr: string): SshFailureReason | null {
  if (
    /Host key verification failed/i.test(stderr) ||
    /No .*host key is known/i.test(stderr) ||
    /REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(stderr) ||
    /Host key for .* has changed/i.test(stderr)
  ) {
    return "host-key-not-trusted"
  }
  if (/Permission denied/i.test(stderr) || /Too many authentication failures/i.test(stderr)) {
    return "auth-failed"
  }
  if (
    /Identity file .* not accessible/i.test(stderr) ||
    /no such identity/i.test(stderr) ||
    /Load key .*: (No such file|Permission denied|invalid format)/i.test(stderr) ||
    /UNPROTECTED PRIVATE KEY FILE/i.test(stderr)
  ) {
    return "identity-missing"
  }
  return null
}

export function describeSshFailure(reason: SshFailureReason, detail?: string): string {
  switch (reason) {
    case "host-key-not-trusted":
      return "Host key not trusted: the server's SSH host key is not in known_hosts (or changed). Gora never accepts a new key; verify it and add it with ssh first."
    case "auth-failed":
      return `SSH authentication failed for the tunnel user${detail ? `: ${detail}` : ""}`
    case "identity-missing":
      return `The tunnel identity file is missing or unusable${detail ? `: ${detail}` : ""}`
    case "ssh-not-found":
      return "The ssh command was not found on this computer"
    case "spawn-failed":
      return `ssh could not be started${detail ? `: ${detail}` : ""}`
  }
}

/** Exactly the vars ssh needs, never the desktop's full environment. */
export function sshSpawnEnv(home: string = homedir()): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    PATH: process.env.PATH ?? "/usr/bin:/bin:/usr/local/bin",
    LANG: process.env.LANG ?? "C.UTF-8",
    ...(process.env.USER ? { USER: process.env.USER } : {}),
  }
  if (process.platform === "win32") {
    // Windows OpenSSH (ssh.exe) cannot start without these: no SystemRoot means Winsock fails
    // ("service provider could not be loaded", exit 255) and no ProgramData means no system ssh_config.
    for (const name of ["SystemRoot", "windir", "SystemDrive", "ProgramData", "USERPROFILE", "USERNAME", "USERDOMAIN", "COMPUTERNAME", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "ComSpec", "PATHEXT"]) {
      const value = process.env[name]
      if (value) env[name] = value
    }
  }
  return env
}

/** Delay before retry number `retry` (1-based): initial · 2^(retry−1), capped at max. */
export function sshBackoffDelayMs(
  retry: number,
  options: { initialMs?: number; maxMs?: number } = {},
): number {
  const initial = options.initialMs ?? SSH_INITIAL_BACKOFF_MS
  const max = options.maxMs ?? SSH_MAX_BACKOFF_MS
  return Math.min(initial * 2 ** Math.max(0, retry - 1), max)
}

/**
 * Exponential reconnect backoff over spawn attempts: 1 s, 2 s, 4 s … capped
 * at 30 s, restarting from 1 s once a connection stayed up for `stableUpMs`.
 */
export class SshBackoff {
  #attempt = 0
  #upSince: number | null = null
  readonly #initialMs: number
  readonly #maxMs: number
  readonly #stableUpMs: number

  constructor(options: { initialMs?: number; maxMs?: number; stableUpMs?: number } = {}) {
    this.#initialMs = options.initialMs ?? SSH_INITIAL_BACKOFF_MS
    this.#maxMs = options.maxMs ?? SSH_MAX_BACKOFF_MS
    this.#stableUpMs = options.stableUpMs ?? SSH_STABLE_UP_MS
  }

  /** Spawn attempts since the last stable connection (or reset). */
  get attempt(): number {
    return this.#attempt
  }

  /** A spawn attempt starts; returns its 1-based number. */
  starting(): number {
    this.#attempt += 1
    return this.#attempt
  }

  /** The connection came up at `now`. */
  up(now: number): void {
    this.#upSince = now
  }

  /** The connection ended at `now`; a stable connection forgives the earlier failures. */
  down(now: number): void {
    if (this.#upSince !== null && now - this.#upSince >= this.#stableUpMs) this.#attempt = 0
    this.#upSince = null
  }

  /** Delay before the next attempt, given the attempts so far. */
  delayMs(): number {
    return sshBackoffDelayMs(this.#attempt, { initialMs: this.#initialMs, maxMs: this.#maxMs })
  }

  reset(): void {
    this.#attempt = 0
    this.#upSince = null
  }
}

/** Bounded tail of a child's stderr, for classification and error detail. */
export class StderrTail {
  #text = ""
  constructor(private readonly capBytes = SSH_STDERR_TAIL_BYTES) {}

  attach(child: ChildProcess): void {
    child.stderr?.on("data", (chunk: Buffer | string) => this.append(chunk))
  }

  append(chunk: Buffer | string): void {
    this.#text += chunk.toString()
    if (this.#text.length > this.capBytes) this.#text = this.#text.slice(-this.capBytes)
  }

  get text(): string {
    return this.#text
  }

  /** Last non-empty line, or "". */
  lastLine(): string {
    const lines = this.lines()
    return lines[lines.length - 1] ?? ""
  }

  /** Last `count` non-empty lines joined with " | ", or "". */
  lastLines(count = 3): string {
    return this.lines().slice(-count).join(" | ")
  }

  private lines(): string[] {
    return this.#text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  }
}

/** SIGTERM, then SIGKILL after the grace period; resolves on confirmed exit. */
export function terminateChild(child: ChildProcess, graceMs = SSH_KILL_GRACE_MS): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL") } catch { /* wait for exit */ }
    }, graceMs)
    child.once("exit", () => {
      clearTimeout(timer)
      resolve()
    })
    try { child.kill("SIGTERM") } catch { /* escalate via timer */ }
  })
}

export interface UpProbeOptions {
  /** True once ssh is up (the forward accepts TCP, `ssh -O check` answers). */
  probe: () => Promise<boolean>
  intervalMs: number
  /** Delay before the first probe (default: `intervalMs`). */
  firstDelayMs?: number
  deadlineAt: number
  now?: () => number
  /** False once the attempt is settled, cancelled or its child gone: the loop stops silently. */
  isLive: () => boolean
  onUp: () => void
  onTimeout: () => void
}

/**
 * Poll `probe` until it answers true, the deadline passes, or the attempt is
 * no longer live. A late answer after cancellation is ignored.
 */
export function pollUntilUp(options: UpProbeOptions): { cancel(): void } {
  const now = options.now ?? Date.now
  let timer: ReturnType<typeof setTimeout> | null = null
  let cancelled = false
  const live = () => !cancelled && options.isLive()
  const check = async () => {
    timer = null
    if (!live()) return
    let up = false
    try {
      up = await options.probe()
    } catch {
      up = false
    }
    if (!live()) return
    if (up) {
      options.onUp()
      return
    }
    if (now() >= options.deadlineAt) {
      options.onTimeout()
      return
    }
    timer = setTimeout(() => void check(), options.intervalMs)
  }
  timer = setTimeout(() => void check(), options.firstDelayMs ?? options.intervalMs)
  return {
    cancel() {
      cancelled = true
      if (timer) clearTimeout(timer)
      timer = null
    },
  }
}

export function allocateLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      const port = typeof address === "object" && address ? address.port : null
      server.close(() => {
        if (port) resolve(port)
        else reject(new Error("Could not allocate a loopback port"))
      })
    })
  })
}

export function probeLoopbackPort(port: number, timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = netConnect({ host: "127.0.0.1", port })
    const done = (value: boolean) => {
      socket.removeAllListeners()
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(timeoutMs, () => done(false))
    socket.once("connect", () => done(true))
    socket.once("error", () => done(false))
  })
}
