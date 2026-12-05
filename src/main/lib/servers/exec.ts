/** Remote command wrapper, quoting, output caps and timeouts (design §2.3). */
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process"
import { terminateChild, type SpawnLike } from "../ssh/supervisor"
import { shQuote, sshEnv } from "./ssh-args"
import type { ExecResult } from "./types"

export { shQuote, terminateChild }

export const DEFAULT_EXEC_TIMEOUT_MS = 120_000
export const MAX_EXEC_TIMEOUT_MS = 3_600_000
export const DEFAULT_MAX_OUTPUT_BYTES = 200_000
/** Extra time the local backstop waits beyond the remote `timeout`. */
export const LOCAL_TIMEOUT_GRACE_MS = 15_000
const ENV_KEY = /^[A-Z_][A-Z0-9_]*$/

export function clampTimeout(timeoutMs: number | undefined): number {
  const value = timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS
  if (!Number.isFinite(value)) return DEFAULT_EXEC_TIMEOUT_MS
  return Math.min(MAX_EXEC_TIMEOUT_MS, Math.max(1_000, Math.floor(value)))
}

export interface RemoteCommandInput {
  command: string
  cwd?: string
  env?: Record<string, string>
  timeoutMs?: number
  /** false = `bash -c` (no profile output polluting binary stdout). Default true (`bash -lc`). */
  login?: boolean
}

/** `cd -- '<cwd>' && exec env K='V' timeout -k 5 <secs> bash -lc '<command>'` */
export function buildRemoteCommand(input: RemoteCommandInput): string {
  const secs = Math.ceil(clampTimeout(input.timeoutMs) / 1000)
  const envPairs = Object.entries(input.env ?? {}).map(([key, value]) => {
    if (!ENV_KEY.test(key)) throw new Error(`Invalid environment variable name: ${key}`)
    return `${key}=${shQuote(value)}`
  })
  const parts: string[] = []
  if (input.cwd) parts.push(`cd -- ${shQuote(input.cwd)} &&`)
  parts.push("exec")
  if (envPairs.length) parts.push("env", ...envPairs)
  parts.push("timeout", "-k", "5", String(secs), "bash", input.login === false ? "-c" : "-lc", shQuote(input.command))
  return parts.join(" ")
}

/** Rolling collector that keeps the tail of the stream. */
export class TailCollector {
  private chunks: Buffer[] = []
  private bytes = 0
  truncated = false
  constructor(private readonly cap: number) {}
  push(chunk: Buffer): void {
    this.chunks.push(chunk)
    this.bytes += chunk.length
    if (this.bytes > this.cap * 2) this.compact()
  }
  private compact(): void {
    const all = Buffer.concat(this.chunks)
    if (all.length > this.cap) {
      this.truncated = true
      this.chunks = [all.subarray(all.length - this.cap)]
    } else {
      this.chunks = [all]
    }
    this.bytes = this.chunks[0].length
  }
  result(): Buffer {
    this.compact()
    return this.chunks[0] ?? Buffer.alloc(0)
  }
}

export interface RunOptions {
  stdin?: string | Buffer
  /** Local backstop; kills the child and marks timedOut. */
  timeoutMs?: number
  maxOutputBytes?: number
  signal?: AbortSignal
  onChunk?: (stream: "stdout" | "stderr", chunk: Buffer) => void
  env?: NodeJS.ProcessEnv
  spawn?: SpawnLike
  now?: () => number
  killGraceMs?: number
}

export interface RawResult extends Omit<ExecResult, "stdout" | "stderr"> {
  stdout: Buffer
  stderr: Buffer
  spawnError: string | null
}

export function runProcess(command: string, args: readonly string[], opts: RunOptions = {}): Promise<RawResult> {
  const now = opts.now ?? Date.now
  const spawnImpl: SpawnLike = opts.spawn ?? nodeSpawn
  const cap = opts.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES
  const startedAt = now()
  return new Promise<RawResult>((resolve) => {
    const out = new TailCollector(cap)
    const err = new TailCollector(cap)
    let timedOut = false
    let spawnError: string | null = null
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let child: ChildProcess
    const finish = (exitCode: number | null, signal: string | null) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      opts.signal?.removeEventListener("abort", onAbort)
      const stdout = out.result()
      const stderr = err.result()
      resolve({
        exitCode, signal, stdout, stderr,
        stdoutTruncated: out.truncated, stderrTruncated: err.truncated,
        timedOut, durationMs: now() - startedAt, spawnError,
      })
    }
    const onAbort = () => { void terminateChild(child, opts.killGraceMs) }
    try {
      child = spawnImpl(command, args, {
        stdio: [opts.stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
        env: opts.env ?? sshEnv(),
        windowsHide: true,
      })
    } catch (error) {
      spawnError = error instanceof Error ? error.message : String(error)
      finish(null, null)
      return
    }
    child.stdout?.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      out.push(buf)
      opts.onChunk?.("stdout", buf)
    })
    child.stderr?.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      err.push(buf)
      opts.onChunk?.("stderr", buf)
    })
    child.once("error", (error) => {
      spawnError = error.message
      finish(null, null)
    })
    child.once("close", (code, signal) => finish(code, signal))
    if (opts.stdin !== undefined && child.stdin) {
      child.stdin.on("error", () => { /* remote closed early */ })
      child.stdin.end(opts.stdin)
    }
    if (opts.timeoutMs !== undefined) {
      timer = setTimeout(() => {
        timedOut = true
        void terminateChild(child, opts.killGraceMs)
      }, opts.timeoutMs)
    }
    if (opts.signal) {
      if (opts.signal.aborted) onAbort()
      else opts.signal.addEventListener("abort", onAbort, { once: true })
    }
  })
}

export function toExecResult(raw: RawResult): ExecResult {
  return {
    exitCode: raw.exitCode,
    signal: raw.signal,
    stdout: raw.stdout.toString("utf8"),
    stderr: raw.stderr.toString("utf8"),
    stdoutTruncated: raw.stdoutTruncated,
    stderrTruncated: raw.stderrTruncated,
    // `timeout(1)` exits 124 when it ended the command.
    timedOut: raw.timedOut || raw.exitCode === 124,
    durationMs: raw.durationMs,
  }
}
