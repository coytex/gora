// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { IosDeviceInfo, IosExecArgs, IosExecOutcome } from "../../../../../shared/executor-protocol"
import type { IosFrameEvent, IosSimulatorBridge } from "../../../../../shared/ios-simulator-bridge"

const openIphoneSettings = vi.fn()
vi.mock("../../../status-bar/status-bar-actions", () => ({ openIphoneSettings: () => openIphoneSettings(), openPhoneEmulatorSettings: vi.fn() }))
const pack = vi.fn()
const piece = vi.fn()
vi.mock("../../../../lib/i18n", () => ({ useT: () => (key: string, vars?: Record<string, unknown>) => `${key}${vars ? JSON.stringify(vars) : ""}`, useLocale: () => "en" }))
vi.mock("../../../../lib/trpc", () => ({
  trpc: { mobilePreview: { iosBuilds: { useQuery: () => ({ data: { builds: [{ path: "ios/build/Debug-iphonesimulator/Demo.app", modifiedAt: 1 }] }, isLoading: false }) } } },
  trpcClient: { mobilePreview: { iosPack: { mutate: (...a: unknown[]) => pack(...a) }, iosPiece: { mutate: (...a: unknown[]) => piece(...a) } } },
}))
vi.mock("sonner", () => {
  const toast = Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), loading: vi.fn(() => "t1") })
  return { toast }
})

import { IosScreen, IosToolbar, IosWebNote, PlatformSwitch, gestureOf, loadPlatform, savePlatform, useIosController, type IosController } from "../ios-device"

const dev = (over: Partial<IosDeviceInfo> & { udid: string; name: string }): IosDeviceInfo => ({ state: "Shutdown", runtime: "r", runtimeName: "iOS 18.2", available: true, isIphone: true, ...over })
const PRO = dev({ udid: "A1B2C3D4-0000-4000-8000-000000000001", name: "iPhone 16 Pro" })

function controller(over: Partial<IosController> = {}): IosController {
  return {
    chatId: "c1", hasBridge: true, phase: "off", devices: [PRO], device: PRO, setDeviceId: vi.fn(), inputPath: "idb", failure: null, frame: null, busy: false, bundleId: null,
    refresh: vi.fn(), start: vi.fn(), stop: vi.fn(), key: vi.fn(), rotate: vi.fn(), openUrl: vi.fn(), typeText: vi.fn(), tap: vi.fn(), swipe: vi.fn(), install: vi.fn(), screenshot: vi.fn(), exec: vi.fn(), ...over,
  } as IosController
}

let root: Root
let host: HTMLDivElement
beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove(); delete (window as { iosSimulator?: unknown }).iosSimulator; pack.mockReset(); piece.mockReset() })
const render = (node: React.ReactNode) => act(() => root.render(<>{node}</>))
const q = (id: string) => host.querySelector(`[data-testid=${id}]`) as HTMLElement | null

describe("PlatformSwitch", () => {
  it("shows Android and iPhone, the active one with its label, and reports the pick", () => {
    const onPlatform = vi.fn()
    render(<PlatformSwitch platform="android" onPlatform={onPlatform} />)
    expect(q("phone-platform-android")!.textContent).toContain("chat.mobile.platformAndroid")
    expect(q("phone-platform-ios")!.textContent).toBe("")
    expect(q("phone-platform-ios")!.getAttribute("aria-label")).toBe("chat.mobile.platformIphone")
    act(() => q("phone-platform-ios")!.click())
    expect(onPlatform).toHaveBeenCalledWith("ios")
  })
  it("remembers the choice, and survives blocked storage", () => {
    savePlatform("ios")
    expect(loadPlatform()).toBe("ios")
    const original = Object.getOwnPropertyDescriptor(window, "localStorage")!
    Object.defineProperty(window, "localStorage", { get() { throw new Error("blocked") }, configurable: true })
    expect(loadPlatform()).toBe("android")
    expect(() => savePlatform("ios")).not.toThrow()
    Object.defineProperty(window, "localStorage", original)
  })
})

describe("IosScreen empty states", () => {
  it("without the Mac door says so and offers the web version in an iPhone frame", () => {
    const onWebFallback = vi.fn()
    render(<IosScreen c={controller({ hasBridge: false, phase: "unavailable" })} onWebFallback={onWebFallback} />)
    expect(q("ios-no-mac")!.textContent).toContain("chat.mobile.ios.noMac")
    act(() => q("ios-web-fallback")!.click())
    expect(onWebFallback).toHaveBeenCalled()
  })
  it("no Xcode: the reason, a button that opens the iPhone settings (no command to copy), and the fallback", () => {
    openIphoneSettings.mockClear()
    render(<IosScreen c={controller({ phase: "failed", failure: { code: "NO_XCODE", message: "" } })} onWebFallback={vi.fn()} />)
    expect(q("ios-error")!.textContent).toContain("chat.mobile.ios.error.NO_XCODE")
    expect(q("ios-setup-step")).toBeNull()
    act(() => q("ios-open-settings")!.click())
    expect(openIphoneSettings).toHaveBeenCalledTimes(1)
    expect(q("ios-web-fallback")).not.toBeNull()
  })
  it("no runtime has its own step; other failures show the raw message and a retry, not the fallback", () => {
    render(<IosScreen c={controller({ phase: "failed", failure: { code: "NO_RUNTIME", message: "" } })} onWebFallback={vi.fn()} />)
    expect(q("ios-error")!.textContent).toContain("chat.mobile.ios.error.NO_RUNTIME")
    expect(q("ios-open-settings")).not.toBeNull()
    act(() => root.unmount()); root = createRoot(host)
    const c = controller({ phase: "failed", failure: { code: "SIMCTL_FAILED", message: "Unable to boot" } })
    render(<IosScreen c={c} onWebFallback={vi.fn()} />)
    expect(q("ios-error-raw")!.textContent).toContain("Unable to boot")
    expect(q("ios-web-fallback")).toBeNull()
    act(() => q("ios-retry")!.click())
    expect(c.refresh).toHaveBeenCalled()
  })
  it("off: a start button and the device menu; booting: the device's name", () => {
    const c = controller()
    render(<IosScreen c={c} onWebFallback={vi.fn()} />)
    act(() => q("ios-start")!.click())
    expect(c.start).toHaveBeenCalled()
    expect(q("ios-device-menu")).not.toBeNull()
    render(<IosScreen c={controller({ phase: "booting" })} onWebFallback={vi.fn()} />)
    expect(q("ios-booting")!.textContent).toContain("iPhone 16 Pro")
  })
  it("ready: the picture in a frame at the device's proportions, with the input path under it", () => {
    render(<IosScreen c={controller({ phase: "ready", frame: { url: "data:image/png;base64,AAAA", width: 1206, height: 2622 }, inputPath: "cgevent" })} onWebFallback={vi.fn()} />)
    expect((q("ios-image") as HTMLImageElement).src).toContain("data:image/png")
    expect(q("ios-frame")!.style.aspectRatio).toBe("1206 / 2622")
    expect(q("ios-input-note")!.textContent).toContain("chat.mobile.ios.input.cgevent")
    render(<IosScreen c={controller({ phase: "ready", frame: null, inputPath: "none" })} onWebFallback={vi.fn()} />)
    expect(q("ios-image")).toBeNull()
    expect(q("ios-input-note")!.className).toContain("text-warning")
  })
})

describe("gestures on the picture", () => {
  const frame = { width: 1206, height: 2622 }
  it("a press that barely moves is a tap in the picture's own pixels; a drag is a swipe with its time", () => {
    expect(gestureOf({ x: 600, y: 1300, t: 0 }, { x: 603, y: 1302, t: 80 }, frame)).toEqual({ kind: "tap", x: 600, y: 1300 })
    expect(gestureOf({ x: 600, y: 2000, t: 100 }, { x: 600, y: 700, t: 500 }, frame)).toEqual({ kind: "swipe", from: { x: 600, y: 2000 }, to: { x: 600, y: 700 }, durationMs: 400 })
    expect(gestureOf({ x: 0, y: 0, t: 0 }, { x: 900, y: 0, t: 5 }, frame)).toMatchObject({ kind: "swipe", durationMs: 120 })
  })
  it("pointer events on the screen become tap and swipe calls", () => {
    const c = controller({ phase: "ready", frame: { url: "data:image/png;base64,AAAA", width: 1000, height: 2000 } })
    render(<IosScreen c={c} onWebFallback={vi.fn()} />)
    const screen = q("ios-screen")!
    screen.getBoundingClientRect = () => ({ left: 0, top: 0, width: 500, height: 1000, right: 500, bottom: 1000, x: 0, y: 0, toJSON: () => ({}) })
    const fire = (type: string, x: number, y: number, time: number) => act(() => { const e = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true }) as MouseEvent & { pointerId?: number }; Object.defineProperty(e, "timeStamp", { value: time }); screen.dispatchEvent(e) })
    fire("pointerdown", 250, 500, 0); fire("pointerup", 250, 500, 50)
    expect(c.tap).toHaveBeenCalledWith(500, 1000)
    fire("pointerdown", 250, 800, 100); fire("pointerup", 250, 200, 400)
    expect(c.swipe).toHaveBeenCalledWith({ x: 500, y: 1600 }, { x: 500, y: 400 }, 300)
  })
})

describe("IosToolbar", () => {
  it("offers Home, Rotate, Install, Logs and More only once the device is ready, and Stop while it runs", () => {
    render(<IosToolbar c={controller({ phase: "off" })} panel="none" onPanel={vi.fn()} />)
    expect(q("ios-home")).toBeNull()
    expect(q("ios-stop")).toBeNull()
    const c = controller({ phase: "ready" })
    const onPanel = vi.fn()
    render(<IosToolbar c={c} panel="none" onPanel={onPanel} />)
    act(() => q("ios-home")!.click())
    expect(c.key).toHaveBeenCalledWith("home")
    act(() => q("ios-rotate")!.click())
    expect(c.rotate).toHaveBeenCalled()
    act(() => q("ios-logs")!.click())
    expect(onPanel).toHaveBeenCalledWith("logs")
    act(() => q("ios-stop")!.click())
    expect(c.stop).toHaveBeenCalled()
    // the toolbar has no Back or Recents: iOS has neither
    expect(host.querySelector("[data-testid=mobile-back]")).toBeNull()
  })
})

describe("IosWebNote", () => {
  it("says the web view is not iOS and can be dismissed", () => {
    const onClose = vi.fn()
    render(<IosWebNote onClose={onClose} />)
    expect(q("ios-web-note")!.textContent).toContain("chat.mobile.ios.webNote")
    act(() => (q("ios-web-note")!.querySelector("button") as HTMLButtonElement).click())
    expect(onClose).toHaveBeenCalled()
  })
})

function fakeBridge(devices: IosDeviceInfo[], over: { status?: IosExecOutcome; calls?: IosExecArgs[] } = {}) {
  const calls: IosExecArgs[] = over.calls ?? []
  const listeners = new Set<(e: IosFrameEvent) => void>()
  const bridge: IosSimulatorBridge = {
    setup: vi.fn(async () => ({ ok: false as const, code: "FAILED" as const })),
    exec: vi.fn(async (args: IosExecArgs): Promise<IosExecOutcome> => {
      calls.push(args)
      if (args.action === "status") return over.status ?? { ok: true, data: { inputPath: "idb", runtimes: 1 } }
      if (args.action === "list") return { ok: true, data: { devices } }
      if (args.action === "boot") { devices = devices.map((d) => (d.udid === args.udid ? { ...d, state: "Booted" } : d)); return { ok: true, data: {} } }
      if (args.action === "install") return { ok: true, data: { bundleId: "com.example.demo", name: "Demo" } }
      return { ok: true, data: {} }
    }),
    startFrames: vi.fn(async () => ({ ok: true as const, streamId: "fs-1" })),
    stopFrames: vi.fn(async () => {}),
    onFrame: (cb) => { listeners.add(cb); return () => listeners.delete(cb) },
  }
  return { bridge, calls, push: (e: IosFrameEvent) => listeners.forEach((l) => l(e)) }
}
const flush = async () => { for (let i = 0; i < 20; i++) await act(async () => { await Promise.resolve() }) }

function Harness({ onReady, viewing = true }: { onReady: (c: IosController) => void; viewing?: boolean }) {
  const c = useIosController("c1", { enabled: true, viewing })
  onReady(c)
  return null
}

describe("useIosController", () => {
  it("reads the Mac's status and devices, picks the iPhone, then boots it and streams frames", async () => {
    const fake = fakeBridge([dev({ udid: "A1B2C3D4-0000-4000-8000-000000000009", name: "iPad", isIphone: false }), PRO])
    window.iosSimulator = fake.bridge
    let c!: IosController
    render(<Harness onReady={(x) => { c = x }} />)
    await flush()
    expect(c.phase).toBe("off")
    expect(c.device!.name).toBe("iPhone 16 Pro")
    expect(c.inputPath).toBe("idb")
    await act(async () => { c.start() })
    await flush()
    expect(fake.calls.some((a) => a.action === "boot" && a.udid === PRO.udid)).toBe(true)
    expect(c.phase).toBe("ready")
    expect(fake.bridge.startFrames).toHaveBeenCalledWith(PRO.udid, 2)
    act(() => fake.push({ streamId: "fs-1", png: "AAAA", width: 10, height: 20, hash: "h" }))
    expect(c.frame).toEqual({ url: "data:image/png;base64,AAAA", width: 10, height: 20 })
    act(() => fake.push({ streamId: "other", png: "BBBB", width: 1, height: 1 }))
    expect(c.frame!.url).toContain("AAAA")
  })
  it("shows NO_XCODE from the status and lists nothing", async () => {
    const fake = fakeBridge([PRO], { status: { ok: true, data: { problem: "NO_XCODE", inputPath: "none" } } })
    window.iosSimulator = fake.bridge
    let c!: IosController
    render(<Harness onReady={(x) => { c = x }} />)
    await flush()
    expect(c.phase).toBe("failed")
    expect(c.failure).toMatchObject({ code: "NO_XCODE" })
    expect(fake.calls.some((a) => a.action === "list")).toBe(false)
  })
  it("with no Mac door it is simply unavailable and calls nothing", async () => {
    let c!: IosController
    render(<Harness onReady={(x) => { c = x }} />)
    await flush()
    expect(c.hasBridge).toBe(false)
    expect(c.phase).toBe("unavailable")
  })
  it("sends the build in the pieces the server cuts, then installs it", async () => {
    const fake = fakeBridge([{ ...PRO, state: "Booted" }])
    window.iosSimulator = fake.bridge
    pack.mockResolvedValue({ ok: true, token: "t".repeat(32), size: 10, build: "x.app", name: "gora-1.zip", pieces: 2 })
    piece.mockResolvedValueOnce({ ok: true, content: "QUJD", done: false, offset: 0 }).mockResolvedValueOnce({ ok: true, content: "REVG", done: true, offset: 4 })
    let c!: IosController
    render(<Harness onReady={(x) => { c = x }} />)
    await flush()
    expect(c.phase).toBe("ready")
    await act(async () => { c.install("ios/x.app") })
    await flush()
    expect(pack).toHaveBeenCalledWith({ chatId: "c1", path: "ios/x.app" })
    const sent = fake.calls.filter((a) => a.action === "upload")
    expect(sent).toMatchObject([{ name: "gora-1.zip", offset: 0, done: false }, { name: "gora-1.zip", offset: 4, done: true }])
    expect(fake.calls.at(-1)).toMatchObject({ action: "install", name: "gora-1.zip", udid: PRO.udid })
    expect(c.bundleId).toBe("com.example.demo")
  })
  it("a taps's refusal is a toast, not a failure card, and the picture stays", async () => {
    const fake = fakeBridge([{ ...PRO, state: "Booted" }])
    const baseExec = fake.bridge.exec as unknown as (args: IosExecArgs) => Promise<IosExecOutcome>
    window.iosSimulator = { ...fake.bridge, exec: vi.fn(async (args: IosExecArgs) => (args.action === "tap" ? { ok: false as const, code: "NO_INPUT_PATH" as const } : baseExec(args))) }
    const { toast } = await import("sonner")
    let c!: IosController
    render(<Harness onReady={(x) => { c = x }} />)
    await flush()
    await act(async () => { c.tap(10, 10) })
    await flush()
    expect(toast.error).toHaveBeenCalledWith("chat.mobile.ios.error.NO_INPUT_PATH")
    expect(c.phase).toBe("ready")
  })
})
