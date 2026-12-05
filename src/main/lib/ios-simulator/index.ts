/** The Mac's real iOS Simulator service: real processes, Gora's own scratch folder, redacted logs. Created on first use. */
import { execFile, spawn } from "node:child_process"
import { stat, statfs } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { redactSecrets } from "../../../server/mac-executor/activity-log"
import type { Run } from "./errors"
import { createFrameStreamer, type FrameStreamer } from "./frames"
import { createJxaNativeInput } from "./input"
import { createIosSimulatorService, type IosSimulatorService } from "./service"
import { createIosSetupService, type IosSetupService, type JobRun } from "./setup"

const EXTRA_PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

/** execFile with an argument list; a GUI app's PATH lacks Homebrew, which idb needs to find idb_companion. */
export const realRun: Run = (file, args, options = {}) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { encoding: "buffer", timeout: options.timeoutMs, signal: options.signal, maxBuffer: 48 * 1024 * 1024, env: { ...process.env, PATH: `${process.env.PATH ?? ""}:${EXTRA_PATH}`, ...options.env } }, (error, stdout, stderr) => {
      if (!error) return resolve({ code: 0, stdout, stderr: stderr.toString("utf8"), timedOut: false })
      const failure = error as NodeJS.ErrnoException & { killed?: boolean; signal?: string }
      if (typeof failure.code === "number") return resolve({ code: failure.code, stdout, stderr: stderr.toString("utf8"), timedOut: false })
      if (failure.killed && failure.signal === "SIGTERM") return resolve({ code: null, stdout, stderr: stderr.toString("utf8"), timedOut: true })
      reject(error)
    })
  })

/** A long program with streamed output: argument list, no shell. Its own process group, so abort and timeout end the helpers it started too (SIGTERM, then SIGKILL after 5 s). */
export const realRunJob: JobRun = (file, args, options) =>
  new Promise((resolve, reject) => {
    const child = spawn(file, args, { stdio: ["ignore", "pipe", "pipe"], detached: true, env: { ...process.env, PATH: `${process.env.PATH ?? ""}:${EXTRA_PATH}`, ...options.env } })
    let tail = "", hard: NodeJS.Timeout | undefined
    const killGroup = (signal: NodeJS.Signals) => {
      try { if (child.pid) process.kill(-child.pid, signal); else child.kill(signal) } catch { try { child.kill(signal) } catch { /* gone */ } }
    }
    const stop = () => { killGroup("SIGTERM"); hard ??= setTimeout(() => killGroup("SIGKILL"), 5000) }
    const timer = setTimeout(stop, options.timeoutMs)
    if (options.signal.aborted) stop(); else options.signal.addEventListener("abort", stop, { once: true })
    const feed = (chunk: Buffer) => {
      const parts = (tail + chunk.toString("utf8")).split(/[\r\n]+/)
      tail = parts.pop() ?? ""
      for (const line of parts) if (line.trim()) options.onLine(line)
    }
    child.stdout.on("data", feed); child.stderr.on("data", feed)
    child.once("error", (error) => { clearTimeout(timer); if (hard) clearTimeout(hard); reject(error) })
    child.once("close", (code) => {
      clearTimeout(timer); if (hard) clearTimeout(hard); options.signal.removeEventListener("abort", stop)
      if (tail.trim()) options.onLine(tail)
      resolve({ code })
    })
  })

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

let accessibilityProbe: (() => boolean) | null = null
/** The app's own Accessibility trust (Electron's isTrustedAccessibilityClient), set once by the Mac-side wiring. */
export function setIosAccessibilityProbe(probe: (() => boolean) | null): void { accessibilityProbe = probe }

let instance: { service: IosSimulatorService; frames: FrameStreamer; setup: IosSetupService } | null = null

export function getIosSimulator(userDataDir: string): { service: IosSimulatorService; frames: FrameStreamer; setup: IosSetupService } {
  if (instance) return instance
  const service = createIosSimulatorService({
    run: realRun, native: process.platform === "darwin" ? createJxaNativeInput(realRun) : null, workDir: join(userDataDir, "ios-simulator"),
    now: Date.now, sleep, redact: redactSecrets,
  })
  const setup = createIosSetupService({
    run: realRun, runJob: realRunJob, native: process.platform === "darwin" ? createJxaNativeInput(realRun) : null, now: Date.now, redact: redactSecrets,
    accessibility: () => accessibilityProbe?.() ?? null,
    exists: (path) => stat(path).then(() => true, () => false),
    freeBytes: () => statfs(homedir()).then((s) => s.bavail * s.bsize, () => null),
  })
  instance = { service, frames: createFrameStreamer({ service, now: Date.now, sleep }), setup }
  return instance
}

/** The app is quitting: a running download or install ends with it (its process group is killed). */
export function stopIosSetupForQuit(): void { instance?.setup.stop() }

export function resetIosSimulatorForTests(): void { instance?.frames.stopAll(); instance?.setup.stop(); instance = null }
export { createIosSimulatorService, createFrameStreamer, createIosSetupService }
export type { IosSimulatorService, FrameStreamer, IosSetupService }
