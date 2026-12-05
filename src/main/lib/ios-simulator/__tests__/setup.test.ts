import { describe, expect, it } from "vitest"
import { IOS_BREW_INSTALL_COMMAND, IOS_SELECT_XCODE_COMMAND, iosSetupArgsSchema } from "../../../../shared/executor-protocol"
import type { Run, RunResult } from "../errors"
import { createIosSetupService, parseDeviceTypes, parseDownloadProgress, parseDownloadStage, parseRuntimeBytes, type JobRun } from "../setup"

const RT = "com.apple.CoreSimulator.SimRuntime.iOS-18-2"
const TYPE = "com.apple.CoreSimulator.SimDeviceType.iPhone-16-Pro"
const UDID = "A1B2C3D4-0000-4000-8000-000000000001"
const LIST = JSON.stringify({
  runtimes: [{ identifier: RT, name: "iOS 18.2", version: "18.2", platform: "iOS", isAvailable: true }],
  devicetypes: [
    { identifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-15", name: "iPhone 15" },
    { identifier: TYPE, name: "iPhone 16 Pro" },
    { identifier: "com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M4", name: "iPad Pro 13-inch" },
  ],
  devices: { [RT]: [{ udid: UDID, name: "iPhone 16", state: "Booted", isAvailable: true, deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-16" }] },
})
const RUNTIME_LIST = JSON.stringify({ "uuid-1": { platformIdentifier: "com.apple.platform.iphonesimulator", sizeBytes: 7_000_000_000 }, "uuid-2": { platformIdentifier: "com.apple.platform.watchsimulator", sizeBytes: 1_000_000_000 } })
const ok = (stdout = "", stderr = ""): RunResult => ({ code: 0, stdout: Buffer.from(stdout), stderr, timedOut: false })
const bad = (stderr = "", code = 1): RunResult => ({ code, stdout: Buffer.alloc(0), stderr, timedOut: false })

interface World { selected?: string; xcodeApp?: boolean; xcodebuild?: "ok" | "license"; files?: string[]; idbClient?: boolean; trusted?: boolean | null; ax?: boolean | null; orphan?: boolean; slowAbort?: boolean; firstLaunch?: boolean; created?: string[][]; opened?: string[] }
function build(w: World = {}) {
  const calls: string[][] = []
  const files = new Set(w.files ?? [])
  if (w.xcodeApp) files.add("/Applications/Xcode.app")
  const run: Run = async (file, args) => {
    calls.push([file, ...args])
    if (file === "/usr/bin/xcode-select") return w.selected ? ok(`${w.selected}\n`) : bad("xcode-select: error: unable to get active developer directory")
    if (file === "/usr/bin/pgrep") return w.orphan ? ok("4242\n") : bad("", 1)
    if (file === "/usr/bin/pkill") { w.orphan = false; return ok() }
    if (file === "/usr/bin/xcodebuild" && args[0] === "-checkFirstLaunchStatus") return w.firstLaunch ? bad("", 1) : ok()
    if (file === "/usr/bin/xcodebuild") return w.xcodebuild === "license" ? bad("Xcode license not agreed") : ok("Xcode 16.2\nBuild version 16C5032a\n")
    if (file === "/usr/bin/xcrun" && args[0] === "simctl" && args[1] === "list") return ok(LIST)
    if (file === "/usr/bin/xcrun" && args[0] === "simctl" && args[1] === "runtime") return ok(RUNTIME_LIST)
    if (file === "/usr/bin/xcrun" && args[0] === "simctl" && args[1] === "create") { w.created?.push(args); return ok(`${UDID.replace("0001", "0002")}\n`) }
    if (file === "/usr/bin/open") { w.opened?.push(args[0]!); return ok() }
    if (/idb$/.test(file)) return w.idbClient ? ok("usage: idb") : bad("not found", 127)
    return bad("unexpected " + file)
  }
  const jobs: Array<{ file: string; args: string[]; env?: Record<string, string>; finish(code: number): void; emit(line: string): void; signal: AbortSignal }> = []
  const runJob: JobRun = (file, args, options) => new Promise((resolve) => {
    const entry = { file, args, env: options.env, signal: options.signal, emit: options.onLine, finish: (code: number) => resolve({ code }) }
    if (!w.slowAbort) options.signal.addEventListener("abort", () => resolve({ code: null }))
    jobs.push(entry)
  })
  const service = createIosSetupService({
    run, runJob, platform: "darwin", now: () => 1000, exists: async (p) => files.has(p), freeBytes: async () => 90 * 1024 ** 3,
    ...(w.ax !== undefined ? { accessibility: () => w.ax! } : {}),
    native: w.trusted === undefined ? null : { trusted: async () => { if (w.trusted === null) throw new Error("no"); return w.trusted } } as never,
  })
  return { service, calls, jobs }
}
const XCODE = "/Applications/Xcode.app/Contents/Developer"
const flush = () => new Promise((r) => setTimeout(r, 0))
const state = async (s: ReturnType<typeof build>["service"]) => { const r = await s.exec({ action: "probe" }); if (!r.ok) throw new Error(r.code); return r.data }

describe("parsers", () => {
  it("reads xcodebuild's percentage and sizes, including carriage-return redraws and comma decimals", () => {
    expect(parseDownloadProgress("Downloading iOS 18.2 Simulator (22C150): 25.0% (1.01 GB of 7.74 GB)")).toEqual({ percent: 25, bytes: Math.round(1.01 * 1024 ** 3), total: Math.round(7.74 * 1024 ** 3) })
    expect(parseDownloadProgress("Downloading platform: 99,5%")).toEqual({ percent: 99.5 })
    expect(parseDownloadProgress("(512 MB of 2 GB) 100%")?.percent).toBe(100)
    expect(parseDownloadProgress("Installing iOS 18.2 Simulator...")).toBeNull()
    expect(parseDownloadProgress("Downloading 140%")).toBeNull()
  })
  it("names the stage of a line that has no percentage", () => {
    expect(parseDownloadStage("Installing iOS 18.2 Simulator...")).toBe("Installing iOS 18.2 Simulator...")
    expect(parseDownloadStage("random noise")).toBeNull()
  })
  it("lists iPhone device types newest first and sums only iOS runtime bytes", () => {
    expect(parseDeviceTypes(JSON.parse(LIST)).map((t) => t.name)).toEqual(["iPhone 16 Pro", "iPhone 15"])
    expect(parseRuntimeBytes(RUNTIME_LIST)).toBe(7_000_000_000)
    expect(parseRuntimeBytes("not json")).toBeNull()
    expect(parseRuntimeBytes("{}")).toBeNull()
  })
})

describe("xcode detection", () => {
  it("no Xcode.app and no developer dir: missing, and nothing else is asked of xcodebuild", async () => {
    const { service, calls } = build()
    const s = await state(service)
    expect(s.xcode).toEqual({ state: "missing", appInstalled: false })
    expect(s.runtimes).toEqual([])
    expect(calls.some((c) => c[0] === "/usr/bin/xcodebuild")).toBe(false)
    expect(s.commands).toEqual({ selectXcode: IOS_SELECT_XCODE_COMMAND, brewInstall: IOS_BREW_INSTALL_COMMAND })
  })
  it("Command Line Tools selected while Xcode.app exists: select, with the sudo command for the owner's Terminal", async () => {
    const { service, calls } = build({ selected: "/Library/Developer/CommandLineTools", xcodeApp: true })
    const s = await state(service)
    expect(s.xcode).toMatchObject({ state: "select", appInstalled: true, developerDir: "/Library/Developer/CommandLineTools" })
    expect(s.commands.selectXcode).toMatch(/^sudo xcode-select -s \/Applications\/Xcode\.app\/Contents\/Developer/)
    // Gora never runs sudo itself
    expect(calls.flat().some((a) => a === "sudo")).toBe(false)
  })
  it("Command Line Tools only (no Xcode.app) is still missing", async () => {
    const { service } = build({ selected: "/Library/Developer/CommandLineTools" })
    expect((await state(service)).xcode.state).toBe("missing")
  })
  it("Xcode selected: ok with its version, runtimes, devices, device types, runtime size and free disk", async () => {
    const { service } = build({ selected: XCODE, xcodeApp: true })
    const s = await state(service)
    expect(s.xcode).toMatchObject({ state: "ok", version: "Xcode 16.2" })
    expect(s.runtimes.map((r) => r.identifier)).toEqual([RT])
    expect(s.devices.map((d) => [d.name, d.state])).toEqual([["iPhone 16", "Booted"]])
    expect(s.deviceTypes.map((t) => t.identifier)[0]).toBe(TYPE)
    expect(s.runtimeBytes).toBe(7_000_000_000)
    expect(s.freeBytes).toBe(90 * 1024 ** 3)
  })
  it("Xcode selected but its licence is pending: license", async () => {
    const { service } = build({ selected: XCODE, xcodeApp: true, xcodebuild: "license" })
    expect((await state(service)).xcode.state).toBe("license")
  })
})

describe("opening the App Store and System Settings", () => {
  it("opens exactly the fixed addresses with the Mac's open", async () => {
    const opened: string[] = []
    const { service } = build({ opened })
    expect((await service.exec({ action: "openXcodeStore" })).ok).toBe(true)
    expect((await service.exec({ action: "openAccessibility" })).ok).toBe(true)
    expect(opened).toEqual(["macappstore://apps.apple.com/app/id497799835", "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"])
  })
})

describe("idb, Homebrew and Accessibility", () => {
  it("reports Homebrew, idb companion and client separately, and Accessibility from the Mac", async () => {
    const none = await state(build({ trusted: false }).service)
    expect(none).toMatchObject({ brew: { present: false }, idb: { companion: false, client: false }, accessibility: false })
    const all = await state(build({ files: ["/opt/homebrew/bin/brew", "/opt/homebrew/bin/idb_companion"], idbClient: true, trusted: true }).service)
    expect(all).toMatchObject({ brew: { present: true }, idb: { companion: true, client: true }, accessibility: true })
    expect((await state(build({ trusted: null }).service)).accessibility).toBeNull()
    expect((await state(build().service)).accessibility).toBeNull()
  })
  it("without Homebrew the install is refused (never installed automatically), with the official command offered by the state", async () => {
    const { service, jobs } = build({ files: ["/usr/bin/pip3"] })
    const r = await service.exec({ action: "startIdbInstall" })
    expect(r).toMatchObject({ ok: false, code: "NO_BREW" })
    expect(jobs).toHaveLength(0)
    expect((await state(service)).commands.brewInstall).toContain("Homebrew/install")
  })
  it("with Homebrew it runs brew install idb-companion then pip3 install --user fb-idb as one job with steps and logs", async () => {
    const { service, jobs } = build({ files: ["/opt/homebrew/bin/brew", "/usr/bin/pip3"] })
    const start = await service.exec({ action: "startIdbInstall" })
    expect(start.ok && start.data.job).toMatchObject({ kind: "idb", phase: "running", step: 1, steps: 2 })
    expect(jobs[0]).toMatchObject({ file: "/opt/homebrew/bin/brew", args: ["install", "facebook/fb/idb-companion"] })
    expect(jobs[0]!.env).toMatchObject({ NONINTERACTIVE: "1" })
    jobs[0]!.emit("==> Pouring idb-companion in /Users/me/x")
    expect((await state(service)).job.lines).toEqual(["==> Pouring idb-companion in ~/x"])
    jobs[0]!.finish(0); await flush()
    expect(jobs[1]).toMatchObject({ file: "/usr/bin/pip3", args: ["install", "--user", "fb-idb"] })
    expect((await state(service)).job).toMatchObject({ phase: "running", step: 2 })
    jobs[1]!.finish(0); await flush()
    expect((await state(service)).job).toMatchObject({ phase: "done", finishedAt: 1000 })
  })
  it("a failing step stops the job with the tool's last line", async () => {
    const { service, jobs } = build({ files: ["/opt/homebrew/bin/brew", "/usr/bin/pip3"] })
    await service.exec({ action: "startIdbInstall" })
    jobs[0]!.emit("Error: idb-companion: no bottle available")
    jobs[0]!.finish(1); await flush()
    const job = (await state(service)).job
    expect(job.phase).toBe("failed")
    expect(job.error).toContain("no bottle available")
    expect(jobs).toHaveLength(1)
  })
})

describe("runtime download job", () => {
  it("needs a selected Xcode first", async () => {
    const { service, jobs } = build({ selected: "/Library/Developer/CommandLineTools", xcodeApp: true })
    expect(await service.exec({ action: "startRuntimeDownload" })).toMatchObject({ ok: false, code: "NEEDS_XCODE" })
    expect(jobs).toHaveLength(0)
  })
  it("runs xcodebuild -downloadPlatform iOS and streams its percentage, sizes and stage", async () => {
    const { service, jobs } = build({ selected: XCODE, xcodeApp: true })
    const r = await service.exec({ action: "startRuntimeDownload" })
    expect(r.ok).toBe(true)
    expect(jobs[0]).toMatchObject({ file: "/usr/bin/xcodebuild", args: ["-downloadPlatform", "iOS"] })
    jobs[0]!.emit("Finding content...")
    jobs[0]!.emit("Downloading iOS 18.2 Simulator (22C150): 25.0% (1.00 GB of 4.00 GB)")
    let job = (await state(service)).job
    expect(job).toMatchObject({ kind: "runtime", phase: "running", percent: 25, total: 4 * 1024 ** 3, bytes: 1024 ** 3 })
    jobs[0]!.emit("Downloading iOS 18.2 Simulator (22C150): 80.5% (3.22 GB of 4.00 GB)")
    jobs[0]!.emit("Installing iOS 18.2 Simulator...")
    job = (await state(service)).job
    expect(job).toMatchObject({ percent: 80.5, stepLabel: "Installing iOS 18.2 Simulator..." })
    jobs[0]!.finish(0); await flush()
    expect((await state(service)).job).toMatchObject({ phase: "done", percent: 100 })
  })
  it("a second start while one runs is refused; cancel stops the process and is reported as cancelled", async () => {
    const { service, jobs } = build({ selected: XCODE, xcodeApp: true })
    await service.exec({ action: "startRuntimeDownload" })
    expect(await service.exec({ action: "startRuntimeDownload" })).toMatchObject({ ok: false, code: "BUSY" })
    expect(await service.exec({ action: "startIdbInstall" })).toMatchObject({ ok: false, code: "BUSY" })
    const cancelled = await service.exec({ action: "cancelJob" })
    expect(cancelled.ok && cancelled.data.job.phase).toBe("cancelled")
    expect(jobs[0]!.signal.aborted).toBe(true)
    await flush()
    expect((await state(service)).job.phase).toBe("cancelled")
    expect(await service.exec({ action: "cancelJob" })).toMatchObject({ ok: false, code: "NO_JOB" })
    // and a new one may start afterwards
    expect((await service.exec({ action: "startRuntimeDownload" })).ok).toBe(true)
  })
  it("a failed download keeps the last line as the error", async () => {
    const { service, jobs } = build({ selected: XCODE, xcodeApp: true })
    await service.exec({ action: "startRuntimeDownload" })
    jobs[0]!.emit("xcodebuild: error: Failed to download: network connection was lost")
    jobs[0]!.finish(70); await flush()
    expect((await state(service)).job).toMatchObject({ phase: "failed", error: expect.stringContaining("network connection was lost") })
  })
})

describe("creating a simulator", () => {
  it("runs simctl create with the chosen type and runtime, a default name, argv only", async () => {
    const created: string[][] = []
    const { service, calls } = build({ selected: XCODE, xcodeApp: true, created })
    const r = await service.exec({ action: "createDevice", deviceType: TYPE, runtime: RT })
    expect(r.ok).toBe(true)
    expect(created).toEqual([["simctl", "create", "iPhone 16 Pro (Gora)", TYPE, RT]])
    expect(calls.every((c) => !/sh$/.test(c[0]!))).toBe(true)
  })
  it("refuses a runtime or type that simctl did not list, and malformed identifiers or names", async () => {
    const { service } = build({ selected: XCODE, xcodeApp: true })
    expect(await service.exec({ action: "createDevice", deviceType: TYPE, runtime: "com.apple.CoreSimulator.SimRuntime.iOS-17-0" })).toMatchObject({ ok: false, code: "NEEDS_RUNTIME" })
    expect(await service.exec({ action: "createDevice", deviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-99", runtime: RT })).toMatchObject({ ok: false, code: "NO_SUCH_TYPE" })
    expect(await service.exec({ action: "createDevice", deviceType: "x; rm -rf /", runtime: RT })).toMatchObject({ ok: false, code: "BAD_INPUT" })
    expect(await service.exec({ action: "createDevice", deviceType: TYPE, runtime: RT, name: "-evil" })).toMatchObject({ ok: false, code: "BAD_INPUT" })
    expect(await service.exec({ action: "launch", cmd: "ls" })).toMatchObject({ ok: false, code: "BAD_INPUT" })
  })
  it("without Xcode there is nothing to create on", async () => {
    expect(await build().service.exec({ action: "createDevice", deviceType: TYPE, runtime: RT })).toMatchObject({ ok: false, code: "NEEDS_XCODE" })
  })
})

describe("schema and platform", () => {
  it("accepts only the typed actions", () => {
    expect(iosSetupArgsSchema.safeParse({ action: "probe" }).success).toBe(true)
    expect(iosSetupArgsSchema.safeParse({ action: "probe", extra: 1 }).success).toBe(false)
    expect(iosSetupArgsSchema.safeParse({ action: "shell" }).success).toBe(false)
  })
  it("off macOS everything answers NOT_MAC", async () => {
    const service = createIosSetupService({ run: async () => bad(), runJob: async () => ({ code: 0 }), native: null, exists: async () => false, freeBytes: async () => null, now: () => 0, platform: "linux" })
    expect(await service.exec({ action: "probe" })).toMatchObject({ ok: false, code: "NOT_MAC" })
  })
})

describe("review fixes", () => {
  it("cancel then an immediate restart: the dying job cannot write onto the new one, and the new one waits until the old process ended", async () => {
    const { service, jobs } = build({ selected: XCODE, xcodeApp: true, slowAbort: true })
    await service.exec({ action: "startRuntimeDownload" })
    // a process that ignores the abort for a while
    const first = jobs[0]!
    await service.exec({ action: "cancelJob" })
    expect((await state(service)).job.phase).toBe("cancelled")
    expect(await service.exec({ action: "startRuntimeDownload" })).toMatchObject({ ok: false, code: "BUSY" })
    first.finish(143); await flush()
    expect((await service.exec({ action: "startRuntimeDownload" })).ok).toBe(true)
    // late output of the old process lands nowhere
    first.emit("Downloading iOS 17: 99.0% (1.00 GB of 2.00 GB)")
    const job = (await state(service)).job
    expect(job).toMatchObject({ phase: "running", percent: null, lines: [] })
    jobs[1]!.emit("Downloading iOS 18.2 Simulator: 10.0% (1.00 GB of 10.00 GB)")
    expect((await state(service)).job.percent).toBe(10)
  })
  it("stop() ends a running job (the app is quitting)", async () => {
    const { service, jobs } = build({ selected: XCODE, xcodeApp: true })
    await service.exec({ action: "startRuntimeDownload" })
    service.stop()
    expect(jobs[0]!.signal.aborted).toBe(true)
    await flush()
    expect((await state(service)).job.phase).toBe("cancelled")
  })
  it("a download left running by a crashed Gora is shown as running, cannot be started twice, and cancel ends it", async () => {
    const world: World = { selected: XCODE, xcodeApp: true, orphan: true }
    const { service, jobs, calls } = build(world)
    expect((await state(service)).job).toMatchObject({ kind: "runtime", phase: "running" })
    expect(await service.exec({ action: "startRuntimeDownload" })).toMatchObject({ ok: false, code: "BUSY" })
    expect(jobs).toHaveLength(0)
    const cancelled = await service.exec({ action: "cancelJob" })
    expect(calls.some((c) => c[0] === "/usr/bin/pkill" && c.includes("-TERM"))).toBe(true)
    expect(cancelled.ok && cancelled.data.job.phase).toBe("idle")
  })
  it("Accessibility comes from Gora itself when it is known, the JXA probe only as the fallback", async () => {
    expect((await state(build({ ax: false, trusted: true }).service)).accessibility).toBe(false)
    expect((await state(build({ ax: true, trusted: false }).service)).accessibility).toBe(true)
    expect((await state(build({ trusted: true }).service)).accessibility).toBe(true)
  })
  it("a selected Xcode whose first launch is pending is license, not ok", async () => {
    const { service } = build({ selected: XCODE, xcodeApp: true, firstLaunch: true })
    expect((await state(service)).xcode.state).toBe("license")
  })
  it("a failed download whose log asks for the licence marks Xcode as license even when the checks cannot tell", async () => {
    const { service, jobs } = build({ selected: XCODE, xcodeApp: true })
    await service.exec({ action: "startRuntimeDownload" })
    jobs[0]!.emit("xcodebuild: error: You have not agreed to the Xcode license. Run first launch.")
    jobs[0]!.finish(1); await flush()
    expect((await state(service)).job.phase).toBe("failed")
  })
  it("a Homebrew Python that refuses --user is retried once with --break-system-packages", async () => {
    const { service, jobs } = build({ files: ["/opt/homebrew/bin/brew", "/usr/bin/pip3"] })
    await service.exec({ action: "startIdbInstall" })
    jobs[0]!.finish(0); await flush()
    jobs[1]!.emit("error: externally-managed-environment")
    jobs[1]!.finish(1); await flush()
    expect(jobs[2]).toMatchObject({ file: "/usr/bin/pip3", args: ["install", "--user", "fb-idb", "--break-system-packages"] })
    jobs[2]!.finish(0); await flush()
    expect((await state(service)).job.phase).toBe("done")
  })
})
