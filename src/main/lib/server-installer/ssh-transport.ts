/**
 * SSH for the installer (design §7, "Безопасность пароля и ключей").
 *
 * The design names an embedded SSH library; none is installed in this build, so the transport runs the system
 * OpenSSH client (the same one the managed tunnel already needs; Windows 10+ ships it). A password or key
 * passphrase reaches ssh through SSH_ASKPASS: a tiny temporary script that prints it from the child's environment,
 * so no terminal dialog appears and the secret is never on a command line, on disk or in a log. Host keys are only
 * accepted from Gora's own known_hosts file (StrictHostKeyChecking=yes, UserKnownHostsFile): nothing is ever
 * auto-accepted. Everything runs through the `SshTransport` interface so the engine is tested with a fake host.
 */
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process"
import { createReadStream } from "node:fs"
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { devNull } from "node:os"
import { join } from "node:path"
import { terminateChild, sshSpawnEnv, type SpawnLike } from "../ssh/supervisor"
import { scanHostKeys } from "../servers/known-hosts"

export interface SshEndpoint {
  host: string
  port: number
  user: string
  knownHostsFile: string
}

export interface SshAuth {
  identityFile?: string
  password?: string
  passphrase?: string
}

export interface ExecOptions {
  stdin?: string | Buffer
  /** Stream a local file to the remote stdin (the image tar). */
  stdinFile?: string
  timeoutMs?: number
  onChunk?: (stream: "stdout" | "stderr", chunk: Buffer) => void
  signal?: AbortSignal
}

export interface ExecOutcome {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  spawnError?: string
}

export interface HostKeyScan {
  lines: string[]
  /** `ssh-ed25519 SHA256:…` */
  fingerprints: string[]
}

export interface SshTransport {
  exec(endpoint: SshEndpoint, auth: SshAuth, command: string, options?: ExecOptions): Promise<ExecOutcome>
  scanHostKeys(host: string, port: number): Promise<HostKeyScan>
}

export type SshErrorKind =
  | "auth"
  | "password-disabled"
  | "passphrase"
  | "refused"
  | "timeout"
  | "dns"
  | "hostkey-changed"
  | "hostkey-unknown"
  | "closed"
  | "other"

/** Read the failure out of ssh's stderr. `usedPassword` tells "wrong password" from "server only takes keys". */
export function classifySshError(stderr: string, usedPassword: boolean): SshErrorKind {
  const text = stderr
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|host key for .* has changed/i.test(text)) return "hostkey-changed"
  if (/Host key verification failed|No .* host key is known|Offending/i.test(text)) return "hostkey-unknown"
  if (/Connection refused/i.test(text)) return "refused"
  if (/Could not resolve hostname|Name or service not known|nodename nor servname/i.test(text)) return "dns"
  if (/timed out|Operation timed out|No route to host|Network is unreachable/i.test(text)) return "timeout"
  if (/incorrect passphrase|bad passphrase|passphrase/i.test(text) && !/Permission denied/i.test(text)) return "passphrase"
  const denied = /Permission denied \(([^)]*)\)/i.exec(text)
  if (denied) {
    const methods = denied[1].split(",").map((m) => m.trim())
    const passwordish = methods.includes("password") || methods.includes("keyboard-interactive")
    if (usedPassword && !passwordish) return "password-disabled"
    return "auth"
  }
  if (/Permission denied/i.test(text)) return "auth"
  if (/Connection closed|Connection reset|Broken pipe|kex_exchange_identification/i.test(text)) return "closed"
  return "other"
}

const ASKPASS_UNIX = `#!/bin/sh
case "$1" in
  *assphrase*) printf '%s\\n' "$GORA_ASKPASS_PASSPHRASE";;
  *) printf '%s\\n' "$GORA_ASKPASS_PASSWORD";;
esac
`
/** Windows: PowerShell reads the value from the environment; cmd never expands it (no &, |, ^ parsing). */
const ASKPASS_WIN_CMD = `@echo off\r\npowershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0askpass.ps1"\r\n`
const ASKPASS_WIN_PS1 = `$v = $env:GORA_ASKPASS_PASSPHRASE\r\nif ($null -eq $v) { $v = $env:GORA_ASKPASS_PASSWORD }\r\n[Console]::Out.Write($v + "\`n")\r\n`

export interface OpenSshTransportOptions {
  /** A scratch directory for the askpass script (0700). */
  tmpDir: string
  home?: string
  sshBinary?: string
  spawn?: SpawnLike
  platform?: NodeJS.Platform
}

export function buildSshExecArgs(endpoint: SshEndpoint, auth: SshAuth, command: string): string[] {
  const password = auth.password !== undefined
  const args = [
    "-T",
    "-o", `BatchMode=${password || auth.passphrase !== undefined ? "no" : "yes"}`,
    "-o", "StrictHostKeyChecking=yes",
    "-o", `UserKnownHostsFile=${endpoint.knownHostsFile}`,
    "-o", `GlobalKnownHostsFile=${devNull}`,
    "-o", "ConnectTimeout=15",
    "-o", "ServerAliveInterval=15",
    "-o", "ServerAliveCountMax=4",
    "-o", "NumberOfPasswordPrompts=1",
    "-o", "LogLevel=ERROR",
  ]
  if (password) args.push("-o", "PreferredAuthentications=password,keyboard-interactive", "-o", "PubkeyAuthentication=no")
  else args.push("-o", "PasswordAuthentication=no", "-o", "KbdInteractiveAuthentication=no")
  if (auth.identityFile) args.push("-o", "IdentitiesOnly=yes", "-i", auth.identityFile)
  args.push("-p", String(endpoint.port), `${endpoint.user}@${endpoint.host}`, command)
  return args
}

const MAX_CAPTURE = 2_000_000

export class OpenSshTransport implements SshTransport {
  private readonly spawnImpl: SpawnLike
  private readonly platform: NodeJS.Platform

  constructor(private readonly options: OpenSshTransportOptions) {
    this.spawnImpl = options.spawn ?? (nodeSpawn as SpawnLike)
    this.platform = options.platform ?? process.platform
  }

  scanHostKeys(host: string, port: number): Promise<HostKeyScan> {
    return scanHostKeys(host, port, { spawn: this.options.spawn })
  }

  async exec(endpoint: SshEndpoint, auth: SshAuth, command: string, options: ExecOptions = {}): Promise<ExecOutcome> {
    const env: NodeJS.ProcessEnv = { ...sshSpawnEnv(this.options.home) }
    let askDir: string | null = null
    const needsAskpass = auth.password !== undefined || auth.passphrase !== undefined
    try {
      if (needsAskpass) {
        await mkdir(this.options.tmpDir, { recursive: true, mode: 0o700 })
        askDir = await mkdtemp(join(this.options.tmpDir, "askpass-"))
        const win = this.platform === "win32"
        const file = join(askDir, win ? "askpass.cmd" : "askpass.sh")
        await writeFile(file, win ? ASKPASS_WIN_CMD : ASKPASS_UNIX, { mode: 0o700 })
        if (win) await writeFile(join(askDir, "askpass.ps1"), ASKPASS_WIN_PS1, { mode: 0o700 })
        if (!win) await chmod(file, 0o700)
        env.SSH_ASKPASS = file
        env.SSH_ASKPASS_REQUIRE = "force"
        env.DISPLAY = env.DISPLAY || "gora:0"
        if (auth.password !== undefined) env.GORA_ASKPASS_PASSWORD = auth.password
        if (auth.passphrase !== undefined) env.GORA_ASKPASS_PASSPHRASE = auth.passphrase
      }
      return await this.run(this.options.sshBinary ?? "ssh", buildSshExecArgs(endpoint, auth, command), env, options)
    } finally {
      if (askDir) await rm(askDir, { recursive: true, force: true })
    }
  }

  private run(binary: string, args: string[], env: NodeJS.ProcessEnv, options: ExecOptions): Promise<ExecOutcome> {
    return new Promise((resolve) => {
      let stdout: Buffer = Buffer.alloc(0)
      let stderr: Buffer = Buffer.alloc(0)
      let timedOut = false
      let settled = false
      let child: ChildProcess
      let timer: ReturnType<typeof setTimeout> | null = null
      const finish = (code: number | null, spawnError?: string) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        options.signal?.removeEventListener("abort", onAbort)
        resolve({ code, stdout: stdout.toString("utf8"), stderr: stderr.toString("utf8"), timedOut, spawnError })
      }
      const onAbort = () => void terminateChild(child)
      const push = (kind: "stdout" | "stderr", chunk: Buffer | string) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        if (kind === "stdout") stdout = Buffer.concat([stdout, buf]).subarray(-MAX_CAPTURE)
        else stderr = Buffer.concat([stderr, buf]).subarray(-MAX_CAPTURE)
        options.onChunk?.(kind, buf)
      }
      try {
        const hasStdin = options.stdin !== undefined || options.stdinFile !== undefined
        child = this.spawnImpl(binary, args, { stdio: [hasStdin ? "pipe" : "ignore", "pipe", "pipe"], env, windowsHide: true })
      } catch (error) {
        finish(null, error instanceof Error ? error.message : String(error))
        return
      }
      child.stdout?.on("data", (chunk: Buffer | string) => push("stdout", chunk))
      child.stderr?.on("data", (chunk: Buffer | string) => push("stderr", chunk))
      child.once("error", (error) => finish(null, error.message))
      child.once("close", (code) => finish(code))
      if (child.stdin) {
        child.stdin.on("error", () => { /* the remote closed early; the exit code tells why */ })
        if (options.stdinFile) createReadStream(options.stdinFile).on("error", () => child.stdin?.end()).pipe(child.stdin)
        else child.stdin.end(options.stdin)
      }
      if (options.timeoutMs !== undefined) {
        timer = setTimeout(() => {
          timedOut = true
          void terminateChild(child)
        }, options.timeoutMs)
      }
      if (options.signal) {
        if (options.signal.aborted) onAbort()
        else options.signal.addEventListener("abort", onAbort, { once: true })
      }
    })
  }
}
