/**
 * `ios.setup` on this Mac: detect and install what the iPhone preview needs (Xcode, the iOS runtime, a simulator, idb, the Accessibility
 * permission). Everything runs through injected dependencies, so the tests drive it with fake xcodebuild/simctl/brew output and no Mac.
 * Nothing builds a shell command: every call is a fixed program with a fixed argument list; the only filled-in values are a simulator
 * name and two identifiers that were checked by regex and against what simctl listed.
 */
import {
  IOS_BREW_INSTALL_COMMAND, IOS_IDLE_JOB, IOS_SELECT_XCODE_COMMAND, IOS_SETUP_LOG_LINES, IOS_XCODE_STORE_URL, IOS_ACCESSIBILITY_URL, iosSetupArgsSchema,
  type IosDeviceTypeInfo, type IosSetupArgs, type IosSetupErrorCode, type IosSetupJob, type IosSetupJobKind, type IosSetupOutcome, type IosSetupState,
} from "../../../shared/executor-protocol"
import type { Run } from "./errors"
import { findIdb, type NativeInput } from "./input"
import { parseSimctlList, simctlMessage } from "./simctl"

const XCRUN = "/usr/bin/xcrun"
const XCODE_APP = "/Applications/Xcode.app"
const OPEN = "/usr/bin/open"
const BREW_PATHS = ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"]
const COMPANION_PATHS = ["/opt/homebrew/bin/idb_companion", "/usr/local/bin/idb_companion"]
const PIP_PATHS = ["/usr/bin/pip3", "/opt/homebrew/bin/pip3", "/usr/local/bin/pip3"]
const RUNTIME_JOB_TIMEOUT_MS = 3 * 60 * 60_000
const IDB_JOB_TIMEOUT_MS = 45 * 60_000
const PGREP = "/usr/bin/pgrep"
const PKILL = "/usr/bin/pkill"
/** A download Gora no longer owns (the app crashed or was force-quit while xcodebuild kept going). */
const ORPHAN_PATTERN = "xcodebuild -downloadPlatform"
const FIRST_LAUNCH_LOG = /first.?launch|license|licence/i
const PEP668_LOG = /externally.managed/i

type Json = Record<string, unknown>
const obj = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {})
const str = (value: unknown): string => (typeof value === "string" ? value : "")

export interface JobRunOptions { signal: AbortSignal; timeoutMs: number; env?: Record<string, string>; onLine(line: string): void }
/** Runs a long program and reports every output line (split on \n and \r: xcodebuild redraws its progress with \r). */
export type JobRun = (file: string, args: string[], options: JobRunOptions) => Promise<{ code: number | null }>

export interface IosSetupDeps {
  run: Run
  runJob: JobRun
  native: NativeInput | null
  /** Gora's own Accessibility trust (Electron's systemPreferences); the JXA probe only answers for the osascript process, so it is the fallback. */
  accessibility?(): boolean | null
  exists(path: string): Promise<boolean>
  /** Free bytes on the volume that holds the simulators, or null. */
  freeBytes(): Promise<number | null>
  now(): number
  redact?(text: string): string
  platform?: NodeJS.Platform
}
export interface IosSetupService {
  exec(args: IosSetupArgs | unknown): Promise<IosSetupOutcome>
  /** Stops a running job (the app is quitting). */
  stop(): void
}

const UNIT: Record<string, number> = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 }
const toBytes = (value: string, unit: string): number | null => {
  const n = Number(value.replace(",", "."))
  const factor = UNIT[unit.toUpperCase().replace("I", "")]
  return Number.isFinite(n) && factor ? Math.round(n * factor) : null
}

/** One line of `xcodebuild -downloadPlatform iOS`: "Downloading iOS 18.2 Simulator (22C150): 25.0% (1.01 GB of 7.74 GB)". */
export function parseDownloadProgress(line: string): { percent: number; bytes?: number; total?: number } | null {
  const pct = /(\d{1,3}(?:[.,]\d+)?)\s*%/.exec(line)
  if (!pct) return null
  const percent = Number(pct[1]!.replace(",", "."))
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return null
  const sizes = /\(\s*([\d.,]+)\s*([KMGT]i?B|B)\s+of\s+([\d.,]+)\s*([KMGT]i?B|B)\s*\)/i.exec(line)
  const bytes = sizes ? toBytes(sizes[1]!, sizes[2]!) : null
  const total = sizes ? toBytes(sizes[3]!, sizes[4]!) : null
  return { percent, ...(bytes !== null ? { bytes } : {}), ...(total !== null ? { total } : {}) }
}

/** The step label of a non-progress line ("Installing iOS 18.2 Simulator..."), or null. */
export function parseDownloadStage(line: string): string | null {
  const text = line.trim()
  return /^(finding|downloading|installing|preparing|verifying|extracting|mounting|downloaded|finished)\b/i.test(text) ? text.slice(0, 100) : null
}

/** Newest iPhone device types first (simctl lists them oldest to newest). */
export function parseDeviceTypes(root: unknown): IosDeviceTypeInfo[] {
  const list = Array.isArray(obj(root).devicetypes) ? (obj(root).devicetypes as unknown[]) : []
  const types: IosDeviceTypeInfo[] = []
  for (const raw of list) {
    const d = obj(raw)
    const identifier = str(d.identifier), name = str(d.name)
    if (!/SimDeviceType\.iPhone/i.test(identifier) || !name) continue
    types.push({ identifier, name })
  }
  return types.reverse()
}

/** `simctl runtime list -j` is { "<uuid>": { platformIdentifier, sizeBytes, ... } }: the iOS runtimes' size, null when none is reported. */
export function parseRuntimeBytes(text: string): number | null {
  let root: Json
  try { root = obj(JSON.parse(text)) } catch { return null }
  let total = 0, any = false
  for (const raw of Object.values(root)) {
    const r = obj(raw)
    if (!/iphonesimulator|ios/i.test(str(r.platformIdentifier) || str(r.runtimeIdentifier))) continue
    if (typeof r.sizeBytes === "number" && Number.isFinite(r.sizeBytes) && r.sizeBytes >= 0) { total += r.sizeBytes; any = true }
  }
  return any ? total : null
}

export function createIosSetupService(deps: IosSetupDeps): IosSetupService {
  const { run } = deps
  const platform = deps.platform ?? process.platform
  const redact = deps.redact ?? ((text: string) => text)
  let job: IosSetupJob = { ...IOS_IDLE_JOB }
  let controller: AbortController | null = null
  /** A failed download whose log asked for the licence or the first launch: the Xcode row says so even when the checks cannot. */
  let firstLaunchHint = false

  const fail = (code: IosSetupErrorCode, message?: string, data?: IosSetupState): IosSetupOutcome => ({ ok: false, code, ...(message ? { message } : {}), ...(data ? { data } : {}) })
  const firstExisting = async (paths: string[]): Promise<string | null> => { for (const p of paths) if (await deps.exists(p)) return p; return null }
  const clean = (line: string) => redact(line).replace(/\/Users\/[^/\s]+/g, "~").slice(0, 300)

  async function xcodeState(): Promise<IosSetupState["xcode"]> {
    const appInstalled = await deps.exists(XCODE_APP)
    const dir = await run("/usr/bin/xcode-select", ["-p"], { timeoutMs: 8000 }).catch(() => null)
    const developerDir = dir?.code === 0 ? dir.stdout.toString("utf8").trim() : ""
    const base = { appInstalled, ...(developerDir ? { developerDir } : {}) }
    // Command Line Tools alone (/Library/Developer/CommandLineTools) have no simulator: only a selected Xcode.app counts.
    if (!/\.app\/Contents\/Developer\/?$/.test(developerDir)) return { state: appInstalled ? "select" : "missing", ...base }
    const version = await run("/usr/bin/xcodebuild", ["-version"], { timeoutMs: 20_000 }).catch(() => null)
    if (version?.code === 0) {
      // `xcodebuild -version` succeeds while the first-launch components (and with them the runtime download) are still pending.
      const launch = await run("/usr/bin/xcodebuild", ["-checkFirstLaunchStatus"], { timeoutMs: 20_000 }).catch(() => null)
      const pending = launch && !launch.timedOut ? launch.code !== 0 : firstLaunchHint
      if (!pending) firstLaunchHint = false
      else return { state: "license", ...base }
      const first = version.stdout.toString("utf8").split("\n")[0]?.trim()
      return { state: "ok", ...base, ...(first ? { version: first } : {}) }
    }
    return { state: "license", ...base }
  }

  async function probe(): Promise<IosSetupState> {
    const xcode = await xcodeState()
    let runtimes: IosSetupState["runtimes"] = [], devices: IosSetupState["devices"] = [], deviceTypes: IosDeviceTypeInfo[] = [], runtimeBytes: number | null = null
    if (xcode.state === "ok") {
      const listed = await run(XCRUN, ["simctl", "list", "-j"], { timeoutMs: 30_000 }).catch(() => null)
      if (listed?.code === 0) {
        try {
          const text = listed.stdout.toString("utf8")
          const parsed = parseSimctlList(text)
          runtimes = parsed.runtimes; devices = parsed.devices; deviceTypes = parseDeviceTypes(JSON.parse(text))
        } catch { /* unreadable list: show nothing rather than guess */ }
      }
      const sized = await run(XCRUN, ["simctl", "runtime", "list", "-j"], { timeoutMs: 30_000 }).catch(() => null)
      if (sized?.code === 0) runtimeBytes = parseRuntimeBytes(sized.stdout.toString("utf8"))
    }
    const brewPath = await firstExisting(BREW_PATHS)
    const companion = (await firstExisting(COMPANION_PATHS)) !== null
    const client = (await findIdb(run).catch(() => null)) !== null
    let accessibility: boolean | null = null
    try { accessibility = deps.accessibility?.() ?? null } catch { accessibility = null }
    if (accessibility === null && deps.native) accessibility = await deps.native.trusted().then((v) => v === true).catch(() => null)
    const shownJob: IosSetupJob = !running() && controller === null && (await orphanRunning())
      ? { ...IOS_IDLE_JOB, kind: "runtime", phase: "running", stepLabel: ORPHAN_PATTERN, startedAt: null } : { ...job, lines: [...job.lines] }
    return {
      xcode, runtimes, runtimeBytes, deviceTypes, devices, brew: { present: brewPath !== null }, idb: { companion, client }, accessibility,
      freeBytes: await deps.freeBytes().catch(() => null), job: shownJob,
      commands: { selectXcode: IOS_SELECT_XCODE_COMMAND, brewInstall: IOS_BREW_INSTALL_COMMAND },
    }
  }

  const running = () => job.phase === "running"
  /** Running, or cancelled but the process is still dying: no new job may start until it has ended. */
  const busy = () => running() || controller !== null
  const orphanRunning = async () => (await run(PGREP, ["-f", ORPHAN_PATTERN], { timeoutMs: 4000 }).catch(() => null))?.code === 0

  /** Starts one job in the background; the panel polls `probe` (which carries the job) for progress. Every write is bound to this job's controller, so a job that was cancelled can never touch the next one. */
  function begin(kind: IosSetupJobKind, steps: Array<{ label: string; file: string; args: string[]; env?: Record<string, string> }>, timeoutMs: number): void {
    const ctl = new AbortController()
    controller = ctl
    const mine = () => controller === ctl
    const update = (patch: (current: IosSetupJob) => IosSetupJob) => { if (mine()) job = patch(job) }
    job = { ...IOS_IDLE_JOB, kind, phase: "running", steps: kind === "idb" ? steps.length : 0, step: kind === "idb" ? 1 : 0, startedAt: deps.now() }
    void (async () => {
      try {
        const runStep = (step: { label: string; file: string; args: string[]; env?: Record<string, string> }) => deps.runJob(step.file, step.args, {
          signal: ctl.signal, timeoutMs, ...(step.env ? { env: step.env } : {}),
          onLine: (line) => {
            if (!mine()) return
            const text = clean(line.trim())
            if (text) update((j) => ({ ...j, lines: [...j.lines, text].slice(-IOS_SETUP_LOG_LINES) }))
            if (kind !== "runtime") return
            const progress = parseDownloadProgress(line)
            if (progress) update((j) => ({ ...j, percent: progress.percent, bytes: progress.bytes ?? j.bytes, total: progress.total ?? j.total }))
            const stage = progress ? null : parseDownloadStage(line)
            if (stage) update((j) => ({ ...j, stepLabel: stage }))
          },
        })
        for (const [index, step] of steps.entries()) {
          if (kind === "idb") update((j) => ({ ...j, step: index + 1, stepLabel: step.label, percent: null }))
          let result = await runStep(step)
          // A Homebrew-managed Python refuses `pip install --user` (PEP 668): retry once, for the user site only.
          if (!ctl.signal.aborted && result.code !== 0 && kind === "idb" && step.file.endsWith("pip3") && job.lines.some((l) => PEP668_LOG.test(l))) {
            update((j) => ({ ...j, stepLabel: `${step.label} --break-system-packages` }))
            result = await runStep({ ...step, args: [...step.args, "--break-system-packages"] })
          }
          if (ctl.signal.aborted) { update((j) => ({ ...j, phase: "cancelled", finishedAt: deps.now() })); return }
          if (result.code !== 0) {
            const last = [...job.lines].reverse().find((l) => !/^\s*$/.test(l)) ?? ""
            if (kind === "runtime" && job.lines.some((l) => FIRST_LAUNCH_LOG.test(l))) firstLaunchHint = true
            update((j) => ({ ...j, phase: "failed", finishedAt: deps.now(), error: simctlMessage(last) || `${step.label} stopped with code ${result.code ?? "?"}.` }))
            return
          }
        }
        update((j) => ({ ...j, phase: "done", percent: kind === "runtime" ? 100 : j.percent, finishedAt: deps.now(), error: null }))
      } catch (error) {
        update((j) => ctl.signal.aborted
          ? { ...j, phase: "cancelled", finishedAt: deps.now() }
          : { ...j, phase: "failed", finishedAt: deps.now(), error: (error instanceof Error ? error.message : "The job did not start.").slice(0, 200) })
      } finally {
        if (controller === ctl) controller = null
      }
    })()
  }

  async function perform(args: IosSetupArgs): Promise<IosSetupOutcome> {
    if (platform !== "darwin") return fail("NOT_MAC", "The iPhone preview needs a Mac.")
    switch (args.action) {
      case "probe": return { ok: true, data: await probe() }
      case "openXcodeStore": {
        const result = await run(OPEN, [IOS_XCODE_STORE_URL], { timeoutMs: 10_000 }).catch(() => null)
        return result?.code === 0 ? { ok: true, data: await probe() } : fail("FAILED", "The App Store did not open.")
      }
      case "openAccessibility": {
        const result = await run(OPEN, [IOS_ACCESSIBILITY_URL], { timeoutMs: 10_000 }).catch(() => null)
        return result?.code === 0 ? { ok: true, data: await probe() } : fail("FAILED", "System Settings did not open.")
      }
      case "startRuntimeDownload": {
        if (busy() || (await orphanRunning())) return fail("BUSY", "Another download is running.", await probe())
        const xcode = await xcodeState()
        if (xcode.state !== "ok") return fail("NEEDS_XCODE", undefined, await probe())
        begin("runtime", [{ label: "xcodebuild -downloadPlatform iOS", file: "/usr/bin/xcodebuild", args: ["-downloadPlatform", "iOS"] }], RUNTIME_JOB_TIMEOUT_MS)
        return { ok: true, data: await probe() }
      }
      case "startIdbInstall": {
        if (busy() || (await orphanRunning())) return fail("BUSY", "Another install is running.", await probe())
        const brew = await firstExisting(BREW_PATHS)
        if (!brew) return fail("NO_BREW", undefined, await probe())
        const pip = await firstExisting(PIP_PATHS)
        if (!pip) return fail("FAILED", "pip3 was not found (install the Command Line Tools).", await probe())
        // A tool installer never waits for a question: no prompts, no auto-update of unrelated packages.
        const env = { NONINTERACTIVE: "1", HOMEBREW_NO_AUTO_UPDATE: "1", HOMEBREW_NO_ANALYTICS: "1", HOMEBREW_NO_INSTALL_CLEANUP: "1" }
        begin("idb", [
          { label: "brew install idb-companion", file: brew, args: ["install", "facebook/fb/idb-companion"], env },
          { label: "pip3 install --user fb-idb", file: pip, args: ["install", "--user", "fb-idb"], env: { PIP_DISABLE_PIP_VERSION_CHECK: "1" } },
        ], IDB_JOB_TIMEOUT_MS)
        return { ok: true, data: await probe() }
      }
      case "cancelJob": {
        if (running() && controller) {
          // The loop writes the terminal state once the process has ended; the panel shows it at once.
          controller.abort()
          job = { ...job, phase: "cancelled", finishedAt: deps.now() }
          return { ok: true, data: await probe() }
        }
        if (controller === null && (await orphanRunning())) {
          await run(PKILL, ["-TERM", "-f", ORPHAN_PATTERN], { timeoutMs: 4000 }).catch(() => null)
          return { ok: true, data: await probe() }
        }
        return fail("NO_JOB", undefined, await probe())
      }
      case "createDevice": {
        const xcode = await xcodeState()
        if (xcode.state !== "ok") return fail("NEEDS_XCODE", undefined, await probe())
        const listed = await run(XCRUN, ["simctl", "list", "-j"], { timeoutMs: 30_000 }).catch(() => null)
        if (listed?.code !== 0) return fail("FAILED", "simctl did not list its devices.")
        let parsed: ReturnType<typeof parseSimctlList>, types: IosDeviceTypeInfo[]
        try { const text = listed.stdout.toString("utf8"); parsed = parseSimctlList(text); types = parseDeviceTypes(JSON.parse(text)) } catch { return fail("FAILED", "simctl list returned something unreadable.") }
        const runtime = parsed.runtimes.find((r) => r.identifier === args.runtime && r.available)
        if (!runtime) return fail("NEEDS_RUNTIME", undefined, await probe())
        const type = types.find((t) => t.identifier === args.deviceType)
        if (!type) return fail("NO_SUCH_TYPE")
        const taken = new Set(parsed.devices.map((d) => d.name))
        const base = args.name ?? `${type.name} (Gora)`
        let name = base
        for (let n = 2; taken.has(name) && n < 50; n++) name = `${base} ${n}`
        const created = await run(XCRUN, ["simctl", "create", name, type.identifier, runtime.identifier], { timeoutMs: 60_000 }).catch(() => null)
        if (!created || created.code !== 0) return fail("FAILED", simctlMessage(created?.stderr ?? "") || "simctl create failed.")
        return { ok: true, data: await probe() }
      }
    }
  }

  return {
    async exec(raw) {
      const parsed = iosSetupArgsSchema.safeParse(raw)
      if (!parsed.success) return fail("BAD_INPUT", parsed.error.issues[0]?.message?.slice(0, 160))
      try { return await perform(parsed.data) } catch (error) { return fail("FAILED", error instanceof Error ? error.message.slice(0, 160) : undefined) }
    },
    stop() { controller?.abort() },
  }
}
