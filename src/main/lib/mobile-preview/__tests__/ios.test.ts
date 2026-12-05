import { mkdir, mkdtemp, rm, writeFile, chmod, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import JSZip from "jszip"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { IosDeviceInfo, IosExecArgs, IosExecOutcome } from "../../../../shared/executor-protocol"
import { createMobileToolExecutor } from "../tools"
import { createIosToolExecutor, pickDevice, type IosTransport } from "../ios"
import { findIosBuild, packIosApp } from "../ios-build"

const dev = (over: Partial<IosDeviceInfo> & { udid: string; name: string }): IosDeviceInfo => ({ state: "Shutdown", runtime: "com.apple.CoreSimulator.SimRuntime.iOS-18-2", runtimeName: "iOS 18.2", available: true, isIphone: true, ...over })
const SE = dev({ udid: "A1B2C3D4-0000-4000-8000-000000000002", name: "iPhone SE (3rd generation)" })
const PRO = dev({ udid: "A1B2C3D4-0000-4000-8000-000000000001", name: "iPhone 16 Pro" })
const PAD = dev({ udid: "A1B2C3D4-0000-4000-8000-000000000003", name: "iPad Pro 11-inch (M4)", isIphone: false })

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "ios-tools-")) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

function fakeTransport(handlers: Partial<Record<IosExecArgs["action"], (args: any) => IosExecOutcome>> = {}, devices: IosDeviceInfo[] = [PAD, PRO, SE]) {
  const calls: IosExecArgs[] = []
  const transport: IosTransport = {
    available: () => true,
    exec: vi.fn(async (_ctx: unknown, args: IosExecArgs): Promise<IosExecOutcome> => {
      calls.push(args)
      const custom = handlers[args.action]
      if (custom) return custom(args)
      switch (args.action) {
        case "status": return { ok: true, data: { xcode: { ok: true }, inputPath: "idb", runtimes: 1 } }
        case "list": return { ok: true, data: { devices, runtimes: [] } }
        case "boot": return { ok: true, data: { udid: args.udid, state: "Booted" } }
        case "shutdown": return { ok: true, data: {} }
        case "screenshot": return { ok: true, data: { png: Buffer.from("PNGDATA").toString("base64"), width: 1206, height: 2622 } }
        case "upload": return { ok: true, data: { received: args.offset } }
        case "install": return { ok: true, data: { bundleId: "com.example.demo", name: "Demo", launched: true } }
        case "tap": case "swipe": case "text": case "key": return { ok: true, data: { inputPath: "idb" } }
        case "openUrl": return { ok: true, data: {} }
        case "logs": return { ok: true, data: { lines: ["line one", "token=abcdef0123456789abcdef0123456789 <b>"], count: 2 } }
        default: return { ok: true, data: {} }
      }
    }),
  }
  return { transport, calls }
}
async function makeApp(rel = "ios/build/Build/Products/Debug-iphonesimulator/Demo.app") {
  const app = join(root, rel)
  await mkdir(join(app, "Frameworks"), { recursive: true })
  await writeFile(join(app, "Info.plist"), "plist")
  await writeFile(join(app, "Demo"), "binary")
  await chmod(join(app, "Demo"), 0o755)
  await writeFile(join(app, "Frameworks", "a.dylib"), "lib")
  return app
}
const ctx = { parent: { chatId: "chat-1", runId: "run-1", subChatId: "s" }, provider: "claude-code" }
const target = () => ({ key: "proj-1", root })
function executor(transport: IosTransport | null, shots: string[] = []) {
  return createIosToolExecutor({ transport: () => transport, saveShot: async (_chat, bytes) => { shots.push(bytes.toString()); return "/shots/ios-1.png" }, tmpDir: root })
}

describe("pickDevice", () => {
  it("prefers the booted iPhone, then any iPhone, and matches names loosely", () => {
    expect(pickDevice([PAD, PRO, SE])!.name).toBe("iPhone 16 Pro")
    // a simulator the owner has booted is not taken unless it is named
    expect(pickDevice([PAD, PRO, { ...SE, state: "Booted" }])!.name).toBe("iPhone 16 Pro")
    expect(pickDevice([{ ...PRO, state: "Booted" }, { ...SE, state: "Booted" }])).toBeNull()
    expect(pickDevice([PAD, PRO, { ...SE, state: "Booted" }], "se")!.name).toBe("iPhone SE (3rd generation)")
    // and never one another project holds, even by name or UDID
    expect(pickDevice([PRO, SE], undefined, new Set([PRO.udid]))!.udid).toBe(SE.udid)
    expect(pickDevice([PRO, SE], PRO.udid, new Set([PRO.udid]))).toBeNull()
    expect(pickDevice([PRO, SE], "se")!.udid).toBe(SE.udid)
    expect(pickDevice([PRO, SE], PRO.udid.toLowerCase())!.name).toBe("iPhone 16 Pro")
    expect(pickDevice([PRO, SE], "Galaxy")).toBeNull()
    expect(pickDevice([{ ...PRO, available: false }])).toBeNull()
  })
})

describe("mobile_preview_start for ios", () => {
  it("boots the chosen simulator and says how input will work", async () => {
    const { transport, calls } = fakeTransport()
    const result = await executor(transport)("mobile_preview_start", { platform: "ios" }, ctx, target())
    expect(result).toMatchObject({ ok: true, platform: "ios", phase: "ready", device: { name: "iPhone 16 Pro" }, inputPath: "idb" })
    expect(calls.map((c) => c.action)).toEqual(["status", "list", "boot"])
  })
  it("warns that touch through the Simulator window is approximate", async () => {
    const { transport } = fakeTransport({ status: () => ({ ok: true, data: { xcode: { ok: true }, inputPath: "cgevent" } }) })
    const result = (await executor(transport)("mobile_preview_start", { platform: "ios" }, ctx, target())) as any
    expect(result.note).toContain("approximate")
  })
  it("fails with the right code and the web fallback when there is no Mac, no Xcode or no runtime", async () => {
    for (const code of ["NO_MAC", "NO_XCODE", "NO_RUNTIME", "NOT_GRANTED"] as const) {
      const { transport } = fakeTransport({ status: () => ({ ok: false, code }) })
      const result = (await executor(transport)("mobile_preview_start", { platform: "ios" }, ctx, target())) as any
      expect(result).toMatchObject({ ok: false, code, fallback: "web" })
      expect(result.error.length).toBeGreaterThan(20)
    }
    const { transport } = fakeTransport({ status: () => ({ ok: true, data: { problem: "NO_RUNTIME" } }) })
    expect(await executor(transport)("mobile_preview_start", { platform: "ios" }, ctx, target())).toMatchObject({ ok: false, code: "NO_RUNTIME" })
    expect(await executor(null)("mobile_preview_start", { platform: "ios" }, ctx, target())).toMatchObject({ ok: false, code: "NO_MAC", fallback: "web" })
  })
  it("answers NO_DEVICE for a name that matches nothing", async () => {
    const { transport } = fakeTransport()
    expect(await executor(transport)("mobile_preview_start", { platform: "ios", device: "Galaxy" }, ctx, target())).toMatchObject({ ok: false, code: "NO_DEVICE" })
  })
  it("stop shuts down only a simulator it booted itself", async () => {
    const { transport, calls } = fakeTransport()
    const run = executor(transport)
    await run("mobile_preview_start", { platform: "ios" }, ctx, target())
    expect(await run("mobile_preview_stop", { platform: "ios" }, ctx, target())).toMatchObject({ ok: true, phase: "off" })
    expect(calls.at(-1)!.action).toBe("shutdown")
    const booted = fakeTransport({}, [{ ...PRO, state: "Booted" }])
    const run2 = executor(booted.transport)
    await run2("mobile_preview_start", { platform: "ios", device: "16 Pro" }, ctx, target())
    expect(await run2("mobile_preview_stop", { platform: "ios" }, ctx, target())).toMatchObject({ ok: true, phase: "ready" })
    expect(booted.calls.some((c) => c.action === "shutdown")).toBe(false)
  })
})

describe("the other tools for ios", () => {
  it("screenshots are stored as files and the agent gets a path and the pixel size, never the bytes", async () => {
    const { transport } = fakeTransport()
    const shots: string[] = []
    const run = executor(transport, shots)
    await run("mobile_preview_start", { platform: "ios" }, ctx, target())
    const result = await run("mobile_screenshot", { platform: "ios" }, ctx, target())
    expect(result).toEqual({ ok: true, platform: "ios", path: "/shots/ios-1.png", width: 1206, height: 2622 })
    expect(shots).toEqual(["PNGDATA"])
  })
  it("taps by coordinates, refuses refs, and swipes by direction from the screen's size", async () => {
    const { transport, calls } = fakeTransport()
    const run = executor(transport)
    await run("mobile_preview_start", { platform: "ios" }, ctx, target())
    expect(await run("mobile_tap", { platform: "ios", x: 10, y: 20 }, ctx, target())).toMatchObject({ ok: true, inputPath: "idb" })
    expect(await run("mobile_tap", { platform: "ios", ref: "ref_3" }, ctx, target())).toMatchObject({ ok: false, code: "BAD_INPUT" })
    await run("mobile_swipe", { platform: "ios", direction: "up" }, ctx, target())
    expect(calls.find((c) => c.action === "swipe")).toMatchObject({ fromX: 603, fromY: 2098, toX: 603, toY: 524 })
  })
  it("maps keys and says plainly what iOS does not have", async () => {
    const { transport, calls } = fakeTransport()
    const run = executor(transport)
    await run("mobile_preview_start", { platform: "ios" }, ctx, target())
    await run("mobile_key", { platform: "ios", key: "power" }, ctx, target())
    expect(calls.at(-1)).toMatchObject({ action: "key", key: "lock" })
    expect(await run("mobile_key", { platform: "ios", key: "back" }, ctx, target())).toMatchObject({ ok: false, code: "UNSUPPORTED_ACTION" })
    expect(await run("mobile_snapshot", { platform: "ios" }, ctx, target())).toMatchObject({ ok: false, code: "UNSUPPORTED_ACTION" })
  })
  it("logs come back redacted, escaped and marked as data", async () => {
    const { transport } = fakeTransport()
    const run = executor(transport)
    await makeApp()
    await run("mobile_preview_start", { platform: "ios" }, ctx, target())
    await run("mobile_install_apk", { platform: "ios" }, ctx, target())
    const result = (await run("mobile_logcat", { platform: "ios", lines: 50 }, ctx, target())) as any
    expect(result.lines).toContain("<untrusted-app-content>")
    expect(result.lines).not.toContain("abcdef0123456789abcdef0123456789")
    expect(result.lines).toContain("&lt;b>")
  })
  it("reads logs only of apps this project installed", async () => {
    await makeApp()
    const { transport, calls } = fakeTransport()
    const run = executor(transport)
    await run("mobile_preview_start", { platform: "ios" }, ctx, target())
    expect(await run("mobile_logcat", { platform: "ios" }, ctx, target())).toMatchObject({ ok: false, code: "BAD_INPUT" })
    await run("mobile_install_apk", { platform: "ios" }, ctx, target())
    expect(await run("mobile_logcat", { platform: "ios", packageId: "com.apple.mobilesafari" }, ctx, target())).toMatchObject({ ok: false, code: "BAD_INPUT" })
    expect(calls.some((c) => c.action === "logs")).toBe(false)
    expect(await run("mobile_logcat", { platform: "ios" }, ctx, target())).toMatchObject({ ok: true })
    expect(calls.find((c) => c.action === "logs")).toMatchObject({ bundleId: "com.example.demo" })
  })
  it("never adopts a simulator that happens to be booted, and one project cannot take another's", async () => {
    const owner = { ...PRO, state: "Booted" as const }
    const { transport, calls } = fakeTransport({}, [owner, SE])
    const run = executor(transport)
    // not started: nothing is guessed from the booted simulator
    expect(await run("mobile_screenshot", { platform: "ios" }, ctx, { key: "A", root })).toMatchObject({ ok: false, code: "NOT_BOOTED" })
    expect(calls.some((c) => c.action === "screenshot")).toBe(false)
    // project A takes the free iPhone, project B cannot name it
    expect(await run("mobile_preview_start", { platform: "ios" }, ctx, { key: "A", root })).toMatchObject({ ok: true, device: { udid: SE.udid } })
    expect(await run("mobile_preview_start", { platform: "ios", device: SE.udid }, ctx, { key: "B", root })).toMatchObject({ ok: false, code: "NO_DEVICE", error: expect.stringContaining("another project") })
    expect(await run("mobile_preview_start", { platform: "ios" }, ctx, { key: "B", root })).toMatchObject({ ok: false, code: "NO_DEVICE" })
  })
  it("a simulator that is not started yet is asked for, not guessed", async () => {
    const { transport } = fakeTransport()
    expect(await executor(transport)("mobile_tap", { platform: "ios", x: 1, y: 1 }, ctx, target())).toMatchObject({ ok: false, code: "NOT_BOOTED" })
  })
  it("passes an unreachable Mac through with its code on every tool", async () => {
    const { transport } = fakeTransport({ list: () => ({ ok: false, code: "NO_MAC" }) })
    expect(await executor(transport)("mobile_preview_start", { platform: "ios" }, ctx, target())).toMatchObject({ ok: false, code: "NO_MAC" })
  })
})

describe("install", () => {
  it("finds the newest simulator .app, zips it with modes, uploads it in pieces and installs it", async () => {
    await makeApp()
    await makeApp("ios/build/Build/Products/Release-iphoneos/Device.app")
    const { transport, calls } = fakeTransport()
    const run = executor(transport)
    await run("mobile_preview_start", { platform: "ios" }, ctx, target())
    const result = await run("mobile_install_apk", { platform: "ios" }, ctx, target())
    expect(result).toMatchObject({ ok: true, platform: "ios", bundleId: "com.example.demo", launched: true, build: "ios/build/Build/Products/Debug-iphonesimulator/Demo.app" })
    const uploads = calls.filter((c) => c.action === "upload") as Extract<IosExecArgs, { action: "upload" }>[]
    expect(uploads.length).toBeGreaterThanOrEqual(1)
    expect(uploads[0]!.offset).toBe(0)
    expect(uploads.at(-1)!.done).toBe(true)
    const zip = await JSZip.loadAsync(Buffer.concat(uploads.map((u) => Buffer.from(u.content, "base64url"))))
    expect(Object.keys(zip.files).sort()).toEqual(["Demo.app/", "Demo.app/Demo", "Demo.app/Frameworks/", "Demo.app/Frameworks/a.dylib", "Demo.app/Info.plist"])
    expect(Number(zip.files["Demo.app/Demo"]!.unixPermissions) & 0o111).not.toBe(0)
    const install = calls.find((c) => c.action === "install") as Extract<IosExecArgs, { action: "install" }>
    expect(install.name).toBe(uploads[0]!.name)
    expect(install.name).toMatch(/^gora-[0-9a-f]{16}\.zip$/)
  })
  it("answers BUILD_NOT_FOUND with advice when the project has no simulator build", async () => {
    await makeApp("ios/build/Release-iphoneos/Device.app")
    const { transport } = fakeTransport()
    const run = executor(transport)
    await run("mobile_preview_start", { platform: "ios" }, ctx, target())
    expect(await run("mobile_install_apk", { platform: "ios" }, ctx, target())).toMatchObject({ ok: false, code: "BUILD_NOT_FOUND" })
  })
  it("refuses a path outside the project and a link", async () => {
    await makeApp()
    const outside = await mkdtemp(join(tmpdir(), "ios-out-"))
    await mkdir(join(outside, "Evil.app"))
    await symlink(join(outside, "Evil.app"), join(root, "link.app"))
    await expect(findIosBuild(root, "../" + outside.split("/").pop() + "/Evil.app")).rejects.toMatchObject({ code: "BUILD_INVALID" })
    await expect(findIosBuild(root, "link.app")).rejects.toMatchObject({ code: "BUILD_INVALID" })
    await rm(outside, { recursive: true, force: true })
  })
  it("skips symlinks inside the app instead of following them out", async () => {
    const app = await makeApp()
    const secret = join(root, "secret.txt")
    await writeFile(secret, "TOP SECRET")
    await symlink(secret, join(app, "leak.txt"))
    const out = join(root, "out.zip")
    await packIosApp(app, out)
    const zip = await JSZip.loadAsync(await (await import("node:fs/promises")).readFile(out))
    expect(Object.keys(zip.files).some((n) => n.includes("leak"))).toBe(false)
  })
  it("reports the Mac's refusal of a bad build", async () => {
    await makeApp()
    const { transport } = fakeTransport({ install: () => ({ ok: false, code: "BUILD_INVALID", message: "This is a build for a real iPhone" }) })
    const run = executor(transport)
    await run("mobile_preview_start", { platform: "ios" }, ctx, target())
    expect(await run("mobile_install_apk", { platform: "ios" }, ctx, target())).toMatchObject({ ok: false, code: "BUILD_INVALID", error: expect.stringContaining("real iPhone") })
  })
})

describe("routing in the shared tool executor", () => {
  const service = {} as never
  it("sends platform ios to the Mac half and everything else to the emulator, with the same project scoping", async () => {
    const ios = vi.fn(async () => ({ ok: true as const, platform: "ios" }))
    const run = createMobileToolExecutor({ service, targetOf: (chat) => (chat === "chat-1" ? { key: "p", root } : null), saveShot: async () => "x", ios: ios as never })
    expect(await run("mobile_tap", { platform: "ios", x: 1, y: 2 }, { parent: { chatId: "chat-1" } })).toMatchObject({ ok: true, platform: "ios" })
    expect(ios).toHaveBeenCalledWith("mobile_tap", expect.objectContaining({ platform: "ios", x: 1 }), expect.anything(), { key: "p", root })
    // a chat without a project has neither device
    expect(await run("mobile_tap", { platform: "ios", x: 1, y: 2 }, { parent: { chatId: "hub" } })).toMatchObject({ ok: false, code: "NOT_RUNNING" })
    expect(ios).toHaveBeenCalledTimes(1)
  })
  it("without an iOS half the answer is NO_MAC, and an unknown platform is rejected", async () => {
    const run = createMobileToolExecutor({ service, targetOf: () => ({ key: "p", root }), saveShot: async () => "x" })
    expect(await run("mobile_tap", { platform: "ios", x: 1, y: 2 }, { parent: { chatId: "c" } })).toMatchObject({ ok: false, code: "NO_MAC" })
    expect(await run("mobile_tap", { platform: "windows", x: 1, y: 2 }, { parent: { chatId: "c" } })).toMatchObject({ ok: false, code: "BAD_INPUT" })
  })
})
