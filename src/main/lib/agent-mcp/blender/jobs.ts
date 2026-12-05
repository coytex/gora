/**
 * render_final jobs: a separate, niced Blender process per job (so the
 * interactive scene process is never blocked), started on a snapshot of the
 * scene, under a render slot, with a hard time cap. A job's record lives in
 * `<project>/blender/jobs/<id>.json`.
 *
 * Agent engines that start one `query()` per turn (Claude) stop the MCP server
 * when the turn ends, so a job must not belong to it: `start` hands the job to
 * a detached runner (this same bundle started with `--run-job <id>`, see
 * main.ts) that waits for a slot, supervises Blender, writes the record and
 * outlives the MCP process. Any later MCP process (another turn, another chat)
 * reads the record and sees the true status; a record whose runner is gone is
 * reported as failed. Without a runner command (tests, in-process use) the job
 * runs inside this process and `killAll` stops it.
 *
 * Blender itself is started through a small shell wrapper (process.ts,
 * `jobCommand`) that disables core dumps, applies the time cap and kills
 * Blender when its runner disappears, so a SIGKILLed runner leaves no orphan.
 */
import { spawn } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { BlenderRuntime } from "./config"
import { blenderEnv, jobCommand, killGroup, pidAlive, writeBridgeScript } from "./process"
import { acquireSlot, type SlotLease } from "./slots"

export const FINAL_LIMITS = {
  maxSamples: 2048,
  maxDimension: 4096,
  maxFrames: 300,
  defaultSeconds: 900,
  maxSeconds: 3600,
} as const

export interface FinalRenderSpec {
  samples: number
  width: number
  height: number
  format: "PNG" | "JPEG" | "OPEN_EXR"
  denoise: boolean
  transparent: boolean
  camera?: string
  animation: boolean
  frameStart: number
  frameEnd: number
  frame?: number
  maxSeconds: number
}

export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled" | "timeout"

export interface JobRecord {
  id: string
  scene: string
  status: JobStatus
  createdAt: number
  startedAt?: number
  finishedAt?: number
  spec: FinalRenderSpec
  outDir: string
  files: string[]
  progress: number
  frame?: number
  frames: number
  sample?: string
  error?: string
  /** The Blender process (leader of its own process group). */
  pid?: number
  /** The process supervising the job; the job is over if it is gone while the record still says queued/running. */
  runnerPid?: number
}

/** Check a render request against the caps; returns the normalised spec or throws. */
export function normaliseFinalSpec(input: Partial<FinalRenderSpec> & { frameCount?: number }): FinalRenderSpec {
  const samples = Math.round(input.samples ?? 128)
  const width = Math.round(input.width ?? 1920)
  const height = Math.round(input.height ?? 1080)
  if (!(samples >= 1 && samples <= FINAL_LIMITS.maxSamples)) throw new RangeError(`samples must be 1..${FINAL_LIMITS.maxSamples}`)
  if (!(width >= 16 && width <= FINAL_LIMITS.maxDimension && height >= 16 && height <= FINAL_LIMITS.maxDimension)) throw new RangeError(`width and height must be 16..${FINAL_LIMITS.maxDimension}`)
  const animation = Boolean(input.animation)
  const frameStart = Math.round(input.frameStart ?? 1)
  const frameEnd = Math.round(input.frameEnd ?? frameStart)
  if (animation && !(frameEnd >= frameStart && frameEnd - frameStart + 1 <= FINAL_LIMITS.maxFrames)) throw new RangeError(`animation needs frameEnd >= frameStart and at most ${FINAL_LIMITS.maxFrames} frames`)
  const maxSeconds = Math.round(input.maxSeconds ?? FINAL_LIMITS.defaultSeconds)
  if (!(maxSeconds >= 10 && maxSeconds <= FINAL_LIMITS.maxSeconds)) throw new RangeError(`max_seconds must be 10..${FINAL_LIMITS.maxSeconds}`)
  return {
    samples, width, height, animation, frameStart, frameEnd, maxSeconds,
    format: input.format ?? "PNG",
    denoise: input.denoise ?? true,
    transparent: input.transparent ?? false,
    ...(input.camera ? { camera: input.camera } : {}),
    ...(input.frame !== undefined ? { frame: input.frame } : {}),
  }
}

const FRAME_LINE = /Fra:(\d+).*?Sample (\d+)\/(\d+)/

/** Progress 0..1 and the current frame/sample from one Blender log line. */
export function parseProgress(line: string, spec: Pick<FinalRenderSpec, "animation" | "frameStart" | "frameEnd">): { progress: number; frame: number; sample: string } | null {
  const match = FRAME_LINE.exec(line)
  if (!match) return null
  const frame = Number(match[1])
  const done = Number(match[2])
  const total = Math.max(1, Number(match[3]))
  const frames = spec.animation ? spec.frameEnd - spec.frameStart + 1 : 1
  const index = spec.animation ? Math.max(0, frame - spec.frameStart) : 0
  return { progress: Math.min(1, (index + done / total) / frames), frame, sample: `${done}/${total}` }
}


export function jobsDir(runtime: BlenderRuntime): string { return join(runtime.blenderDir, "jobs") }
const recordPath = (runtime: BlenderRuntime, id: string) => join(jobsDir(runtime), `${id}.json`)
const logPath = (runtime: BlenderRuntime, id: string) => join(jobsDir(runtime), `${id}.log`)
const validId = (id: string) => /^[a-z0-9-]{6,40}$/.test(id)
/** A freshly started runner has not yet reported its pid. */
const RUNNER_GRACE_MS = 15_000

function readRaw(runtime: BlenderRuntime, id: string): JobRecord | null {
  if (!validId(id)) return null
  try {
    return JSON.parse(readFileSync(recordPath(runtime, id), "utf8")) as JobRecord
  } catch {
    return null
  }
}

function writeRaw(runtime: BlenderRuntime, record: JobRecord): void {
  const file = recordPath(runtime, record.id)
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(record, null, 2))
  renameSync(tmp, file)
}

/** Merge `patch` into the stored record; a cancel written by another process (cancel_job) is never overwritten. */
function patchRecord(runtime: BlenderRuntime, record: JobRecord, patch: Partial<JobRecord>): void {
  Object.assign(record, patch)
  if (readRaw(runtime, record.id)?.status === "cancelled") record.status = "cancelled"
  writeRaw(runtime, record)
}

/**
 * Run one queued job to its end in this process: wait for a render slot, run
 * Blender on the snapshot, keep the record up to date. Used by the detached
 * runner and by the in-process mode.
 */
export async function runJob(runtime: BlenderRuntime, id: string, hooks: { onChild?: (pid: number | undefined) => void } = {}): Promise<void> {
  const record = readRaw(runtime, id)
  if (!record || record.status !== "queued") return
  const update = (patch: Partial<JobRecord>) => patchRecord(runtime, record, patch)
  const snapshot = join(record.outDir, "scene.blend")
  const abort = new AbortController()
  let lease: SlotLease | null = null
  let childPid: number | undefined
  let watch: NodeJS.Timeout | undefined
  let cap: NodeJS.Timeout | undefined
  try {
    update({ runnerPid: process.pid })
    // Another process cancels by writing the record; notice it within a second, queued or running.
    watch = setInterval(() => {
      if (readRaw(runtime, id)?.status === "cancelled") {
        abort.abort()
        if (childPid) killGroup(childPid)
      }
    }, 1000)
    lease = await acquireSlot({ dir: runtime.slotsDir, max: runtime.maxConcurrentRenders, timeoutMs: record.spec.maxSeconds * 1000, signal: abort.signal })
    if (readRaw(runtime, id)?.status === "cancelled") { record.status = "cancelled"; return }
    const script = writeBridgeScript(runtime, "job")
    const spec = { ...record.spec, out_dir: join(record.outDir, "frames") }
    const command = jobCommand(runtime.binary, ["-b", "--factory-startup", "-noaudio", "--threads", String(runtime.threads), snapshot, "--python", script], record.spec.maxSeconds + 10, process.pid)
    const child = spawn(command.command, command.args, {
      cwd: record.outDir,
      detached: true,
      env: blenderEnv(runtime, {
        GORA_BLENDER_SCENE: snapshot,
        GORA_BLENDER_JOB: JSON.stringify({
          samples: spec.samples, width: spec.width, height: spec.height, format: spec.format, denoise: spec.denoise,
          transparent: spec.transparent, camera: spec.camera, animation: spec.animation, frame_start: spec.frameStart,
          frame_end: spec.frameEnd, frame: spec.frame, out_dir: spec.out_dir,
        }),
      }),
      stdio: ["ignore", "pipe", "pipe"],
    })
    childPid = child.pid
    hooks.onChild?.(childPid)
    update({ status: "running", startedAt: Date.now(), pid: child.pid })
    const log: string[] = []
    let lastWrite = 0
    const onData = (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split(/\r?\n/)) {
        if (!line) continue
        log.push(line)
        const progress = parseProgress(line, record.spec)
        if (progress && Date.now() - lastWrite > 1000) {
          lastWrite = Date.now()
          update({ progress: progress.progress, frame: progress.frame, sample: progress.sample })
        }
      }
      if (log.length > 400) log.splice(0, log.length - 400)
      try { writeFileSync(logPath(runtime, id), log.join("\n")) } catch { /* the log is best effort */ }
    }
    child.stdout!.on("data", onData)
    child.stderr!.on("data", onData)
    cap = setTimeout(() => {
      update({ status: "timeout", error: `Stopped after the ${record.spec.maxSeconds}s cap.` })
      if (childPid) killGroup(childPid)
    }, record.spec.maxSeconds * 1000)
    await new Promise<void>((resolve) => {
      child.on("error", (error) => { update({ status: "failed", error: error.message }); resolve() })
      child.on("exit", () => resolve())
    })
    const frames = join(record.outDir, "frames")
    const files = existsSync(frames) ? readdirSync(frames).filter((name) => /\.(png|jpe?g|exr)$/i.test(name)).sort().map((name) => join(frames, name)) : []
    if ((record.status as JobStatus) === "running") {
      const ok = files.length > 0 && log.some((line) => line.includes("GORA_JOB_DONE"))
      update({ status: ok ? "done" : "failed", progress: ok ? 1 : record.progress, files, error: ok ? undefined : `Blender ended without a result. ${log.slice(-6).join(" | ")}` })
    } else {
      update({ files })
    }
  } catch (error) {
    update({ status: readRaw(runtime, id)?.status === "cancelled" ? "cancelled" : "failed", error: (error as Error).message })
  } finally {
    if (watch) clearInterval(watch)
    if (cap) clearTimeout(cap)
    lease?.release()
    update({ finishedAt: Date.now() })
  }
}

export class JobManager {
  /** In-process mode only: the jobs this process runs and the Blender children to stop at session end. */
  readonly #local = new Map<string, number | undefined>()

  constructor(
    readonly runtime: BlenderRuntime,
    /** The command that starts the detached runner (`<command> <args...> --run-job <id>`); without it jobs run in this process. */
    readonly runner?: { command: string; args: string[] },
  ) {}

  get jobsDir(): string { return jobsDir(this.runtime) }

  read(id: string): JobRecord | null {
    const record = readRaw(this.runtime, id)
    if (!record) return null
    if (record.status === "running" || record.status === "queued") {
      const alive = record.runnerPid ? pidAlive(record.runnerPid) : Date.now() - record.createdAt < RUNNER_GRACE_MS
      if (!alive) return { ...record, status: "failed", error: record.error ?? "The render process stopped before it finished (the machine or its service restarted?)." }
    }
    return record
  }

  list(): JobRecord[] {
    if (!existsSync(this.jobsDir)) return []
    return readdirSync(this.jobsDir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => this.read(name.slice(0, -5)))
      .filter((record): record is JobRecord => record !== null)
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  tail(id: string, lines: number): string {
    try {
      return readFileSync(logPath(this.runtime, id), "utf8").split("\n").filter(Boolean).slice(-lines).join("\n")
    } catch {
      return ""
    }
  }

  /** Snapshot the scene, queue the job and return at once; the render runs in the background, beyond this process. */
  start(sceneName: string, scenePath: string, spec: FinalRenderSpec): JobRecord {
    if (!existsSync(scenePath)) throw new Error(`Scene "${sceneName}" does not exist yet: create something in it first.`)
    mkdirSync(this.jobsDir, { recursive: true })
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    const outDir = join(this.runtime.blenderDir, "renders", id)
    mkdirSync(outDir, { recursive: true })
    copyFileSync(scenePath, join(outDir, "scene.blend"))
    const record: JobRecord = {
      id, scene: sceneName, status: "queued", createdAt: Date.now(), spec, outDir, files: [], progress: 0,
      frames: spec.animation ? spec.frameEnd - spec.frameStart + 1 : 1,
    }
    if (!this.runner) {
      record.runnerPid = process.pid
      writeRaw(this.runtime, record)
      this.#local.set(id, undefined)
      void runJob(this.runtime, id, { onChild: (pid) => this.#local.set(id, pid) }).finally(() => this.#local.delete(id))
      return record
    }
    writeRaw(this.runtime, record)
    const env: NodeJS.ProcessEnv = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (key.startsWith("GORA_BLENDER_") || ["PATH", "HOME", "LANG", "TMPDIR", "LD_LIBRARY_PATH", "ELECTRON_RUN_AS_NODE"].includes(key)) env[key] = value
    }
    const child = spawn(this.runner.command, [...this.runner.args, "--run-job", id], { cwd: this.runtime.projectDir, env, detached: true, stdio: "ignore" })
    child.on("error", (error) => {
      try { patchRecord(this.runtime, record, { status: "failed", error: `Could not start the render runner: ${error.message}`, finishedAt: Date.now() }) } catch { /* the record is gone */ }
    })
    child.unref()
    record.runnerPid = child.pid
    try { patchRecord(this.runtime, record, { runnerPid: child.pid }) } catch { /* the runner writes its own pid too */ }
    return record
  }

  cancel(id: string): JobRecord | null {
    const record = this.read(id)
    if (!record) return null
    if (record.status !== "queued" && record.status !== "running") return record
    // The runner (any process) sees the written status within a second and stops Blender; kill it now as well.
    const cancelled: JobRecord = { ...record, status: "cancelled" }
    writeRaw(this.runtime, cancelled)
    if (record.pid) killGroup(record.pid)
    return cancelled
  }

  /** Session end: stop only what runs inside this process; detached jobs carry on by design. */
  killAll(): void {
    for (const pid of this.#local.values()) if (pid) killGroup(pid)
  }

  /** Delete render outputs / job records older than `olderThanMs` (never a running job). */
  prune(olderThanMs: number): string[] {
    const removed: string[] = []
    for (const record of this.list()) {
      if (record.status === "running" || record.status === "queued") continue
      if (Date.now() - (record.finishedAt ?? record.createdAt) < olderThanMs) continue
      for (const path of [record.outDir, recordPath(this.runtime, record.id), logPath(this.runtime, record.id)]) {
        if (existsSync(path)) { rmSync(path, { recursive: true, force: true }); removed.push(path) }
      }
    }
    return removed
  }
}

export function fileSize(path: string): number {
  try { return statSync(path).size } catch { return 0 }
}
