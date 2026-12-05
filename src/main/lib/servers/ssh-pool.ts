/** Pooled SshSession-per-server implementation of SshPool (design §2.3). */
import type { SpawnLike } from "../ssh/supervisor"
import {
  buildRemoteCommand,
  clampTimeout,
  LOCAL_TIMEOUT_GRACE_MS,
  runProcess,
  shQuote,
  toExecResult,
  type RawResult,
} from "./exec"
import { buildExecArgs, buildScpArgs } from "./ssh-args"
import {
  SshSession,
  SshSessionError,
  sessionStatusToServerStatus,
  type SshSessionOptions,
} from "./ssh-session"
import type { ConnectionTarget, ExecRequest, ExecResult, ServerStatus, SshPool } from "./types"

export const DEFAULT_READ_MAX_BYTES = 5 * 1024 * 1024
const MODE = /^[0-7]{3,4}$/

export interface SshPoolDeps {
  dataDir: string
  /** Resolve the connection target (null = server unknown). Includes the `via` chain. */
  resolveTarget: (serverId: string) => Promise<ConnectionTarget | null>
  readPrivateKey: (serverId: string) => Promise<string | null>
  /** Publish status changes (registry "servers:changed"). */
  onStatus?: (serverId: string, status: ServerStatus, detail: string | null) => void
  home?: string
  spawn?: SpawnLike
  allocatePort?: () => Promise<number>
  probe?: (port: number) => Promise<boolean>
  now?: () => number
  sessionOptions?: Partial<Pick<SshSessionOptions, "initialBackoffMs" | "maxBackoffMs" | "upTimeoutMs" | "idleMs" | "checkIntervalMs">>
}

function signature(t: ConnectionTarget): string {
  return JSON.stringify([t.host, t.sshPort, t.username, t.hostKeys, t.via ? signature(t.via) : null])
}

export class SshPoolImpl implements SshPool {
  private readonly sessions = new Map<string, { session: SshSession; sig: string }>()
  private readonly statuses = new Map<string, ServerStatus>()

  constructor(private readonly deps: SshPoolDeps) {}

  private async sessionFor(serverId: string): Promise<SshSession> {
    const target = await this.deps.resolveTarget(serverId)
    if (!target) throw new SshSessionError("spawn-failed", "unknown", `Unknown server: ${serverId}`)
    const sig = signature(target)
    const existing = this.sessions.get(serverId)
    if (existing && existing.sig === sig) return existing.session
    if (existing) await existing.session.stop()
    const via = target.via ? await this.sessionFor(target.via.serverId) : undefined
    const session = new SshSession({
      target,
      dataDir: this.deps.dataDir,
      readPrivateKey: this.deps.readPrivateKey,
      via,
      home: this.deps.home,
      spawn: this.deps.spawn,
      allocatePort: this.deps.allocatePort,
      probe: this.deps.probe,
      now: this.deps.now,
      ...this.deps.sessionOptions,
      onStateChange: (state) => {
        const status = sessionStatusToServerStatus(state)
        if (state.status === "idle" || state.status === "stopped") return
        this.setStatus(serverId, status, state.status === "failed" ? state.message : null)
      },
    })
    this.sessions.set(serverId, { session, sig })
    return session
  }

  private setStatus(serverId: string, status: ServerStatus, detail: string | null): void {
    if (this.statuses.get(serverId) === status) return
    this.statuses.set(serverId, status)
    try { this.deps.onStatus?.(serverId, status, detail) } catch { /* never break the call path */ }
  }

  private async run(
    serverId: string,
    build: (session: SshSession) => { command: string; args: string[] },
    opts: { stdin?: string | Buffer; timeoutMs: number; maxOutputBytes?: number; signal?: AbortSignal; onChunk?: ExecRequest["onChunk"] },
  ): Promise<RawResult> {
    const session = await this.sessionFor(serverId)
    const attempt = () => session.use(() => {
      const { command, args } = build(session)
      return runProcess(command, args, {
        stdin: opts.stdin,
        timeoutMs: opts.timeoutMs + LOCAL_TIMEOUT_GRACE_MS,
        maxOutputBytes: opts.maxOutputBytes,
        signal: opts.signal,
        onChunk: opts.onChunk,
        spawn: session.spawnFn,
        env: session.env,
        now: this.deps.now,
      })
    })
    let raw = await attempt()
    // 255 + mux error = the master died between check and use: restart once.
    if (raw.exitCode === 255 && /control socket|mux_client|master/i.test(raw.stderr.toString("utf8")) && !opts.stdin) {
      await session.stop("idle")
      raw = await attempt()
    }
    return raw
  }

  private execArgs(session: SshSession, input: Parameters<typeof buildRemoteCommand>[0]) {
    const t = session.target
    return { command: "ssh", args: buildExecArgs({ user: t.username, host: t.host, port: t.sshPort, ctlPath: session.ctlPath, command: buildRemoteCommand(input) }) }
  }

  async exec(req: ExecRequest): Promise<ExecResult> {
    const timeoutMs = clampTimeout(req.timeoutMs)
    const raw = await this.run(
      req.serverId,
      (s) => this.execArgs(s, { command: req.command, cwd: req.cwd, env: req.env, timeoutMs }),
      { stdin: req.stdin, timeoutMs, maxOutputBytes: req.maxOutputBytes, signal: req.signal, onChunk: req.onChunk },
    )
    if (raw.spawnError) throw new Error(`ssh could not be started: ${raw.spawnError}`)
    return toExecResult(raw)
  }

  async readFile(serverId: string, path: string, opts: { maxBytes?: number; signal?: AbortSignal } = {}): Promise<Buffer> {
    const maxBytes = opts.maxBytes ?? DEFAULT_READ_MAX_BYTES
    const timeoutMs = 120_000
    const raw = await this.run(
      serverId,
      (s) => this.execArgs(s, { command: `cat -- ${shQuote(path)}`, timeoutMs, login: false }),
      { timeoutMs, maxOutputBytes: maxBytes, signal: opts.signal },
    )
    if (raw.spawnError) throw new Error(`ssh could not be started: ${raw.spawnError}`)
    if (raw.exitCode !== 0) throw new Error(`Could not read ${path}: ${raw.stderr.toString("utf8").trim() || `exit ${raw.exitCode}`}`)
    if (raw.stdoutTruncated) throw new Error(`${path} is larger than ${maxBytes} bytes`)
    return raw.stdout
  }

  async writeFile(serverId: string, path: string, data: Buffer, opts: { mode?: string; append?: boolean; mkdirp?: boolean } = {}): Promise<void> {
    const mode = opts.mode ?? "0644"
    if (!MODE.test(mode)) throw new Error(`Invalid file mode: ${mode}`)
    const q = shQuote(path)
    const command = opts.append
      ? `${opts.mkdirp ? `mkdir -p -- "$(dirname -- ${q})" && ` : ""}cat >> ${q}`
      : `install ${opts.mkdirp ? "-D " : ""}-m ${mode} /dev/stdin ${q}`
    const timeoutMs = 300_000
    const raw = await this.run(
      serverId,
      (s) => this.execArgs(s, { command, timeoutMs, login: false }),
      { stdin: data, timeoutMs, maxOutputBytes: 16_384 },
    )
    if (raw.spawnError) throw new Error(`ssh could not be started: ${raw.spawnError}`)
    if (raw.exitCode !== 0) throw new Error(`Could not write ${path}: ${raw.stderr.toString("utf8").trim() || `exit ${raw.exitCode}`}`)
  }

  private async scp(serverId: string, direction: "upload" | "download", localPath: string, remotePath: string, recursive?: boolean): Promise<void> {
    const timeoutMs = 3_600_000
    const raw = await this.run(
      serverId,
      (s) => {
        const t = s.target
        return { command: "scp", args: buildScpArgs({ user: t.username, host: t.host, port: t.sshPort, ctlPath: s.ctlPath, direction, localPath, remotePath, recursive }) }
      },
      { timeoutMs, maxOutputBytes: 16_384 },
    )
    if (raw.spawnError) throw new Error(`scp could not be started: ${raw.spawnError}`)
    if (raw.exitCode !== 0) throw new Error(`${direction} failed: ${raw.stderr.toString("utf8").trim() || `exit ${raw.exitCode}`}`)
  }

  upload(serverId: string, localPath: string, remotePath: string, opts: { recursive?: boolean } = {}): Promise<void> {
    return this.scp(serverId, "upload", localPath, remotePath, opts.recursive)
  }

  download(serverId: string, remotePath: string, localPath: string, opts: { recursive?: boolean } = {}): Promise<void> {
    return this.scp(serverId, "download", localPath, remotePath, opts.recursive)
  }

  async forward(serverId: string, target: { host: string; port: number }): Promise<{ localPort: number; release: () => Promise<void> }> {
    const session = await this.sessionFor(serverId)
    return session.forward(target)
  }

  async test(serverId: string): ReturnType<SshPool["test"]> {
    const startedAt = (this.deps.now ?? Date.now)()
    try {
      const res = await this.exec({ serverId, command: "uname -sr", timeoutMs: 20_000, maxOutputBytes: 4_096 })
      if (res.exitCode !== 0) {
        const detail = res.stderr.trim() || `exit ${res.exitCode}`
        return { ok: false, status: "unreachable", detail }
      }
      this.setStatus(serverId, "reachable", null)
      return { ok: true, uname: res.stdout.trim(), latencyMs: (this.deps.now ?? Date.now)() - startedAt }
    } catch (error) {
      if (error instanceof SshSessionError) {
        this.setStatus(serverId, error.serverStatus, error.message)
        return { ok: false, status: error.serverStatus, detail: error.message }
      }
      const detail = error instanceof Error ? error.message : String(error)
      return { ok: false, status: "unreachable", detail }
    }
  }

  status(serverId: string): ServerStatus {
    const entry = this.sessions.get(serverId)
    if (entry) {
      const s = sessionStatusToServerStatus(entry.session.currentState)
      if (s !== "unknown") return s
    }
    return this.statuses.get(serverId) ?? "unknown"
  }

  async close(serverId: string): Promise<void> {
    const entry = this.sessions.get(serverId)
    this.sessions.delete(serverId)
    this.statuses.delete(serverId)
    if (entry) await entry.session.stop()
  }

  async closeAll(): Promise<void> {
    const entries = [...this.sessions.values()]
    this.sessions.clear()
    this.statuses.clear()
    // Children (via-dependent) first is not required: stop() releases holds either way.
    await Promise.all(entries.map((e) => e.session.stop()))
  }
}

export function createSshPool(deps: SshPoolDeps): SshPoolImpl {
  return new SshPoolImpl(deps)
}
