// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { IOS_IDLE_JOB, type IosSetupArgs, type IosSetupJob, type IosSetupOutcome, type IosSetupState } from "../../../../../shared/executor-protocol"

vi.mock("../../../../lib/i18n", () => ({ useT: () => (key: string, vars?: Record<string, unknown>) => `${key}${vars ? JSON.stringify(vars) : ""}`, useLocale: () => "en" }))
const toastError = vi.fn()
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: (...a: unknown[]) => toastError(...a) } }))
const iphone = { pairedMac: true, runtimeCommand: "xcodebuild -downloadPlatform iOS" }
vi.mock("../../../../lib/trpc", () => ({ trpc: { mobileEmulator: { iphone: { useQuery: () => ({ data: iphone }) } } } }))

import { IphoneSection } from "../iphone-section"

const RT = "com.apple.CoreSimulator.SimRuntime.iOS-18-2"
const TYPE = "com.apple.CoreSimulator.SimDeviceType.iPhone-16-Pro"
const GB = 1024 ** 3
const state = (over: Partial<IosSetupState> = {}): IosSetupState => ({
  xcode: { state: "ok", version: "Xcode 16.2", appInstalled: true, developerDir: "/Applications/Xcode.app/Contents/Developer" },
  runtimes: [{ identifier: RT, name: "iOS 18.2", version: "18.2", platform: "iOS", available: true }], runtimeBytes: 7 * GB,
  deviceTypes: [{ identifier: TYPE, name: "iPhone 16 Pro" }],
  devices: [{ udid: "A1B2C3D4-0000-4000-8000-000000000001", name: "iPhone 16", state: "Booted", runtime: RT, runtimeName: "iOS 18.2", available: true, isIphone: true }],
  brew: { present: true }, idb: { companion: true, client: true }, accessibility: true, freeBytes: 90 * GB, job: { ...IOS_IDLE_JOB },
  commands: { selectXcode: "sudo xcode-select -s /Applications/Xcode.app/Contents/Developer && sudo xcodebuild -license accept && sudo xcodebuild -runFirstLaunch", brewInstall: '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"' },
  ...over,
})
const job = (over: Partial<IosSetupJob>): IosSetupJob => ({ ...IOS_IDLE_JOB, ...over })

let current: IosSetupState
let reply: (args: IosSetupArgs) => IosSetupOutcome
const setup = vi.fn(async (args: IosSetupArgs) => reply(args))
let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host)
  current = state(); setup.mockClear(); toastError.mockClear()
  reply = () => ({ ok: true, data: current })
  ;(window as { iosSimulator?: unknown }).iosSimulator = { exec: vi.fn(), setup }
})
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ""; delete (window as { iosSimulator?: unknown }).iosSimulator })
const render = async () => { await act(async () => { root.render(<IphoneSection />) }) }
const q = (id: string) => host.querySelector(`[data-testid=${id}]`) as HTMLElement | null
const click = async (id: string) => { await act(async () => { q(id)!.click() }) }
const last = () => setup.mock.calls.at(-1)![0]

describe("iPhone settings section", () => {
  it("outside the Mac app: only the pairing line and the note that setup runs on the Mac", async () => {
    delete (window as { iosSimulator?: unknown }).iosSimulator
    await render()
    expect(q("pe-iphone")!.textContent).toContain("mobileEmulator.iphone.onMacOnly")
    expect(q("pe-xcode")).toBeNull()
  })
  it("everything ready: green rows, runtime and its size, simulators list with state, disk line, no install buttons", async () => {
    await render()
    expect(q("pe-xcode")!.textContent).toContain("xcodeState.ok")
    expect(q("pe-runtime")!.textContent).toContain("iOS 18.2")
    expect(q("pe-idb")!.textContent).toContain("idbState.ok")
    expect(q("pe-ax")!.textContent).toContain("accessibilityState.on")
    expect(q("pe-sim-row")!.textContent).toContain("iPhone 16")
    expect(q("pe-sim-state")!.textContent).toContain("stateBooted")
    expect(q("pe-ios-disk")!.textContent).toContain("diskFree")
    for (const id of ["pe-xcode-store", "pe-runtime-download", "pe-idb-install", "pe-ax-open", "pe-job"]) expect(q(id)).toBeNull()
    expect(q("pe-sim-create")).not.toBeNull()
  })
  it("no Xcode: the App Store button with the size note, and the check-again button", async () => {
    current = state({ xcode: { state: "missing", appInstalled: false }, runtimes: [], devices: [], deviceTypes: [] })
    await render()
    expect(q("pe-xcode")!.textContent).toContain("xcodeState.missing")
    expect(q("pe-xcode-note")!.textContent).toContain("xcodeMissingNote")
    expect(q("pe-runtime-download")).toBeNull()
    expect(q("pe-iphone")!.textContent).toContain("runtimeNeedsXcode")
    await click("pe-xcode-store")
    expect(last()).toEqual({ action: "openXcodeStore" })
    await click("pe-recheck")
    expect(last()).toEqual({ action: "probe" })
  })
  it("Command Line Tools selected: the exact sudo command is shown to copy, nothing is run by Gora", async () => {
    current = state({ xcode: { state: "select", appInstalled: true, developerDir: "/Library/Developer/CommandLineTools" }, runtimes: [], devices: [], deviceTypes: [] })
    await render()
    expect(q("pe-xcode")!.textContent).toContain("xcodeState.select")
    expect(q("pe-xcode-note")!.textContent).toContain("xcodeSelectNote")
    expect(q("pe-copy")!.textContent).toContain("sudo xcode-select -s /Applications/Xcode.app/Contents/Developer")
    expect(setup.mock.calls.every(([a]) => a.action === "probe")).toBe(true)
  })
  it("Xcode without a runtime: the download button with the estimate, and it starts the job", async () => {
    current = state({ runtimes: [], runtimeBytes: null, devices: [], deviceTypes: [] })
    await render()
    expect(q("pe-runtime")!.textContent).toContain("runtimeNone")
    expect(q("pe-runtime-note")!.textContent).toContain("runtimeNote")
    await click("pe-runtime-download")
    // nothing starts on the first click: the size and the free disk are confirmed first
    expect(setup.mock.calls.some((c) => c[0].action === "startRuntimeDownload")).toBe(false)
    expect(q("pe-confirm-runtime")!.textContent).toContain("confirmRuntime")
    expect(q("pe-confirm-runtime")!.textContent).toContain("free")
    await click("pe-confirm-runtime-no")
    expect(q("pe-confirm-runtime")).toBeNull()
    await click("pe-runtime-download")
    await click("pe-confirm-runtime-go")
    expect(last()).toEqual({ action: "startRuntimeDownload" })
    expect(q("pe-confirm-runtime")).toBeNull()
  })
  it("the confirmation warns when the disk is nearly full", async () => {
    current = state({ runtimes: [], runtimeBytes: null, devices: [], deviceTypes: [], freeBytes: 5 * GB })
    await render()
    await click("pe-runtime-download")
    expect(q("pe-confirm-runtime")!.textContent).toContain("confirmRuntimeLow")
  })
  it("the section carries the settings anchor the deep links scroll to", async () => {
    await render()
    expect(q("pe-iphone")!.getAttribute("data-settings-section")).toBe("iphone")
    delete (window as { iosSimulator?: unknown }).iosSimulator
    act(() => root.unmount()); root = createRoot(host)
    await render()
    expect(q("pe-iphone")!.getAttribute("data-settings-section")).toBe("iphone")
  })
  it("a running download shows the percentage, sizes and a cancel button that cancels", async () => {
    current = state({ runtimes: [], devices: [], deviceTypes: [], job: job({ kind: "runtime", phase: "running", percent: 42.4, bytes: 2 * GB, total: 5 * GB, stepLabel: "Downloading iOS 18.2 Simulator", startedAt: Date.now() - 60_000 }) })
    await render()
    expect(q("pe-job")!.getAttribute("data-phase")).toBe("running")
    expect(q("pe-job-line")!.textContent).toContain("42%")
    expect(q("pe-job-line")!.textContent).toContain("job.bytes")
    expect(q("pe-job")!.querySelector("[role=progressbar]")!.getAttribute("aria-valuenow")).toBe("42.4")
    expect(q("pe-runtime-download")).toBeNull()
    await click("pe-job-cancel")
    expect(last()).toEqual({ action: "cancelJob" })
  })
  it("a failed or cancelled download shows its error and a retry; the log opens on demand", async () => {
    current = state({ runtimes: [], devices: [], deviceTypes: [], job: job({ kind: "runtime", phase: "failed", error: "network connection was lost", lines: ["a", "b"] }) })
    await render()
    expect(q("pe-job-error")!.textContent).toContain("network connection was lost")
    expect(q("pe-runtime-download")!.textContent).toContain("mobileEmulator.iphone.retry")
    expect(q("pe-job-log")).toBeNull()
    await click("pe-job-log-toggle")
    expect(q("pe-job-log")!.textContent).toBe("a\nb")
  })
  it("creating a simulator sends the chosen model and the newest runtime", async () => {
    await render()
    await click("pe-sim-create")
    expect(last()).toEqual({ action: "createDevice", deviceType: TYPE, runtime: RT })
  })
  it("idb: with Homebrew it installs as a job with steps; without Homebrew it shows the official command to copy and installs nothing", async () => {
    current = state({ idb: { companion: false, client: false } })
    await render()
    expect(q("pe-idb")!.textContent).toContain("idbState.missing")
    await click("pe-idb-install")
    expect(setup.mock.calls.some((c) => c[0].action === "startIdbInstall")).toBe(false)
    expect(q("pe-confirm-idb")!.textContent).toContain("confirmIdb")
    await click("pe-confirm-idb-go")
    expect(last()).toEqual({ action: "startIdbInstall" })
    act(() => root.unmount()); root = createRoot(host)
    current = state({ idb: { companion: true, client: false }, brew: { present: false } })
    await render()
    expect(q("pe-idb")!.textContent).toContain("idbState.partial")
    expect(q("pe-idb-install")).toBeNull()
    expect(q("pe-brew-note")).not.toBeNull()
    expect(q("pe-copy")!.textContent).toContain("Homebrew/install")
  })
  it("a running idb install shows the step and log", async () => {
    current = state({ idb: { companion: false, client: false }, job: job({ kind: "idb", phase: "running", step: 2, steps: 2, stepLabel: "pip3 install --user fb-idb", lines: ["Collecting fb-idb"] }) })
    await render()
    expect(q("pe-job")!.getAttribute("data-kind")).toBe("idb")
    expect(q("pe-job-line")!.textContent).toContain("job.step")
    expect(q("pe-job-line")!.textContent).toContain("pip3 install --user fb-idb")
    expect(q("pe-idb-install")).toBeNull()
  })
  it("Accessibility off: the button opens System Settings through the Mac", async () => {
    current = state({ accessibility: false })
    await render()
    expect(q("pe-ax")!.textContent).toContain("accessibilityState.off")
    await click("pe-ax-open")
    expect(last()).toEqual({ action: "openAccessibility" })
  })
  it("a refused action is reported with its own text", async () => {
    reply = (args) => (args.action === "createDevice" ? { ok: false, code: "NEEDS_RUNTIME" } : { ok: true, data: current })
    await render()
    await click("pe-sim-create")
    expect(toastError).toHaveBeenCalledWith("mobileEmulator.iphone.errors.NEEDS_RUNTIME")
  })
  it("re-reads the Mac when the owner comes back to the window", async () => {
    await render()
    const before = setup.mock.calls.length
    await act(async () => { window.dispatchEvent(new Event("focus")) })
    expect(setup.mock.calls.length).toBe(before + 1)
  })
})
