/**
 * One Blender process in background mode, driven over stdin/stdout by the
 * bridge script (bridge-py.ts). The process stays alive between calls (loading
 * Blender and the .blend once instead of per call), is niced, serialises its
 * calls, and is killed on a timeout, an abort or after an idle period. The
 * scene is saved to disk after every mutating call, so a killed or crashed
 * process loses at most the call in flight: the next call restarts it from the
 * saved file.
 */
import { spawn, type ChildProcess } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { setPriority } from "node:os"
import { dirname, join } from "node:path"
import type { BlenderRuntime } from "./config"
import { BRIDGE_PY, JOB_PY } from "./bridge-py"
import { acquireSceneLock } from "./lock"
import { acquireSlot, alive, type SlotLease } from "./slots"

export const pidAlive = alive

/** Ops that change the scene: they hold the cross-process scene lock (lock.ts) so no session's change is lost. */
export const MUTATING_OPS: ReadonlySet<string> = new Set(["exec", "create_primitive", "add_light", "set_material", "delete_objects", "set_camera", "frame_objects", "import_model", "reset", "save"])
const SCENE_LOCK_WAIT_MS = 30_000

export const BRIDGE_SENTINEL = "\u001eGORA "
const LOG_LINES = 80

export class BlenderTimeoutError extends Error {}
export class BlenderAbortError extends Error {}

export interface RpcReply {
  ok: boolean
  data?: any
  diff?: any
  saved?: boolean
  note?: string | null
  error?: string
}

/** Write a bridge script under a content-hash name (versions never clash) and return its path. */
export function writeBridgeScript(runtime: BlenderRuntime, kind: "bridge" | "job"): string {
  const source = kind === "bridge" ? BRIDGE_PY : JOB_PY
  const hash = createHash("sha256").update(source).digest("hex").slice(0, 12)
  const file = join(runtime.bridgeDir, `${kind}-${hash}.py`)
  if (!existsSync(file)) {
    mkdirSync(runtime.bridgeDir, { recursive: true, mode: 0o700 })
    writeFileSync(file, source, { mode: 0o600 })
  }
  return file
}

/**
 * How Blender is started: through `sh`, which first turns core dumps off (a crashing Blender would otherwise leave a
 * multi-hundred-MB `core` file in the project folder) and then becomes Blender (`exec`).
 */
export function blenderCommand(binary: string, args: string[]): { command: string; args: string[] } {
  if (process.platform === "win32") return { command: binary, args }
  return { command: "/bin/sh", args: ["-c", 'ulimit -c 0 2>/dev/null; exec "$0" "$@"', binary, ...args] }
}

/**
 * A render job's Blender: like blenderCommand, but the shell stays as its
 * supervisor. It runs Blender niced, kills it when `capSeconds` have passed or
 * when `ownerPid` (the runner, or the MCP process) is gone, so a killed
 * supervisor never leaves a render running unattended.
 */
const JOB_WRAPPER = [
  "ulimit -c 0 2>/dev/null",
  'cap=$1; owner=$2; shift 2',
  'if command -v nice >/dev/null 2>&1; then nice -n 10 "$@" & else "$@" & fi',
  "child=$!",
  'end=$(( $(date +%s) + cap ))',
  'while kill -0 "$child" 2>/dev/null; do',
  '  if ! kill -0 "$owner" 2>/dev/null || [ "$(date +%s)" -ge "$end" ]; then kill -9 "$child" 2>/dev/null; break; fi',
  "  sleep 1",
  "done",
  'wait "$child"',
].join("\n")

export function jobCommand(binary: string, args: string[], capSeconds: number, ownerPid: number): { command: string; args: string[] } {
  if (process.platform === "win32") return { command: binary, args }
  return { command: "/bin/sh", args: ["-c", JOB_WRAPPER, "gora-blender-job", String(Math.round(capSeconds)), String(ownerPid), binary, ...args] }
}

/** Kill a detached child and everything in its process group (the shell wrapper and Blender). */
export function killGroup(pid: number, signal: NodeJS.Signals = "SIGKILL"): void {
  try {
    process.kill(-pid, signal)
    return
  } catch {
    // Not a group leader (or gone): try the process itself.
  }
  try {
    process.kill(pid, signal)
  } catch {
    // Already gone.
  }
}

/** Blender's temp folders (`blender_*`) of killed sessions: the scratch folder is swept of anything older than `maxAgeMs`. */
export function tempDirFor(runtime: BlenderRuntime): string {
  return join(dirname(runtime.bridgeDir), "tmp")
}
export function sweepTemp(runtime: BlenderRuntime, maxAgeMs = 6 * 3_600_000): void {
  const dir = tempDirFor(runtime)
  try {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      if (Date.now() - statSync(full).mtimeMs > maxAgeMs) rmSync(full, { recursive: true, force: true })
    }
  } catch {
    // No scratch folder yet, or it is not ours to clean: nothing to do.
  }
}

/** The environment of a Blender child: no inherited secrets, just what it needs. */
export function blenderEnv(runtime: BlenderRuntime, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: process.env.HOME ?? runtime.userDir,
    LANG: "C.UTF-8",
    BLENDER_USER_RESOURCES: runtime.userDir,
    // Blender's own temp folders go here, where a killed session's leftovers are swept (sweepTemp).
    TMPDIR: ensureTempDir(runtime),
    GORA_BLENDER_THREADS: String(runtime.threads),
    ...extra,
  }
  if (runtime.libDir) env.LD_LIBRARY_PATH = [runtime.libDir, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":")
  return env
}

function ensureTempDir(runtime: BlenderRuntime): string {
  const dir = tempDirFor(runtime)
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
  } catch {
    return process.env.TMPDIR ?? "/tmp"
  }
  return dir
}

export function lowerPriority(child: ChildProcess, niceness = 10): void {
  try {
    if (child.pid) setPriority(child.pid, niceness)
  } catch {
    // Not permitted or already gone: the process just runs at normal priority.
  }
}

export class BlenderProcess {
  readonly runtime: BlenderRuntime
  readonly scenePath: string
  #child: ChildProcess | null = null
  #ready: Promise<void> | null = null
  #buffer = ""
  #log: string[] = []
  #pending = new Map<number, { resolve: (reply: RpcReply) => void; reject: (error: Error) => void }>()
  #nextId = 1
  #chain: Promise<unknown> = Promise.resolve()
  #idle: NodeJS.Timeout | null = null
  #starts = 0
  #lease: SlotLease | null = null
  lastUsed = Date.now()

  constructor(runtime: BlenderRuntime, scenePath: string) {
    this.runtime = runtime
    this.scenePath = scenePath
  }

  get running(): boolean { return this.#child !== null }
  get starts(): number { return this.#starts }
  get pid(): number | undefined { return this.#child?.pid }
  recentOutput(): string { return this.#log.join("\n") }

  #handleLine(line: string): void {
    if (!line.startsWith(BRIDGE_SENTINEL)) {
      if (line.trim()) {
        this.#log.push(line)
        if (this.#log.length > LOG_LINES) this.#log.shift()
      }
      return
    }
    let message: any
    try {
      message = JSON.parse(line.slice(BRIDGE_SENTINEL.length))
    } catch {
      return
    }
    if (message.ready) {
      this.#readyResolve?.()
      return
    }
    const pending = this.#pending.get(message.id)
    if (pending) {
      this.#pending.delete(message.id)
      pending.resolve(message as RpcReply)
    }
  }
  #readyResolve: (() => void) | null = null
  #readyReject: ((error: Error) => void) | null = null

  #spawn(): Promise<void> {
    this.#starts += 1
    mkdirSync(dirname(this.scenePath), { recursive: true })
    const script = writeBridgeScript(this.runtime, "bridge")
    const args = ["-b", "--factory-startup", "-noaudio", "--threads", String(this.runtime.threads)]
    if (existsSync(this.scenePath)) args.push(this.scenePath)
    args.push("--python", script)
    const command = blenderCommand(this.runtime.binary, args)
    const child = spawn(command.command, command.args, {
      cwd: dirname(this.scenePath),
      env: blenderEnv(this.runtime, { GORA_BLENDER_SCENE: this.scenePath }),
      stdio: ["pipe", "pipe", "pipe"],
    })
    this.#child = child
    this.#buffer = ""
    this.#log = []
    lowerPriority(child)
    const ready = new Promise<void>((resolve, reject) => {
      this.#readyResolve = resolve
      this.#readyReject = reject
    })
    const startTimer = setTimeout(() => {
      this.#readyReject?.(new BlenderTimeoutError(`Blender did not start within ${this.runtime.startTimeoutMs / 1000}s. ${this.recentOutput()}`))
      this.kill()
    }, this.runtime.startTimeoutMs)
    ready.finally(() => clearTimeout(startTimer)).catch(() => undefined)
    child.stdout!.setEncoding("utf8")
    child.stdout!.on("data", (chunk: string) => {
      this.#buffer += chunk
      let index: number
      while ((index = this.#buffer.indexOf("\n")) >= 0) {
        const line = this.#buffer.slice(0, index)
        this.#buffer = this.#buffer.slice(index + 1)
        this.#handleLine(line)
      }
    })
    child.stderr!.setEncoding("utf8")
    child.stderr!.on("data", (chunk: string) => {
      for (const line of chunk.split("\n")) if (line.trim()) this.#handleLine(line)
    })
    child.stdin!.on("error", () => undefined)
    child.on("error", (error) => this.#onExit(child, `failed to start: ${error.message}`))
    child.on("exit", (code, signal) => this.#onExit(child, `exited (${signal ?? code})`))
    return ready
  }

  #onExit(child: ChildProcess, reason: string): void {
    if (this.#child !== child) return
    this.#child = null
    this.#ready = null
    this.#lease?.release()
    this.#lease = null
    if (this.#idle) clearTimeout(this.#idle)
    const error = new Error(`Blender ${reason}.${this.recentOutput() ? ` Last output:\n${this.recentOutput()}` : ""}`)
    this.#readyReject?.(error)
    for (const pending of this.#pending.values()) pending.reject(error)
    this.#pending.clear()
  }

  /** A machine-wide slot first (all sessions share a few live Blenders), then the process. */
  async #launch(): Promise<void> {
    this.#lease = await acquireSlot({
      dir: this.runtime.slotsDir, max: this.runtime.maxLiveProcesses ?? 6, timeoutMs: this.runtime.slotWaitMs ?? 10_000,
      prefix: "proc", what: "Blender sessions",
    })
    try {
      await this.#spawn()
    } catch (error) {
      if (!this.#child) { this.#lease?.release(); this.#lease = null }
      throw error
    }
  }

  async #ensureStarted(): Promise<void> {
    if (!this.#child) this.#ready = this.#launch()
    await this.#ready
  }

  /** Kill the process now (timeout, abort, shutdown). The next call starts a fresh one. */
  kill(): void {
    const child = this.#child
    if (!child) return
    try {
      child.kill("SIGKILL")
    } catch {
      // Already gone.
    }
    this.#onExit(child, "was stopped")
  }

  /** Ask Blender to quit, then make sure it is gone. */
  async shutdown(): Promise<void> {
    const child = this.#child
    if (!child) return
    try {
      child.stdin!.write(`${JSON.stringify({ id: 0, op: "quit" })}\n`)
    } catch {
      // Falls through to the kill.
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => { this.kill(); resolve() }, 2000)
      child.once("exit", () => { clearTimeout(timer); resolve() })
    })
  }

  #armIdle(): void {
    if (this.#idle) clearTimeout(this.#idle)
    this.#idle = setTimeout(() => { void this.shutdown() }, this.runtime.idleMs)
    this.#idle.unref?.()
  }

  /** One call; calls on a process run one at a time, in order. */
  call(op: string, params: Record<string, unknown>, options: { timeoutMs: number; signal?: AbortSignal }): Promise<RpcReply> {
    const run = async (): Promise<RpcReply> => {
      if (options.signal?.aborted) throw new BlenderAbortError("Cancelled before it started.")
      if (this.#idle) clearTimeout(this.#idle)
      this.lastUsed = Date.now()
      let unlock: (() => void) | null = null
      try {
        if (MUTATING_OPS.has(op)) unlock = await acquireSceneLock({ dir: this.runtime.slotsDir, scenePath: this.scenePath, timeoutMs: SCENE_LOCK_WAIT_MS, signal: options.signal })
        await this.#ensureStarted()
        const child = this.#child
        if (!child) throw new Error("Blender is not running.")
        const id = this.#nextId++
        return await new Promise<RpcReply>((resolve, reject) => {
          const timer = setTimeout(() => {
            this.#pending.delete(id)
            this.kill()
            reject(new BlenderTimeoutError(`"${op}" ran longer than ${Math.round(options.timeoutMs / 1000)}s: Blender was stopped. The scene is back at its last saved state.`))
          }, options.timeoutMs)
          const onAbort = () => {
            clearTimeout(timer)
            this.#pending.delete(id)
            this.kill()
            reject(new BlenderAbortError(`"${op}" was cancelled: Blender was stopped. The scene is back at its last saved state.`))
          }
          options.signal?.addEventListener("abort", onAbort, { once: true })
          this.#pending.set(id, {
            resolve: (reply) => { clearTimeout(timer); options.signal?.removeEventListener("abort", onAbort); resolve(reply) },
            reject: (error) => { clearTimeout(timer); options.signal?.removeEventListener("abort", onAbort); reject(error) },
          })
          child.stdin!.write(`${JSON.stringify({ id, op, params })}\n`)
        })
      } finally {
        unlock?.()
        if (this.#child) this.#armIdle()
      }
    }
    const result = this.#chain.then(run, run)
    this.#chain = result.catch(() => undefined)
    return result
  }
}

/** At most `max` live processes (one per scene); the least recently used idle one makes room. */
export class ProcessPool {
  readonly #processes = new Map<string, BlenderProcess>()
  constructor(readonly runtime: BlenderRuntime, readonly max = 2) {}

  get(scenePath: string): BlenderProcess {
    let process = this.#processes.get(scenePath)
    if (!process) {
      const live = [...this.#processes.values()].filter((item) => item.running).sort((a, b) => a.lastUsed - b.lastUsed)
      while (live.length >= this.max) void live.shift()!.shutdown()
      process = new BlenderProcess(this.runtime, scenePath)
      this.#processes.set(scenePath, process)
    }
    return process
  }

  list(): BlenderProcess[] { return [...this.#processes.values()] }

  async closeAll(): Promise<void> {
    await Promise.all([...this.#processes.values()].map((process) => process.shutdown()))
  }

  killAll(): void {
    for (const process of this.#processes.values()) process.kill()
  }
}
