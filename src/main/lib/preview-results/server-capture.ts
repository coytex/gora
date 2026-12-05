/**
 * «Было/Стало» pictures and the agents' own screenshots taken ON THE SERVER with the headless Chromium it already has
 * (the one the `screenshot` tool uses), so the owner's Mac does no picture work (2026-11-29: the desktop's hidden
 * windows, one job after another for up to 25 chats, froze the Mac app).
 *
 * - Sites are reached by their own loopback ports (the preview runner's dev servers run here), no proxy.
 * - The format is the one the desktop produced (`shots` as base64 PNG per `before|after-desktop|phone`, `regions`
 *   from the same diff), so cards render unchanged.
 * - One capture at a time (src/main/lib/preview-results/capture-limiter.ts), a time limit per capture, at most
 *   RESULT_JOBS_PER_WINDOW chat jobs per 10 minutes, and the owner's switch (`results.autoShots`) turns the automatic
 *   ones off.
 * - `serverCaptureAvailable()` is what tells a desktop it need not capture: only a server whose Chromium really starts says yes.
 */
import { spawn } from "node:child_process"
import { eq } from "drizzle-orm"
import { SHOT_MAX_HEIGHT, SHOT_MIN_HEIGHT, type ResultJob } from "../../../shared/preview-results"
import { captureDetailed, findBrowser, type BrowserInstall } from "../chat-files/screenshot-tool"
import { chats, getDatabase } from "../db"
import { getPreviewRunner } from "../preview-runner"
import { chatRunnerKey, chatVersionTarget, seedChatRecipe } from "../preview-version"
import { CaptureCancelled, CaptureLimiter, CaptureRateLimited, type CaptureCap } from "./capture-limiter"
import { autoShotsOn, writeAutoShots } from "./apply-state"
import { decodePngBitmap } from "./png-bitmap"
import { installServerAgentSnap, type AgentSnapOutcome } from "./agent-snaps"
import { readPidBudget } from "../agent-processes/proc"
import { pendingJobs, saveCapture } from "./index"
import { snapPair, type SnapFn, type SnapPairResult } from "../preview-host/snapper"

// ── Knobs ───────────────────────────────────────────────────────────────────

/** Chat jobs (four pictures each) per window: a flood of finished chats is spread over time. */
export const RESULT_JOBS_PER_WINDOW = 12
export const AGENT_SNAPS_PER_WINDOW = 60
export const CAP_WINDOW_MS = 10 * 60_000
/** One picture: load, settle, shoot. */
export const SHOT_TIMEOUT_MS = 40_000
/** The four pictures of a job. */
export const JOB_TIMEOUT_MS = 150_000
const AGENT_SHOT_TIMEOUT_MS = 20_000
/** The ACP proxy cuts a tool call at 30 s; a picture that has not started within this is answered «busy». */
const AGENT_QUEUE_WAIT_MS = 12_000
const AGENT_SITE_WAIT_MS = 15_000
const SITE_WAIT_MS = 150_000
const WORKER_TICK_MS = 45_000
const WORKER_FIRST_DELAY_MS = 60_000
const MAX_ATTEMPTS = 2
const RESULT_CAP: CaptureCap = { key: "results", max: RESULT_JOBS_PER_WINDOW, windowMs: CAP_WINDOW_MS }
const AGENT_CAP: CaptureCap = { key: "agent", max: AGENT_SNAPS_PER_WINDOW, windowMs: CAP_WINDOW_MS }

/** Above this share of the container's pid budget nothing new is started for pictures (each browser and dev server holds pids). */
export const PID_SHARE_CEILING = 0.85
export function pidsTight(share: number | null = readPidBudget()?.share ?? null): boolean {
  return share !== null && share >= PID_SHARE_CEILING
}

const limiter = new CaptureLimiter()

// ── The owner's switch ──────────────────────────────────────────────────────

export { autoShotsOn }

export function setAutoShots(on: boolean): boolean {
  writeAutoShots(on)
  if (!on) cancelServerCaptures()
  return on
}

// ── The browser ─────────────────────────────────────────────────────────────

export interface BrowserProbe {
  find(): BrowserInstall | null
  /** Does it start (shared libraries present)? */
  starts(browser: BrowserInstall): Promise<boolean>
}

function startsForReal(browser: BrowserInstall): Promise<boolean> {
  return new Promise((resolve) => {
    const libs = browser.libraryPaths.join(":")
    let done = false
    const finish = (ok: boolean) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(ok)
    }
    const child = spawn(browser.executable, ["--version"], { stdio: "ignore", env: { ...process.env, ...(libs ? { LD_LIBRARY_PATH: [libs, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":") } : {}) } })
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL") } catch { /* gone */ }
      finish(false)
    }, 10_000)
    child.on("error", () => finish(false))
    child.on("exit", (code) => finish(code === 0))
  })
}

let probeDeps: BrowserProbe = { find: () => findBrowser(), starts: startsForReal }
let probed: { at: number; browser: BrowserInstall | null } | null = null
const PROBE_OK_MS = 10 * 60_000
const PROBE_FAIL_MS = 2 * 60_000

/** The server's Chromium when it really starts, else null. Cached (a good answer 10 minutes, a bad one 2). */
export async function serverBrowser(now = Date.now()): Promise<BrowserInstall | null> {
  if (process.env.GORA_SERVER_CAPTURE === "0") return null
  if (probed && now - probed.at < (probed.browser ? PROBE_OK_MS : PROBE_FAIL_MS)) return probed.browser
  let browser: BrowserInstall | null = null
  try {
    const found = probeDeps.find()
    browser = found && (await probeDeps.starts(found)) ? found : null
  } catch {
    browser = null
  }
  probed = { at: now, browser }
  return browser
}

let workerRunning = false

/** True only on a server whose capture worker runs and whose Chromium starts: a desktop then takes no pictures itself. */
export async function serverCaptureAvailable(): Promise<boolean> {
  return workerRunning && (await serverBrowser()) !== null
}

// ── Taking the pictures ─────────────────────────────────────────────────────

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"])

function loopbackOnly(hostname: string): Promise<boolean> {
  return Promise.resolve(LOOPBACK_HOSTS.has(hostname.replace(/^\[|\]$/g, "").toLowerCase()))
}

export function snapFnFor(browser: BrowserInstall, signal: AbortSignal): SnapFn {
  return async (url, width) => {
    const { png, title } = await captureDetailed(
      { target: { kind: "url", url }, width, height: 900, fullPage: true, minHeight: SHOT_MIN_HEIGHT, maxHeight: SHOT_MAX_HEIGHT, allowFile: () => false, isAllowedUrlHost: loopbackOnly, timeoutMs: SHOT_TIMEOUT_MS, signal },
      browser,
    )
    const bitmap = decodePngBitmap(png)
    if (!bitmap) throw new Error("unreadable picture")
    return { png, bitmap, title }
  }
}

const yieldToLoop = () => new Promise<void>((resolve) => setImmediate(resolve))

// ── Reaching the sites ──────────────────────────────────────────────────────

export interface SiteDeps {
  status(key: string, options: { viewing: boolean; viewerId: string }): Promise<{ phase: string; url: string | null; trusted: boolean }>
  start(key: string): Promise<unknown>
  release(key: string, viewerId: string): void
  /** The runner key of a chat's site: its own copy, or the project's main one. */
  keyFor(chatId: string, main: boolean): string | null
  sleep(ms: number): Promise<void>
  now(): number
}

function defaultSites(): SiteDeps {
  return {
    status: (key, options) => getPreviewRunner().status(key, options),
    start: async (key) => {
      await seedChatRecipe(key)
      await getPreviewRunner().start(key, { trust: true, locale: "ru" })
    },
    release: (key, viewerId) => getPreviewRunner().releaseViewer(key, viewerId),
    keyFor: (chatId, main) => {
      const row = getDatabase().select({ projectId: chats.projectId }).from(chats).where(eq(chats.id, chatId)).get()
      if (!row) return null
      if (main) return row.projectId
      return chatVersionTarget(chatId)?.worktreePath ? chatRunnerKey(chatId) : row.projectId
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: Date.now,
  }
}

export interface SiteHold {
  /** `http://localhost:<port>/` of the running site. */
  url: string
  release(): void
}

/**
 * The address of a chat's site (its own copy, or the main one), starting it when the project is trusted. The site is
 * held (counts as «someone is looking») until `release()`, so it does not idle out between the start and the picture.
 */
export async function holdSite(chatId: string, main: boolean, waitMs: number, deps: SiteDeps = defaultSites()): Promise<SiteHold | null> {
  const key = deps.keyFor(chatId, main)
  if (!key) return null
  const viewerId = `cap-${Math.random().toString(36).slice(2, 10)}`
  const release = () => {
    try { deps.release(key, viewerId) } catch { /* the runner is gone */ }
  }
  const deadline = deps.now() + waitMs
  let started = false
  try {
    while (deps.now() < deadline) {
      const status = await deps.status(key, { viewing: true, viewerId })
      if (status.phase === "running" && status.url) {
        const front = new URL(status.url)
        front.pathname = "/"
        front.search = ""
        return { url: front.toString(), release }
      }
      if (status.phase === "failed" || status.phase === "nothing") break
      if ((status.phase === "idle" || status.phase === "stopped") && !started) {
        // A project that was never allowed to run its own code is not started behind the owner's back
        if (!status.trusted) break
        started = true
        await deps.start(key)
      }
      await deps.sleep(1_500)
    }
  } catch {
    // The project's previews are all in use (the cap): the pictures wait for the next try
  }
  release()
  return null
}

// ── «Было/Стало» ────────────────────────────────────────────────────────────

function defaultPair(urls: { before: string; after: string }, browser: BrowserInstall, signal: AbortSignal): Promise<SnapPairResult> {
  return snapPair(urls, snapFnFor(browser, signal), { yieldToLoop })
}

export type JobOutcome = "ok" | "failed" | "cancelled" | "deferred"

export interface JobDeps {
  browser(): Promise<BrowserInstall | null>
  sites: SiteDeps
  save: typeof saveCapture
  limiter: CaptureLimiter
  /** The container is close to its pid limit: no new site or browser now (default: the cgroup's numbers). */
  pidsTight?(): boolean
  /** The four pictures (tests replace the browser). */
  pair?(urls: { before: string; after: string }, browser: BrowserInstall, signal: AbortSignal): Promise<SnapPairResult>
}

function defaultJobDeps(): JobDeps {
  return { browser: () => serverBrowser(), sites: defaultSites(), save: saveCapture, limiter }
}

/** Take the four pictures of one job and store them as the chat's card. `deferred`: nothing was tried (no browser, the budget is full). */
export async function captureResultJob(job: ResultJob, deps: JobDeps = defaultJobDeps()): Promise<JobOutcome> {
  const browser = await deps.browser()
  if (!browser) return "deferred"
  if (!deps.limiter.check(RESULT_CAP).ok) return "deferred"
  if ((deps.pidsTight ?? pidsTight)()) return "deferred"
  const holds: SiteHold[] = []
  try {
    const after = await holdSite(job.chatId, false, SITE_WAIT_MS, deps.sites)
    if (after) holds.push(after)
    const before = after ? await holdSite(job.chatId, true, SITE_WAIT_MS, deps.sites) : null
    if (before) holds.push(before)
    if (!after || !before) return "failed"
    const shots = await deps.limiter.run((signal) => (deps.pair ?? defaultPair)({ before: before.url, after: after.url }, browser, signal), { timeoutMs: JOB_TIMEOUT_MS, cap: RESULT_CAP })
    const saved = await deps.save({ chatId: job.chatId, fingerprint: job.fingerprint, mainHead: job.mainHead, cardId: job.cardId, failed: false, shots: Object.fromEntries(Object.entries(shots.shots).map(([name, data]) => [name, Buffer.from(data as string, "base64")])), regions: shots.regions })
    return saved.ok || saved.reason === "stale" ? "ok" : "failed"
  } catch (error) {
    if (error instanceof CaptureCancelled) return "cancelled"
    if (error instanceof CaptureRateLimited) return "deferred"
    return "failed"
  } finally {
    for (const hold of holds) hold.release()
  }
}

// ── The worker ──────────────────────────────────────────────────────────────

export interface WorkerDeps {
  jobs(): Promise<ResultJob[]>
  capture(job: ResultJob): Promise<JobOutcome>
  markFailed(job: ResultJob): Promise<unknown>
  enabled(): boolean
  browser(): Promise<BrowserInstall | null>
  limiter: CaptureLimiter
  pidsTight?(): boolean
  now(): number
}

/** One look at the list: at most one job is taken. Returns what was done (for tests and the log). */
export function createResultWorker(deps: WorkerDeps) {
  const attempts = new Map<string, number>()
  const done = new Map<string, number>()
  let running = false
  const keyOf = (job: ResultJob) => `${job.chatId}:${job.fingerprint}:${job.mainHead}`
  return {
    async pass(): Promise<{ took: ResultJob | null; outcome: JobOutcome | "off" | "busy" | "idle" }> {
      if (running || deps.limiter.busy) return { took: null, outcome: "busy" }
      if (!deps.enabled()) return { took: null, outcome: "off" }
      running = true
      try {
        if (!(await deps.browser())) return { took: null, outcome: "deferred" }
        if (!deps.limiter.check(RESULT_CAP).ok || (deps.pidsTight ?? pidsTight)()) return { took: null, outcome: "deferred" }
        const jobs = await deps.jobs()
        // What was just saved may still be in the list for a moment: the next scan drops it
        const job = jobs.find((item) => deps.now() - (done.get(keyOf(item)) ?? 0) > 30_000)
        if (!job) return { took: null, outcome: "idle" }
        const key = keyOf(job)
        const outcome = await deps.capture(job)
        if (outcome === "ok") done.set(key, deps.now())
        else if (outcome === "failed") {
          const count = (attempts.get(key) ?? 0) + 1
          attempts.set(key, count)
          // Twice is enough: the card then says the pictures could not be taken, instead of trying for ever
          if (count >= MAX_ATTEMPTS) {
            await deps.markFailed(job).catch(() => undefined)
            done.set(key, deps.now())
          }
        }
        return { took: job, outcome }
      } finally {
        running = false
      }
    },
  }
}

let timer: ReturnType<typeof setInterval> | null = null
let firstTimer: ReturnType<typeof setTimeout> | null = null

/** Server only (src/server/main.ts): take the pictures of finished chats by itself, and answer the agents' screenshots here. */
export function startServerResultCapture(): void {
  if (workerRunning) return
  workerRunning = true
  const worker = createResultWorker({
    jobs: () => pendingJobs(),
    capture: (job) => captureResultJob(job),
    markFailed: (job) => saveCapture({ chatId: job.chatId, fingerprint: job.fingerprint, mainHead: job.mainHead, cardId: job.cardId, failed: true, shots: {}, regions: {} }),
    enabled: autoShotsOn,
    browser: () => serverBrowser(),
    limiter,
    now: Date.now,
  })
  const tick = () => void worker.pass().catch((error) => console.warn("[result-capture] pass failed:", error instanceof Error ? error.message : error))
  installServerAgentSnap(serverAgentSnap)
  firstTimer = setTimeout(tick, WORKER_FIRST_DELAY_MS)
  firstTimer.unref?.()
  timer = setInterval(tick, WORKER_TICK_MS)
  timer.unref?.()
  void serverBrowser().then((browser) => console.log(`[result-capture] server pictures ${browser ? "on" : "off (no working Chromium)"}`))
}

export function stopServerResultCapture(): void {
  workerRunning = false
  if (timer) clearInterval(timer)
  if (firstTimer) clearTimeout(firstTimer)
  timer = null
  firstTimer = null
  cancelServerCaptures()
}

/** The running capture is stopped and the waiting ones dropped (the switch turned off, shutdown). */
export function cancelServerCaptures(): void {
  limiter.abortAll()
}

// ── The agents' own screenshots ─────────────────────────────────────────────

/** `screenshot` / `preview_open` for the chat's own version, or a localhost address: null when this server cannot (the owner's window then tries). */
export async function serverAgentSnap(input: { chatId: string; path: string; url: string | null; width: number }, deps: JobDeps & { agentSiteWaitMs?: number } = { ...defaultJobDeps() }): Promise<AgentSnapOutcome | null> {
  const browser = await deps.browser()
  if (!browser) return null
  if ((deps.pidsTight ?? pidsTight)()) return { ok: false, code: "failed", message: "the server is close to its process limit, try again in a minute" }
  let hold: SiteHold | null = null
  try {
    let logical = input.url
    if (!logical) {
      // The agent waits about 25 s: a site that is still starting answers "starting" and keeps starting for the next call
      hold = await holdSite(input.chatId, false, deps.agentSiteWaitMs ?? AGENT_SITE_WAIT_MS, deps.sites)
      if (!hold) return { ok: false, code: "starting" }
      logical = new URL(input.path, hold.url).toString()
    }
    try {
      const parsed = new URL(logical)
      if (parsed.protocol !== "http:" || !(await loopbackOnly(parsed.hostname))) return { ok: false, code: "failed", message: "not a local address" }
    } catch {
      return { ok: false, code: "failed", message: "not a valid address" }
    }
    const address = logical
    const image = await deps.limiter.run((signal) => snapFnFor(browser, signal)(address, input.width), { timeoutMs: AGENT_SHOT_TIMEOUT_MS, cap: AGENT_CAP, priority: true, queueTimeoutMs: AGENT_QUEUE_WAIT_MS })
    return { ok: true, png: image.png, title: image.title ?? "", url: address }
  } catch (error) {
    if (error instanceof CaptureRateLimited) return { ok: false, code: "failed", message: `too many screenshots just now, try again in ${Math.ceil(error.retryInMs / 1000)} s` }
    if (error instanceof Error && error.name === "CaptureTimedOut") return { ok: false, code: "timeout" }
    return { ok: false, code: "failed", message: error instanceof Error ? error.message.slice(0, 200) : undefined }
  } finally {
    hold?.release()
  }
}

/** For tests. */
export function resetServerCaptureForTests(overrides: { probe?: BrowserProbe } = {}): void {
  stopServerResultCapture()
  probed = null
  probeDeps = overrides.probe ?? { find: () => findBrowser(), starts: startsForReal }
}
