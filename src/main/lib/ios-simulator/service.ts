/**
 * The iOS Simulator on this Mac: the one implementation behind both the executor's `ios.exec` operation (an agent on the server, with the
 * owner's grant) and the Preview panel's local calls (the owner at their own Mac). Everything runs through injected dependencies, so the
 * tests drive it with fake simctl output and no Mac. Nothing here builds a shell command: every call is a program plus an argument list.
 */
import { appendFile, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import {
  bundleIdSchema, EXECUTOR_IOS_PROTOCOL, IOS_BUILD_MAX_BYTES, IOS_ERROR_HINTS, IOS_LOG_MAX_LINES, iosExecArgsSchema,
  type IosDeviceInfo, type IosExecArgs, type IosExecOutcome, type IosToolStatus,
} from "../../../shared/executor-protocol"
import { IosError, type Run, type RunResult } from "./errors"
import { createInputDriver, detectInput, type DetectedInput, type InputDriver, type NativeInput } from "./input"
import { frameHash, isOpenableUrl, logPredicate, parseLaunchPid, parseSimctlList, pngSize, pointScale, simctlMessage, tailLog } from "./simctl"

export interface IosSimulatorDeps {
  run: Run
  native: NativeInput | null
  /** Scratch space owned by Gora (inbox for uploaded builds, screenshots). Created on demand. */
  workDir: string
  now(): number
  sleep(ms: number): Promise<void>
  /** Takes secrets out of log lines. */
  redact?(text: string): string
  platform?: NodeJS.Platform
  /** Tests: skip the idb probe cache. */
  inputOverride?: DetectedInput
}

const XCRUN = "/usr/bin/xcrun"
/** One entry of `unzip -Z -l`: mode string, version, host, size, text flag, compressed size, method, date, time, name. */
const ZIP_ROW = /^([-dlcbpsD?])[-rwxsStTlL]{9}\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\d+\s+\S+\s+\S+\s+\S+\s+\S.*$/
const SIM_TIMEOUT_MS = 30_000
const BOOT_TIMEOUT_MS = 150_000
const INSTALL_TIMEOUT_MS = 180_000
const METRICS_TTL_MS = 20_000
const BOOTED_TTL_MS = 4000
/** Unpacked builds are bounded, uploads are swept, the inbox has a ceiling: nothing an agent sends can fill the Mac's disk. */
export const UNZIPPED_MAX_BYTES = 600 * 1024 ** 2
export const ZIP_MAX_ENTRIES = 50_000
export const INBOX_MAX_FILES = 6
export const INBOX_MAX_BYTES = 700 * 1024 ** 2
export const INBOX_MAX_AGE_MS = 10 * 60_000
const SIMULATOR_BUNDLE = "com.apple.iphonesimulator"

type Data = Record<string, unknown>

export interface IosSimulatorService {
  /** `scope` (the grant or run id) prefixes the uploaded file names: a build uploaded under one scope cannot be installed under another. */
  exec(args: IosExecArgs, signal?: AbortSignal, scope?: string): Promise<IosExecOutcome>
  status(): Promise<IosToolStatus & Data>
  /** For the panel's frame stream: one frame, or `{ changed: false }` when it is the same as `ifNot`. */
  frame(udid: string, ifNot?: string): Promise<{ changed: false; hash: string } | { changed: true; hash: string; png: Buffer; width: number; height: number }>
}

export function createIosSimulatorService(deps: IosSimulatorDeps): IosSimulatorService {
  const { run, sleep } = deps
  const redact = deps.redact ?? ((text: string) => text)
  const platform = deps.platform ?? process.platform
  const inbox = join(deps.workDir, "inbox")
  const scratch = join(deps.workDir, "tmp")
  let toolCache: { at: number; value: IosToolStatus } | null = null
  let driverCache: InputDriver | null = null
  const metrics = new Map<string, { at: number; width: number; height: number; scale: number }>()
  const lastBundle = new Map<string, string>()
  const bootedSeen = new Map<string, number>()

  const simctl = async (args: string[], options: { timeoutMs?: number; signal?: AbortSignal; collectOnTimeout?: boolean } = {}): Promise<RunResult> => {
    let result: RunResult
    try {
      result = await run(XCRUN, ["simctl", ...args], { timeoutMs: SIM_TIMEOUT_MS, ...options })
    } catch (error) {
      if (options.signal?.aborted) throw new IosError("IOS_FAILED", "Cancelled.")
      throw new IosError("SIMCTL_FAILED", error instanceof Error ? error.message.slice(0, 160) : "simctl did not start")
    }
    if (result.timedOut && !options.collectOnTimeout) throw new IosError("IOS_TIMEOUT")
    return result
  }
  const must = async (args: string[], options?: Parameters<typeof simctl>[1]): Promise<RunResult> => {
    const result = await simctl(args, options)
    if (result.code !== 0 && !(result.timedOut && options?.collectOnTimeout)) throw new IosError("SIMCTL_FAILED", simctlMessage(result.stderr) || `simctl ${args[0]} failed`)
    return result
  }

  async function tools(force = false): Promise<IosToolStatus> {
    if (!force && toolCache && deps.now() - toolCache.at < 15_000) return toolCache.value
    const base = { protocol: EXECUTOR_IOS_PROTOCOL, idb: false, inputPath: "none" as const, runtimes: 0 }
    let value: IosToolStatus
    if (platform !== "darwin") value = { ...base, xcode: { ok: false }, simctl: false, problem: "NO_XCODE" }
    else {
      // `xcode-select -p` never opens the installer dialog (a bare `xcrun` can); only then ask xcrun for simctl.
      const dir = await run("/usr/bin/xcode-select", ["-p"], { timeoutMs: 8000 }).catch(() => null)
      const developerDir = dir?.code === 0 ? dir.stdout.toString("utf8").trim() : ""
      const found = developerDir ? await run(XCRUN, ["--find", "simctl"], { timeoutMs: 10_000 }).catch(() => null) : null
      if (!developerDir || found?.code !== 0) value = { ...base, xcode: { ok: false, ...(developerDir ? { developerDir } : {}) }, simctl: false, problem: "NO_XCODE" }
      else {
        const version = await run("/usr/bin/xcodebuild", ["-version"], { timeoutMs: 15_000 }).then((r) => (r.code === 0 ? r.stdout.toString("utf8").split("\n")[0]?.trim() : undefined)).catch(() => undefined)
        const listed = await simctl(["list", "-j", "runtimes"]).then((r) => (r.code === 0 ? parseSimctlList(r.stdout.toString("utf8")).runtimes.filter((x) => x.available).length : 0)).catch(() => 0)
        const input = deps.inputOverride ?? (await detectInput(run, deps.native))
        value = {
          ...base, xcode: { ok: true, developerDir, ...(version ? { version } : {}) }, simctl: true, idb: input.path === "idb", inputPath: input.path, runtimes: listed,
          ...(listed === 0 ? { problem: "NO_RUNTIME" as const } : {}),
        }
        driverCache = createInputDriver(input, { run, native: deps.native, sleep })
      }
    }
    toolCache = { at: deps.now(), value }
    return value
  }
  /** Fails with NO_XCODE / NO_RUNTIME before anything else is tried. */
  async function ready(): Promise<IosToolStatus> {
    const status = await tools()
    if (status.problem) throw new IosError(status.problem)
    return status
  }
  const driver = async (): Promise<InputDriver> => {
    await ready()
    if (!driverCache) driverCache = createInputDriver(deps.inputOverride ?? (await detectInput(run, deps.native)), { run, native: deps.native, sleep })
    return driverCache
  }

  async function list(): Promise<{ runtimes: ReturnType<typeof parseSimctlList>["runtimes"]; devices: IosDeviceInfo[] }> {
    await ready()
    const result = await must(["list", "-j"])
    let parsed: ReturnType<typeof parseSimctlList>
    try { parsed = parseSimctlList(result.stdout.toString("utf8")) } catch { throw new IosError("SIMCTL_FAILED", "simctl list returned something unreadable") }
    return parsed
  }
  async function device(udid: string): Promise<IosDeviceInfo> {
    const found = (await list()).devices.find((d) => d.udid === udid)
    if (!found || !found.available) throw new IosError("NO_DEVICE")
    return found
  }
  async function booted(udid: string): Promise<IosDeviceInfo> {
    await ready()
    const found = (await list()).devices.find((d) => d.udid === udid)
    if (!found || !found.available) throw new IosError("NO_DEVICE")
    if (found.state !== "Booted") throw new IosError("NOT_BOOTED")
    return found
  }

  async function shot(udid: string, signal?: AbortSignal): Promise<{ png: Buffer; width: number; height: number }> {
    await mkdir(scratch, { recursive: true })
    const dir = await mkdtemp(join(scratch, "shot-"))
    const file = join(dir, "screen.png")
    try {
      const result = await simctl(["io", udid, "screenshot", "--type=png", file], { signal })
      if (result.code !== 0) {
        const message = simctlMessage(result.stderr)
        throw new IosError(/not booted|unable to lookup in current state: shutdown/i.test(result.stderr) ? "NOT_BOOTED" : "SIMCTL_FAILED", message || "screenshot failed")
      }
      const png = await readFile(file)
      const size = pngSize(png)
      if (!size) throw new IosError("SIMCTL_FAILED", "The Simulator returned a screenshot that is not a PNG.")
      return { png, ...size }
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  }
  /** The screen in screenshot pixels and the point scale, cached for a few seconds (invalidated by rotation). */
  async function screenMetrics(udid: string, info: IosDeviceInfo, signal?: AbortSignal) {
    const cached = metrics.get(udid)
    if (cached && deps.now() - cached.at < METRICS_TTL_MS) return cached
    const { width, height } = await shot(udid, signal)
    const value = { at: deps.now(), width, height, scale: pointScale(info, Math.min(width, height)) }
    metrics.set(udid, value)
    return value
  }
  const toPoints = (m: { width: number; height: number; scale: number }, x: number, y: number) => {
    if (x > m.width || y > m.height) throw new IosError("BAD_INPUT", `That point is outside the screen (${m.width}x${m.height} px; coordinates are screenshot pixels).`)
    return { x: x / m.scale, y: y / m.scale }
  }

  async function executableOf(udid: string, bundleId: string): Promise<string | undefined> {
    const result = await simctl(["get_app_container", udid, bundleId], { timeoutMs: 10_000 }).catch(() => null)
    const path = result?.code === 0 ? result.stdout.toString("utf8").trim() : ""
    const match = /\/([^/]+)\.app$/.exec(path)
    return match?.[1]
  }

  // --- builds -------------------------------------------------------------------------------------------------------------------
  const inboxName = (name: string, scope?: string) => (scope ? `${scope.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40)}--${name}` : name)
  /** Removes uploads nobody installed within 10 minutes and says how many files and bytes the rest take. */
  async function sweepInbox(keep?: string): Promise<{ files: number; bytes: number }> {
    let files = 0, bytes = 0
    for (const entry of await readdir(inbox).catch(() => [] as string[])) {
      const path = join(inbox, entry)
      const info = await lstat(path).catch(() => null)
      if (!info) continue
      if (entry !== keep && (!info.isFile() || deps.now() - info.mtimeMs > INBOX_MAX_AGE_MS)) { await rm(path, { recursive: true, force: true }).catch(() => undefined); continue }
      files++; bytes += info.size
    }
    return { files, bytes }
  }
  async function upload(args: Extract<IosExecArgs, { action: "upload" }>, scope?: string): Promise<Data> {
    await mkdir(inbox, { recursive: true, mode: 0o700 })
    const file = join(inbox, inboxName(args.name, scope))
    if (args.offset === 0) {
      const used = await sweepInbox(inboxName(args.name, scope))
      if (used.files >= INBOX_MAX_FILES || used.bytes > INBOX_MAX_BYTES) throw new IosError("BUILD_INVALID", "The Mac already holds too many uploaded builds; install or wait a few minutes.")
    }
    const bytes = Buffer.from(args.content, "base64url")
    if (args.content !== "" && bytes.toString("base64url") !== args.content) throw new IosError("BAD_INPUT", "The build piece is not canonical base64url.")
    if (args.offset === 0) await writeFile(file, bytes, { mode: 0o600 })
    else {
      const size = await stat(file).then((s) => s.size).catch(() => -1)
      if (size !== args.offset) throw new IosError("BAD_INPUT", `The build upload is out of order (the Mac has ${size} bytes, the piece starts at ${args.offset}).`)
      if (size + bytes.length > IOS_BUILD_MAX_BYTES) { await rm(file, { force: true }); throw new IosError("BUILD_INVALID", "The build is larger than 300 MB.") }
      await appendFile(file, bytes)
    }
    return { received: args.offset + bytes.length, done: args.done === true }
  }

  /** Lists a zip's entries before anything is extracted: refuses absolute paths, `..`, control characters (a newline would split the
   * listing), anything but plain files and folders (no symlinks, devices), and more than 600 MB once unpacked. */
  async function checkZip(file: string): Promise<void> {
    const plain = await run("/usr/bin/unzip", ["-Z1", file], { timeoutMs: 30_000 }).catch(() => null)
    const long = await run("/usr/bin/unzip", ["-Z", "-l", file], { timeoutMs: 30_000 }).catch(() => null)
    if (!plain || plain.code !== 0 || !long || long.code !== 0) throw new IosError("BUILD_INVALID", "The upload is not a readable zip.")
    const names = plain.stdout.toString("utf8").split("\n").filter(Boolean)
    if (!names.length || names.length > ZIP_MAX_ENTRIES || names.some((n) => n.startsWith("/") || n.split("/").includes("..") || /[\x00-\x1f\x7f]/.test(n))) throw new IosError("BUILD_INVALID", "The zip has unsafe paths.")
    const unsafe = (message: string) => new IosError("BUILD_INVALID", message)
    let entries = 0, total = 0
    for (const line of long.stdout.toString("utf8").split("\n")) {
      const row = ZIP_ROW.exec(line)
      if (!row) {
        if (line.trim() && !/^(Archive:|Zip file size:|\d+ files?,|Empty zipfile)/.test(line)) throw unsafe("The zip listing has an entry that cannot be checked.")
        continue
      }
      entries++
      if (row[1] !== "-" && row[1] !== "d") throw unsafe("The zip contains a link or special file, which is not allowed in a build.")
      total += Number(row[2])
    }
    // A name with a newline makes the two listings disagree; so does anything the long format could not parse.
    if (entries !== names.length) throw unsafe("The zip listing is inconsistent (odd file names).")
    if (total > UNZIPPED_MAX_BYTES) throw unsafe("The build is larger than 600 MB once unpacked.")
  }
  async function findApp(root: string): Promise<string | null> {
    for (const depth of [0, 1]) {
      const dir = depth === 0 ? root : join(root, (await readdir(root).catch(() => [])).find((n) => !n.endsWith(".app") && !n.startsWith(".") && n !== "__MACOSX") ?? "")
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
      const app = entries.find((e) => e.isDirectory() && e.name.endsWith(".app"))
      if (app) return join(dir, app.name)
    }
    return null
  }
  async function install(udid: string, args: Extract<IosExecArgs, { action: "install" }>, signal?: AbortSignal, scope?: string): Promise<Data> {
    await booted(udid)
    const zip = join(inbox, inboxName(args.name, scope))
    if (!(await stat(zip).then((s) => s.isFile(), () => false))) throw new IosError("BUILD_NOT_FOUND", "That build was not uploaded to the Mac (or it was already installed).")
    await mkdir(scratch, { recursive: true })
    const dir = await mkdtemp(join(scratch, "build-"))
    try {
      await checkZip(zip)
      const out = await run("/usr/bin/ditto", ["-x", "-k", zip, dir], { timeoutMs: 120_000, signal })
      if (out.code !== 0) throw new IosError("BUILD_INVALID", "The zip could not be unpacked.")
      const app = await findApp(dir)
      if (!app) throw new IosError("BUILD_INVALID", "The zip has no .app folder.")
      const plist = await run("/usr/bin/plutil", ["-convert", "json", "-o", "-", join(app, "Info.plist")], { timeoutMs: 10_000 })
      let info: Record<string, unknown>
      try { info = JSON.parse(plist.stdout.toString("utf8")) as Record<string, unknown> } catch { throw new IosError("BUILD_INVALID", "The app has no readable Info.plist.") }
      const bundleId = typeof info.CFBundleIdentifier === "string" ? info.CFBundleIdentifier : ""
      const platforms = Array.isArray(info.CFBundleSupportedPlatforms) ? info.CFBundleSupportedPlatforms.map(String) : []
      if (!bundleIdSchema.safeParse(bundleId).success) throw new IosError("BUILD_INVALID", "The app has no bundle identifier.")
      if (platforms.length && !platforms.includes("iPhoneSimulator")) throw new IosError("BUILD_INVALID", "This is a build for a real iPhone; the Simulator needs an iphonesimulator build.")
      await must(["install", udid, app], { timeoutMs: INSTALL_TIMEOUT_MS, signal })
      lastBundle.set(udid, bundleId)
      let launched = false, pid: number | null = null
      if (args.launch !== false) {
        const result = await must(["launch", udid, bundleId], { signal })
        launched = true
        pid = parseLaunchPid(result.stdout.toString("utf8"))
      }
      return { bundleId, name: typeof info.CFBundleDisplayName === "string" ? info.CFBundleDisplayName : typeof info.CFBundleName === "string" ? info.CFBundleName : bundleId, launched, ...(pid ? { pid } : {}) }
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
      await rm(zip, { force: true }).catch(() => undefined)
    }
  }

  // --- the dispatcher -----------------------------------------------------------------------------------------------------------
  async function perform(args: IosExecArgs, signal?: AbortSignal, scope?: string): Promise<Data> {
    switch (args.action) {
      case "status": return { ...(await tools(true)), ...(driverCache ? { approximateInput: driverCache.approximate } : {}) }
      case "list": {
        const { runtimes, devices } = await list()
        if (!runtimes.some((r) => r.available)) throw new IosError("NO_RUNTIME")
        return { runtimes, devices, inputPath: (await tools()).inputPath }
      }
      case "boot": {
        await ready()
        const info = await device(args.udid)
        if (info.state !== "Booted") {
          const result = await simctl(["boot", args.udid], { timeoutMs: BOOT_TIMEOUT_MS, signal })
          // 149 / "current state: Booted": somebody booted it between our list and now, which is what we wanted.
          if (result.code !== 0 && !/current state: booted/i.test(result.stderr)) throw new IosError("SIMCTL_FAILED", simctlMessage(result.stderr) || "boot failed")
        }
        await must(["bootstatus", args.udid, "-b"], { timeoutMs: BOOT_TIMEOUT_MS, signal })
        metrics.delete(args.udid)
        return { udid: args.udid, state: "Booted", name: info.name }
      }
      case "shutdown": {
        bootedSeen.delete(args.udid)
        await ready()
        const result = await simctl(["shutdown", args.udid], { signal })
        if (result.code !== 0 && !/current state: shutdown/i.test(result.stderr)) throw new IosError("SIMCTL_FAILED", simctlMessage(result.stderr) || "shutdown failed")
        metrics.delete(args.udid)
        return { udid: args.udid, state: "Shutdown" }
      }
      case "upload": await ready(); return upload(args, scope)
      case "install": return install(args.udid, args, signal, scope)
      case "launch": {
        await booted(args.udid)
        const result = await must(["launch", args.udid, args.bundleId], { signal })
        lastBundle.set(args.udid, args.bundleId)
        const pid = parseLaunchPid(result.stdout.toString("utf8"))
        return { bundleId: args.bundleId, ...(pid ? { pid } : {}) }
      }
      case "openUrl": {
        if (!isOpenableUrl(args.url)) throw new IosError("BAD_INPUT", "Only an https:// page or an app's own link (myapp://screen) can be opened.")
        await booted(args.udid)
        await must(["openurl", args.udid, args.url], { signal })
        return {}
      }
      case "screenshot": {
        await booted(args.udid)
        const { png, width, height } = await shot(args.udid, signal)
        return { png: png.toString("base64"), width, height, mime: "image/png" }
      }
      case "frame": {
        const f = await service.frame(args.udid, args.ifNot)
        return f.changed ? { changed: true, hash: f.hash, png: f.png.toString("base64"), width: f.width, height: f.height, mime: "image/png" } : { changed: false, hash: f.hash }
      }
      case "tap": {
        const info = await booted(args.udid)
        const input = await driver()
        const m = await screenMetrics(args.udid, info, signal)
        const p = toPoints(m, args.x, args.y)
        await input.tap(args.udid, p, { width: m.width / m.scale, height: m.height / m.scale })
        return { inputPath: input.path, approximate: input.approximate, point: { x: Math.round(p.x), y: Math.round(p.y) } }
      }
      case "swipe": {
        const info = await booted(args.udid)
        const input = await driver()
        const m = await screenMetrics(args.udid, info, signal)
        const a = toPoints(m, args.fromX, args.fromY), b = toPoints(m, args.toX, args.toY)
        await input.swipe(args.udid, a, b, args.durationMs ?? 300, { width: m.width / m.scale, height: m.height / m.scale })
        return { inputPath: input.path, approximate: input.approximate }
      }
      case "text": {
        await booted(args.udid)
        const input = await driver()
        await input.text(args.udid, args.text)
        return { inputPath: input.path }
      }
      case "key": {
        await booted(args.udid)
        // Home needs no input path: launching the springboard returns to the home screen.
        if (args.key === "home") {
          const home = await simctl(["launch", args.udid, "com.apple.springboard"], { signal })
          if (home.code === 0) return { inputPath: "simctl" }
        }
        const input = await driver()
        await input.key(args.udid, args.key)
        return { inputPath: input.path }
      }
      case "rotate": {
        await booted(args.udid)
        const input = await driver()
        await input.rotate(args.udid, args.direction)
        metrics.delete(args.udid)
        return { inputPath: input.path }
      }
      case "logs": {
        await booted(args.udid)
        const seconds = args.seconds ?? 5, lines = args.lines ?? 100
        const bundleId = args.bundleId ?? lastBundle.get(args.udid)
        const predicate = logPredicate(bundleId, bundleId ? await executableOf(args.udid, bundleId) : undefined)
        const base = ["--style", "compact", ...(predicate ? ["--predicate", predicate] : [])]
        const stream = args.mode === "stream"
        const command = stream ? ["spawn", args.udid, "log", "stream", "--level", "debug", ...base] : ["spawn", args.udid, "log", "show", "--last", `${Math.min(seconds * 12, 600)}s`, ...base]
        const result = await simctl(command, { timeoutMs: stream ? seconds * 1000 : 30_000, collectOnTimeout: true, signal })
        if (result.code !== 0 && !result.timedOut) throw new IosError("SIMCTL_FAILED", simctlMessage(result.stderr) || "log failed")
        const out = tailLog(result.stdout.toString("utf8"), Math.min(lines, IOS_LOG_MAX_LINES), args.filter).map((line) => redact(line))
        return { lines: out, count: out.length, ...(bundleId ? { bundleId } : {}) }
      }
    }
  }

  const service: IosSimulatorService = {
    async exec(raw, signal, scope) {
      const parsed = iosExecArgsSchema.safeParse(raw)
      if (!parsed.success) return { ok: false, code: "BAD_INPUT", message: parsed.error.issues[0]?.message?.slice(0, 160) ?? IOS_ERROR_HINTS.BAD_INPUT }
      try {
        return { ok: true, data: await perform(parsed.data, signal, scope) }
      } catch (error) {
        if (error instanceof IosError) return { ok: false, code: error.code, message: error.message }
        if (signal?.aborted) return { ok: false, code: "IOS_FAILED", message: "Cancelled." }
        return { ok: false, code: "IOS_FAILED", message: error instanceof Error ? error.message.slice(0, 160) : IOS_ERROR_HINTS.IOS_FAILED }
      }
    },
    status: async () => ({ ...(await tools(true)), ...(driverCache ? { approximateInput: driverCache.approximate } : {}) }),
    async frame(udid, ifNot) {
      // A full `simctl list` per frame is wasteful: trust a recent check, and let a failing screenshot (NOT_BOOTED) drop it.
      const seen = bootedSeen.get(udid)
      if (seen === undefined || deps.now() - seen > BOOTED_TTL_MS) { await booted(udid); bootedSeen.set(udid, deps.now()) }
      let shotResult: Awaited<ReturnType<typeof shot>>
      try { shotResult = await shot(udid) } catch (error) { bootedSeen.delete(udid); throw error }
      const { png, width, height } = shotResult
      const hash = frameHash(png)
      return hash === ifNot ? { changed: false, hash } : { changed: true, hash, png, width, height }
    },
  }
  return service
}

export { SIMULATOR_BUNDLE }
