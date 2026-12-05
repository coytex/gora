import { mkdtemp, readdir, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createIosSimulatorService } from "../service"
import type { NativeInput } from "../input"
import { IPAD, IPHONE, IPHONE_SE, OLD, fakeMac, type FakeMacOptions } from "./fixtures"

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "ios-svc-")) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

const nativeFake = (over: Partial<NativeInput> = {}): NativeInput & { mouse: ReturnType<typeof vi.fn>; key: ReturnType<typeof vi.fn>; typeText: ReturnType<typeof vi.fn>; activate: ReturnType<typeof vi.fn> } => ({
  trusted: vi.fn(async () => true), simulatorWindow: vi.fn(async () => ({ x: 100, y: 50, width: 400, height: 28 + 868 })),
  activate: vi.fn(async () => {}), mouse: vi.fn(async () => {}), typeText: vi.fn(async () => {}), key: vi.fn(async () => {}), ...over,
}) as never

function setup(mac: FakeMacOptions = {}, native: NativeInput | null = nativeFake()) {
  const fake = fakeMac(mac)
  let now = 1_000_000
  const service = createIosSimulatorService({ run: fake.run, native, workDir: dir, platform: "darwin", now: () => now, sleep: async () => { now += 10 }, redact: (t) => t.replace(/Bearer \S+/g, "Bearer [secret]") })
  return { service, fake, tick: (ms: number) => { now += ms } }
}
const data = (outcome: { ok: boolean }) => { expect(outcome.ok).toBe(true); return (outcome as unknown as { data: Record<string, any> }).data }

describe("tool detection", () => {
  it("reports Xcode, simctl, runtimes and the input path", async () => {
    const { service } = setup({ idb: true })
    expect(data(await service.exec({ action: "status" }))).toMatchObject({ xcode: { ok: true, version: "Xcode 16.2" }, simctl: true, idb: true, inputPath: "idb", runtimes: 1 })
  })
  it("answers NO_XCODE without ever running a bare xcrun (which could open the installer)", async () => {
    const { service, fake } = setup({ xcode: false })
    expect(await service.exec({ action: "list" })).toMatchObject({ ok: false, code: "NO_XCODE" })
    expect(fake.calls.some((c) => c.file === "/usr/bin/xcrun")).toBe(false)
  })
  it("answers NO_XCODE when only the command line tools are there (no simctl)", async () => {
    const { service } = setup({ simctlFound: false })
    expect(await service.exec({ action: "boot", udid: IPHONE })).toMatchObject({ ok: false, code: "NO_XCODE" })
  })
  it("answers NO_RUNTIME when Xcode has no usable iOS runtime", async () => {
    const mac = fakeMac()
    const run = vi.fn(async (file: string, args: string[], o?: never) => {
      if (args[0] === "simctl" && args[1] === "list") return { code: 0, stdout: Buffer.from(JSON.stringify({ runtimes: [], devices: {} })), stderr: "", timedOut: false }
      return mac.run(file, args, o)
    })
    const service = createIosSimulatorService({ run: run as never, native: null, workDir: dir, platform: "darwin", now: () => 1, sleep: async () => {} })
    expect(await service.exec({ action: "list" })).toMatchObject({ ok: false, code: "NO_RUNTIME" })
  })
  it("is NO_XCODE off macOS, with nothing run", async () => {
    const fake = fakeMac()
    const service = createIosSimulatorService({ run: fake.run, native: null, workDir: dir, now: () => 1, sleep: async () => {}, platform: "linux" })
    expect(await service.exec({ action: "status" })).toMatchObject({ ok: true, data: { problem: "NO_XCODE" } })
    expect(fake.calls).toEqual([])
  })
  it("picks the input path: idb, else Accessibility (cgevent), else bare AppleScript, else none", async () => {
    expect(data(await setup({ idb: true }).service.exec({ action: "status" })).inputPath).toBe("idb")
    expect(data(await setup({}).service.exec({ action: "status" })).inputPath).toBe("cgevent")
    expect(data(await setup({}, nativeFake({ trusted: async () => false })).service.exec({ action: "status" })).inputPath).toBe("applescript")
    expect(data(await setup({ osascript: false }, nativeFake({ trusted: async () => false })).service.exec({ action: "status" })).inputPath).toBe("none")
  })
})

describe("devices", () => {
  it("lists devices and runtimes", async () => {
    const { service } = setup()
    const listed = data(await service.exec({ action: "list" }))
    expect(listed.devices.map((d: { name: string }) => d.name)).toContain("iPhone 16 Pro")
    expect(listed.runtimes).toHaveLength(2)
  })
  it("boots a shut-down device and waits for it, and treats an already booted one as done", async () => {
    const { service, fake } = setup()
    expect(data(await service.exec({ action: "boot", udid: IPHONE }))).toMatchObject({ state: "Booted", name: "iPhone 16 Pro" })
    expect(fake.calls.some((c) => c.args.join(" ") === `simctl bootstatus ${IPHONE} -b`)).toBe(true)
    expect(data(await service.exec({ action: "boot", udid: IPHONE })).state).toBe("Booted")
    expect(fake.calls.filter((c) => c.args[1] === "boot")).toHaveLength(1)
  })
  it("refuses an unknown or unavailable device", async () => {
    const { service } = setup()
    expect(await service.exec({ action: "boot", udid: "FFFFFFFF-0000-4000-8000-000000000009" })).toMatchObject({ ok: false, code: "NO_DEVICE" })
    expect(await service.exec({ action: "boot", udid: OLD })).toMatchObject({ ok: false, code: "NO_DEVICE" })
  })
  it("shuts a device down, and a device that is already off is fine", async () => {
    const { service } = setup({ states: { [IPHONE]: "Booted" } })
    expect(data(await service.exec({ action: "shutdown", udid: IPHONE })).state).toBe("Shutdown")
    expect(data(await service.exec({ action: "shutdown", udid: IPHONE })).state).toBe("Shutdown")
  })
  it("a device that is not booted answers NOT_BOOTED for everything that needs a screen", async () => {
    const { service } = setup()
    for (const args of [{ action: "screenshot", udid: IPHONE }, { action: "tap", udid: IPHONE, x: 1, y: 1 }, { action: "launch", udid: IPHONE, bundleId: "com.example.demo" }] as const)
      expect(await service.exec(args)).toMatchObject({ ok: false, code: "NOT_BOOTED" })
  })
})

describe("screenshots and frames", () => {
  it("returns the PNG with its size and cleans up the scratch file", async () => {
    const { service } = setup({ states: { [IPHONE]: "Booted" } })
    const shot = data(await service.exec({ action: "screenshot", udid: IPHONE }))
    expect(shot).toMatchObject({ width: 1206, height: 2622, mime: "image/png" })
    expect(Buffer.from(shot.png, "base64").subarray(1, 4).toString()).toBe("PNG")
    expect(await readdir(join(dir, "tmp"))).toEqual([])
  })
  it("sends a frame only when the picture changed", async () => {
    let salt = 0
    const { service } = setup({ states: { [IPHONE]: "Booted" }, screenshotSalt: () => salt })
    const first = data(await service.exec({ action: "frame", udid: IPHONE }))
    expect(first.changed).toBe(true)
    expect(data(await service.exec({ action: "frame", udid: IPHONE, ifNot: first.hash }))).toEqual({ changed: false, hash: first.hash })
    salt = 7
    expect(data(await service.exec({ action: "frame", udid: IPHONE, ifNot: first.hash })).changed).toBe(true)
  })
})

describe("input", () => {
  const booted = { states: { [IPHONE]: "Booted", [IPAD]: "Booted" } }
  it("taps through idb in points: screenshot pixels divided by the scale", async () => {
    const { service, fake } = setup({ ...booted, idb: true })
    const tap = data(await service.exec({ action: "tap", udid: IPHONE, x: 603, y: 1311 }))
    expect(tap).toMatchObject({ inputPath: "idb", approximate: false, point: { x: 201, y: 437 } })
    expect(fake.calls.find((c) => c.args[0] === "ui")!.args).toEqual(["ui", "tap", "--udid", IPHONE, "201", "437"])
  })
  it("swipes and types through idb, with the text after -- so a leading dash is not a flag", async () => {
    const { service, fake } = setup({ ...booted, idb: true })
    await service.exec({ action: "swipe", udid: IPHONE, fromX: 603, fromY: 2000, toX: 603, toY: 600, durationMs: 500 })
    await service.exec({ action: "text", udid: IPHONE, text: "-hello" })
    const ui = fake.calls.filter((c) => c.args[0] === "ui").map((c) => c.args)
    expect(ui[0]).toEqual(["ui", "swipe", "--udid", IPHONE, "201", "667", "201", "200", "--duration", "0.5"])
    expect(ui[1]).toEqual(["ui", "text", "--udid", IPHONE, "--", "-hello"])
  })
  it("posts mouse events into the Simulator window on the cgevent path and says it is approximate", async () => {
    const native = nativeFake()
    const { service } = setup(booted, native)
    const tap = data(await service.exec({ action: "tap", udid: IPHONE, x: 603, y: 1311 }))
    expect(tap).toMatchObject({ inputPath: "cgevent", approximate: true })
    expect(native.activate).toHaveBeenCalledWith(IPHONE)
    // window 400x868 content for a 402x874 point screen: about 0.99x, centred under the 28 px title bar
    const [points] = native.mouse.mock.calls[0]!
    expect(points).toHaveLength(1)
    expect(points[0].x).toBeGreaterThan(100 + 190); expect(points[0].x).toBeLessThan(100 + 210)
    expect(points[0].y).toBeGreaterThan(50 + 28 + 430); expect(points[0].y).toBeLessThan(50 + 28 + 445)
  })
  it("a swipe on the cgevent path is one drag through several points", async () => {
    const native = nativeFake()
    const { service } = setup(booted, native)
    await service.exec({ action: "swipe", udid: IPHONE, fromX: 603, fromY: 2000, toX: 603, toY: 600 })
    expect(native.mouse.mock.calls[0]![0].length).toBeGreaterThan(3)
  })
  it("refuses a point outside the screen and says the unit", async () => {
    const { service } = setup({ ...booted, idb: true })
    expect(await service.exec({ action: "tap", udid: IPHONE, x: 5000, y: 10 })).toMatchObject({ ok: false, code: "BAD_INPUT", message: expect.stringContaining("screenshot pixels") })
  })
  it("home goes through simctl (the springboard), with no input path at all", async () => {
    const { service, fake } = setup({ ...booted, osascript: false }, nativeFake({ trusted: async () => false }))
    expect(data(await service.exec({ action: "key", udid: IPHONE, key: "home" })).inputPath).toBe("simctl")
    expect(fake.calls.find((c) => c.args[1] === "launch")!.args).toEqual(["simctl", "launch", IPHONE, "com.apple.springboard"])
  })
  it("with no way to reach the Simulator, taps and typing answer NO_INPUT_PATH", async () => {
    const { service } = setup({ ...booted, osascript: false }, nativeFake({ trusted: async () => false }))
    expect(await service.exec({ action: "tap", udid: IPHONE, x: 10, y: 10 })).toMatchObject({ ok: false, code: "NO_INPUT_PATH" })
    expect(await service.exec({ action: "text", udid: IPHONE, text: "x" })).toMatchObject({ ok: false, code: "NO_INPUT_PATH" })
  })
  it("the AppleScript path types and presses keys but cannot touch; the text goes in as an argument, not in the script", async () => {
    const { service, fake } = setup(booted, nativeFake({ trusted: async () => false }))
    expect(await service.exec({ action: "tap", udid: IPHONE, x: 10, y: 10 })).toMatchObject({ ok: false, code: "UNSUPPORTED_ACTION" })
    await service.exec({ action: "text", udid: IPHONE, text: 'a" & (do shell script "x") & "' })
    const call = fake.calls.filter((c) => c.file === "/usr/bin/osascript").at(-1)!
    const script = call.args.filter((_, i) => call.args[i - 1] === "-e").join("\n")
    expect(script).not.toContain("do shell script")
    // the text travels as arguments after `--`, in pieces of at most 20 characters
    const args = call.args.slice(call.args.indexOf("--") + 1)
    expect(args.join("")).toBe('a" & (do shell script "x") & "')
    expect(Math.max(...args.map((a) => a.length))).toBeLessThanOrEqual(20)
  })
  it("every AppleScript keystroke is guarded by a frontmost-Simulator check, right before the keystroke and inside the repeat for text", async () => {
    const { service, fake } = setup(booted, nativeFake({ trusted: async () => false }))
    await service.exec({ action: "text", udid: IPHONE, text: "x".repeat(50) })
    await service.exec({ action: "key", udid: IPHONE, key: "enter" })
    await service.exec({ action: "key", udid: IPHONE, key: "home" }).catch(() => undefined)
    await service.exec({ action: "rotate", udid: IPHONE, direction: "left" })
    const scripts = fake.calls.filter((c) => c.file === "/usr/bin/osascript" && c.args.some((a) => a.includes("System Events"))).map((c) => c.args.filter((_, i) => c.args[i - 1] === "-e"))
    expect(scripts.length).toBeGreaterThanOrEqual(3)
    for (const lines of scripts) {
      const guard = lines.findIndex((l) => l.includes('frontmost of process "Simulator"'))
      const keystroke = lines.findIndex((l) => /keystroke|key code/.test(l))
      expect(guard).toBeGreaterThan(-1)
      expect(guard).toBeLessThan(keystroke)
    }
    const text = scripts[0]!
    expect(text.indexOf("repeat with part in argv")).toBeLessThan(text.findIndex((l) => l.includes("frontmost of process")))
  })
  it("says the keys were not sent when the Simulator lost focus, and never reports a refused permission for it", async () => {
    const mac = fakeMac(booted)
    const run = vi.fn(async (file: string, args: string[], o?: never) => {
      if (file === "/usr/bin/osascript" && args.some((a) => a.includes("System Events"))) return { code: 1, stdout: Buffer.alloc(0), stderr: "execution error: Simulator is not frontmost (1001)", timedOut: false }
      return mac.run(file, args, o)
    })
    const service = createIosSimulatorService({ run: run as never, native: nativeFake({ trusted: async () => false }), workDir: dir, platform: "darwin", now: () => 1, sleep: async () => {} })
    expect(await service.exec({ action: "text", udid: IPHONE, text: "secret" })).toMatchObject({ ok: false, code: "IOS_FAILED", message: expect.stringContaining("nothing was typed") })
  })
  it("the idb path's rotate fallback uses the same guarded script", async () => {
    const { service, fake } = setup({ ...booted, idb: true }, nativeFake({ trusted: async () => false }))
    await service.exec({ action: "rotate", udid: IPHONE, direction: "right" })
    const call = fake.calls.filter((c) => c.file === "/usr/bin/osascript").at(-1)!
    expect(call.args.join("\n")).toContain('frontmost of process "Simulator"')
  })
  it("refuses a tap when two Simulator windows are open, or when the window does not match the screen", async () => {
    const many = nativeFake({ simulatorWindow: vi.fn(async () => ({ x: 0, y: 0, width: 400, height: 896, count: 2 })) })
    expect(await setup(booted, many).service.exec({ action: "tap", udid: IPHONE, x: 10, y: 10 })).toMatchObject({ ok: false, code: "UNSUPPORTED_ACTION", message: expect.stringContaining("More than one") })
    expect(many.mouse).not.toHaveBeenCalled()
    const odd = nativeFake({ simulatorWindow: vi.fn(async () => ({ x: 0, y: 0, width: 600, height: 700, count: 1 })) })
    expect(await setup(booted, odd).service.exec({ action: "swipe", udid: IPHONE, fromX: 10, fromY: 10, toX: 20, toY: 20 })).toMatchObject({ ok: false, code: "UNSUPPORTED_ACTION" })
    expect(odd.mouse).not.toHaveBeenCalled()
  })
  it("rotates with Command+arrow in the Simulator and forgets the cached screen size", async () => {
    const native = nativeFake()
    const { service } = setup(booted, native)
    expect(data(await service.exec({ action: "rotate", udid: IPHONE, direction: "left" })).inputPath).toBe("cgevent")
    expect(native.key).toHaveBeenCalledWith(123, 1 << 20)
  })
  it("volume keys are honestly unsupported", async () => {
    const { service } = setup({ ...booted, idb: true })
    expect(await service.exec({ action: "key", udid: IPHONE, key: "volume_up" })).toMatchObject({ ok: false, code: "UNSUPPORTED_ACTION" })
  })
  it("treats an iPad as 2x", async () => {
    const { service } = setup({ ...booted, idb: true, screen: { width: 1668, height: 2420 } })
    const tap = data(await service.exec({ action: "tap", udid: IPAD, x: 834, y: 1210 }))
    expect(tap.point).toEqual({ x: 417, y: 605 })
  })
})

describe("apps", () => {
  const booted = { states: { [IPHONE]: "Booted" } }
  it("launches a bundle id and opens links, refusing local and script addresses", async () => {
    const { service } = setup(booted)
    expect(data(await service.exec({ action: "launch", udid: IPHONE, bundleId: "com.example.demo" }))).toEqual({ bundleId: "com.example.demo", pid: 4321 })
    expect((await service.exec({ action: "openUrl", udid: IPHONE, url: "https://example.com" })).ok).toBe(true)
    expect(await service.exec({ action: "openUrl", udid: IPHONE, url: "file:///etc/passwd" })).toMatchObject({ ok: false, code: "BAD_INPUT" })
  })
  it("takes an uploaded build piece by piece, unpacks it, installs and launches it, then cleans up", async () => {
    const { service, fake } = setup(booted)
    const piece = (offset: number, text: string, done = false) => service.exec({ action: "upload", name: "gora-1.zip", offset, content: Buffer.from(text).toString("base64url"), done })
    expect(data(await piece(0, "PK-first-"))).toEqual({ received: 9, done: false })
    expect(data(await piece(9, "second", true))).toEqual({ received: 15, done: true })
    expect((await stat(join(dir, "inbox", "gora-1.zip"))).size).toBe(15)
    const installed = data(await service.exec({ action: "install", udid: IPHONE, name: "gora-1.zip" }))
    expect(installed).toMatchObject({ bundleId: "com.example.demo", name: "Demo", launched: true, pid: 4321 })
    const verbs = fake.calls.filter((c) => c.args[0] === "simctl").map((c) => c.args[1])
    expect(verbs.indexOf("install")).toBeLessThan(verbs.indexOf("launch"))
    expect(await readdir(join(dir, "inbox"))).toEqual([])
    expect(await readdir(join(dir, "tmp"))).toEqual([])
  })
  it("refuses an out-of-order piece, a bad name, and a build that was never uploaded", async () => {
    const { service } = setup(booted)
    await service.exec({ action: "upload", name: "gora-2.zip", offset: 0, content: "QUJD" })
    expect(await service.exec({ action: "upload", name: "gora-2.zip", offset: 99, content: "QUJD" })).toMatchObject({ ok: false, code: "BAD_INPUT" })
    expect(await service.exec({ action: "upload", name: "../evil.zip", offset: 0, content: "QUJD" })).toMatchObject({ ok: false, code: "BAD_INPUT" })
    expect(await service.exec({ action: "install", udid: IPHONE, name: "never.zip" })).toMatchObject({ ok: false, code: "BUILD_NOT_FOUND" })
  })
  it("refuses a zip with paths that climb out, before unpacking anything", async () => {
    const { service, fake } = setup({ ...booted, zipEntries: ["Demo.app/Info.plist", "../../.zshrc"] })
    await service.exec({ action: "upload", name: "gora-3.zip", offset: 0, content: "QUJD" })
    expect(await service.exec({ action: "install", udid: IPHONE, name: "gora-3.zip" })).toMatchObject({ ok: false, code: "BUILD_INVALID" })
    expect(fake.calls.some((c) => c.file === "/usr/bin/ditto")).toBe(false)
  })
  it("refuses symlink and special entries, odd names and oversized unpacked builds before unpacking", async () => {
    const cases: [string, Parameters<typeof setup>[0]][] = [
      ["symlink", { zipEntries: ["Demo.app/", "x"], zipModes: { x: "l" } }],
      ["device file", { zipEntries: ["Demo.app/", "x"], zipModes: { x: "c" } }],
      ["newline in a name", { zipEntries: ["Demo.app/", "a\n../b"] }],
      ["control character", { zipEntries: ["Demo.app/", "a\u0007b"] }],
      ["bomb", { zipEntries: ["Demo.app/", "Demo.app/a", "Demo.app/b"], zipEntryBytes: 400 * 1024 ** 2 }],
      ["unparseable listing", { zipLong: "Archive:  x.zip\n???? garbage line" }],
    ]
    for (const [label, options] of cases) {
      const { service, fake } = setup({ ...booted, ...options })
      await service.exec({ action: "upload", name: "gora-z.zip", offset: 0, content: "QUJD" })
      expect(await service.exec({ action: "install", udid: IPHONE, name: "gora-z.zip" }), label).toMatchObject({ ok: false, code: "BUILD_INVALID" })
      expect(fake.calls.some((c) => c.file === "/usr/bin/ditto"), label).toBe(false)
    }
  })
  it("sweeps uploads nobody installed, caps the inbox, and keeps each scope's uploads apart", async () => {
    const { service, tick } = setup(booted)
    const up = (name: string, scope?: string) => service.exec({ action: "upload", name, offset: 0, content: "QUJD" }, undefined, scope)
    for (let i = 0; i < 6; i++) expect((await up(`gora-${i}.zip`)).ok).toBe(true)
    expect(await up("gora-6.zip")).toMatchObject({ ok: false, code: "BUILD_INVALID" })
    // the files were just written, so their age is measured against the real clock: age them
    const { utimes } = await import("node:fs/promises")
    for (const n of await readdir(join(dir, "inbox"))) await utimes(join(dir, "inbox", n), new Date(0), new Date(0))
    tick(0)
    expect((await up("gora-7.zip")).ok).toBe(true)
    expect(await readdir(join(dir, "inbox"))).toHaveLength(1)
    // a build uploaded under one grant is not there for another
    expect((await up("gora-8.zip", "grt-A")).ok).toBe(true)
    expect(await service.exec({ action: "install", udid: IPHONE, name: "gora-8.zip" }, undefined, "grt-B")).toMatchObject({ ok: false, code: "BUILD_NOT_FOUND" })
    expect((await service.exec({ action: "install", udid: IPHONE, name: "gora-8.zip" }, undefined, "grt-A")).ok).toBe(true)
  })
  it("a frame stream asks simctl for the device list only now and then, not for every frame", async () => {
    const { service, fake } = setup(booted)
    for (let i = 0; i < 5; i++) await service.frame(IPHONE)
    expect(fake.calls.filter((c) => c.args.join(" ") === "simctl list -j")).toHaveLength(1)
  })
  it("refuses a bundle id that starts with a dash", async () => {
    const { service } = setup(booted)
    expect(await service.exec({ action: "launch", udid: IPHONE, bundleId: "-x.y" })).toMatchObject({ ok: false, code: "BAD_INPUT" })
    expect((await service.exec({ action: "launch", udid: IPHONE, bundleId: "x-y.z" })).ok).toBe(true)
  })
  it("refuses a build for a real iPhone (not iphonesimulator)", async () => {
    const { service, fake } = setup(booted)
    fake.setPlist({ CFBundleIdentifier: "com.example.demo", CFBundleSupportedPlatforms: ["iPhoneOS"] })
    await service.exec({ action: "upload", name: "gora-4.zip", offset: 0, content: "QUJD" })
    expect(await service.exec({ action: "install", udid: IPHONE, name: "gora-4.zip" })).toMatchObject({ ok: false, code: "BUILD_INVALID", message: expect.stringContaining("real iPhone") })
  })
  it("reports simctl's own message when an install fails, and still cleans up", async () => {
    const { service } = setup({ ...booted, installFails: "Unable to install: bad signature in /Users/me/x" })
    await service.exec({ action: "upload", name: "gora-5.zip", offset: 0, content: "QUJD" })
    expect(await service.exec({ action: "install", udid: IPHONE, name: "gora-5.zip" })).toMatchObject({ ok: false, code: "SIMCTL_FAILED", message: expect.stringContaining("bad signature in ~/x") })
    expect(await readdir(join(dir, "inbox"))).toEqual([])
  })
})

describe("logs", () => {
  it("returns the newest lines of the last installed app, redacted, with the header dropped", async () => {
    const { service, fake } = setup({ states: { [IPHONE]: "Booted" } })
    await service.exec({ action: "launch", udid: IPHONE, bundleId: "com.example.demo" })
    const logs = data(await service.exec({ action: "logs", udid: IPHONE, lines: 10 }))
    expect(logs.lines).toEqual(["2026-12-03 10:00:00.1 Df Demo[4321:1] hello world", "2026-12-03 10:00:01.2 E  Demo[4321:1] Authorization: Bearer [secret]"])
    const spawn = fake.calls.find((c) => c.args[1] === "spawn")!
    expect(spawn.args).toContain('subsystem == "com.example.demo" OR processImagePath ENDSWITH "/Demo"')
    expect(spawn.args.slice(0, 5)).toEqual(["simctl", "spawn", IPHONE, "log", "show"])
  })
  it("filters, and a stream is a bounded `log stream`", async () => {
    const { service, fake } = setup({ states: { [IPHONE]: "Booted" } })
    expect(data(await service.exec({ action: "logs", udid: IPHONE, filter: "hello" })).lines).toHaveLength(1)
    await service.exec({ action: "logs", udid: IPHONE, mode: "stream", seconds: 3, bundleId: "com.example.demo" })
    expect(fake.calls.at(-1)!.args).toEqual(expect.arrayContaining(["log", "stream"]))
  })
})

describe("arguments", () => {
  it("rejects anything the schema does not know, so no program or path can be named", async () => {
    const { service } = setup()
    for (const bad of [{ action: "shell", cmd: "ls" }, { action: "boot", udid: "x; rm -rf /" }, { action: "launch", udid: IPHONE, bundleId: "a b" }, { action: "tap", udid: IPHONE, x: -1, y: 0 }])
      expect(await service.exec(bad as never)).toMatchObject({ ok: false, code: "BAD_INPUT" })
  })
  it("a cancelled call says so instead of hanging", async () => {
    const mac = fakeMac({ states: { [IPHONE]: "Booted" } })
    const controller = new AbortController()
    const run = vi.fn(async (file: string, args: string[], o?: { signal?: AbortSignal }) => { if (args[1] === "io") { controller.abort(); throw new Error("aborted") } return mac.run(file, args, o as never) })
    const service = createIosSimulatorService({ run: run as never, native: null, workDir: dir, platform: "darwin", now: () => 1, sleep: async () => {} })
    expect(await service.exec({ action: "screenshot", udid: IPHONE }, controller.signal)).toMatchObject({ ok: false, code: "IOS_FAILED", message: "Cancelled." })
  })
})
