// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { EMULATOR_IDLE_JOB, type EmulatorStatus } from "../../../../../shared/mobile-emulator"

vi.mock("../../../../lib/i18n", () => ({ useT: () => (key: string, vars?: Record<string, unknown>) => `${key}${vars ? JSON.stringify(vars) : ""}`, useLocale: () => "en" }))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const state = {
  status: null as EmulatorStatus | null,
  license: { ok: true, license: { id: "android-sdk-license", url: "https://developer.android.com/studio/terms", text: "Terms and Conditions\nThis is the Android Software Development Kit License Agreement", hash: "h", accepted: false } } as unknown,
  update: false,
  iphone: { pairedMac: false, runtimeCommand: "xcodebuild -downloadPlatform iOS" },
}
const install = vi.fn(); const cancel = vi.fn(); const remove = vi.fn()
vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ mobileEmulator: { status: { invalidate: vi.fn() }, license: { invalidate: vi.fn() } } }),
    mobileEmulator: {
      status: { useQuery: () => ({ data: state.status }) },
      license: { useQuery: () => ({ data: state.license, isLoading: false }) },
      check: { useQuery: () => ({ data: { ok: true, info: { updateAvailable: state.update, latest: {} } } }) },
      iphone: { useQuery: () => ({ data: state.iphone }) },
      install: { useMutation: () => ({ mutate: install, isPending: false }) },
      cancel: { useMutation: () => ({ mutate: cancel, isPending: false }) },
      remove: { useMutation: () => ({ mutate: remove, isPending: false }) },
    },
  },
}))

import { PhoneEmulatorPage, emulatorHeadline, kvmCommand } from "../phone-emulator-page"

const status = (over: Partial<EmulatorStatus> = {}): EmulatorStatus => ({
  available: true, rootless: true, rootDaemonAllowed: false, serviceUser: "gora", kvm: "ok", image: { name: "gora-android-ui35:20261017", present: false, sizeBytes: null },
  sdk: { source: "none", emulator: false, platformTools: false, systemImage: false }, installed: false, versions: {}, devicesRunning: 0,
  diskUsedBytes: 0, diskFreeBytes: 80 * 1024 ** 3, downloadBytes: null, license: { url: "https://developer.android.com/studio/terms", accepted: false }, job: { ...EMULATOR_IDLE_JOB }, ...over,
})
const installed = (over: Partial<EmulatorStatus> = {}) => status({ installed: true, image: { name: "x", present: true, sizeBytes: 1_114_935_642 }, sdk: { source: "managed", emulator: true, platformTools: true, systemImage: true }, diskUsedBytes: 4 * 1024 ** 3, license: { url: "u", accepted: true }, ...over })

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host)
  install.mockClear(); cancel.mockClear(); remove.mockClear()
  state.update = false; state.status = status(); delete (window as { iosSimulator?: unknown }).iosSimulator
  state.license = { ok: true, license: { id: "android-sdk-license", url: "https://developer.android.com/studio/terms", text: "Terms and Conditions\nThis is the Android Software Development Kit License Agreement", hash: "h", accepted: false } }
})
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = "" })
const render = () => act(() => root.render(<PhoneEmulatorPage />))
const q = (id: string) => document.querySelector(`[data-testid=${id}]`) as HTMLElement | null
const click = (id: string) => act(() => (q(id) as HTMLButtonElement).click())

describe("emulatorHeadline", () => {
  it("maps the state to the one word the top row shows", () => {
    expect(emulatorHeadline({ available: false, installed: false, job: EMULATOR_IDLE_JOB })).toBe("unavailable")
    expect(emulatorHeadline({ available: true, installed: false, job: { ...EMULATOR_IDLE_JOB, phase: "downloading" } })).toBe("busy")
    expect(emulatorHeadline({ available: true, installed: false, job: { ...EMULATOR_IDLE_JOB, phase: "failed" } })).toBe("failed")
    expect(emulatorHeadline({ available: true, installed: true, job: { ...EMULATOR_IDLE_JOB, phase: "failed" } })).toBe("installed")
    expect(emulatorHeadline({ available: true, installed: false, job: EMULATOR_IDLE_JOB })).toBe("missing")
  })
})

describe("Phone emulator settings", () => {
  it("not installed: Install opens the licence step first, nothing installs before «Принимаю»", () => {
    render()
    expect(q("pe-headline")?.textContent).toContain("mobileEmulator.headline.missing")
    click("pe-install")
    expect(install).not.toHaveBeenCalled()
    expect(q("pe-license")).not.toBeNull()
    expect(q("pe-license-link")?.getAttribute("href")).toBe("https://developer.android.com/studio/terms")
    expect(document.body.textContent).toContain("Android Software Development Kit License Agreement")
    click("pe-accept")
    expect(install).toHaveBeenCalledWith({ acceptLicense: true, licenseHash: "h" })
  })

  it("«Принимаю» is not available while the licence text has not loaded", () => {
    state.license = { ok: false, code: "OFFLINE", message: "x" }
    render()
    click("pe-install")
    expect((q("pe-accept") as HTMLButtonElement).disabled).toBe(true)
    expect(q("pe-license-error")).not.toBeNull()
    click("pe-accept")
    expect(install).not.toHaveBeenCalled()
  })

  it("a licence accepted before installs on one click, without the dialog", () => {
    state.status = status({ license: { url: "u", accepted: true } })
    render()
    click("pe-install")
    expect(q("pe-license")).toBeNull()
    expect(install).toHaveBeenCalledWith({ acceptLicense: false })
  })

  it("shows progress with step, size and a Cancel while installing", () => {
    state.status = status({ job: { ...EMULATOR_IDLE_JOB, phase: "downloading", component: "emulator", step: 2, steps: 4, bytes: 150 * 1024 ** 2, total: 337 * 1024 ** 2, bytesPerSec: 8 * 1024 ** 2, startedAt: 1 } })
    render()
    expect(q("pe-headline")?.textContent).toContain("mobileEmulator.headline.busy")
    expect(q("pe-install")).toBeNull()
    const text = q("pe-progress")?.textContent ?? ""
    expect(text).toContain("mobileEmulator.progress.step")
    expect(text).toContain("mobileEmulator.phase.downloading")
    expect(q("pe-progress")?.querySelector("[role=progressbar]")?.getAttribute("aria-valuenow")).toBe("45")
    click("pe-cancel")
    expect(cancel).toHaveBeenCalled()
  })

  it("installed: shows the facts and offers Remove (disabled while devices run); Update only when Google has newer pieces", () => {
    state.status = installed({ devicesRunning: 1 })
    render()
    expect(q("pe-headline")?.textContent).toContain("mobileEmulator.headline.installed")
    expect(q("pe-image")?.textContent).toContain("mobileEmulator.image.present")
    expect(q("pe-sdk")?.textContent).toContain("mobileEmulator.sdk.present")
    expect(q("pe-devices")?.textContent).toContain('"count":"1"')
    expect((q("pe-remove") as HTMLButtonElement).disabled).toBe(true)
    expect(q("pe-update")).toBeNull()
    act(() => root.unmount()); root = createRoot(host)
    state.status = installed(); state.update = true
    render()
    expect((q("pe-remove") as HTMLButtonElement).disabled).toBe(false)
    click("pe-update")
    expect(install).toHaveBeenCalledWith({ acceptLicense: false, update: true })
    click("pe-remove")
    expect(remove).toHaveBeenCalled()
  })

  it("a failed install says why and offers Retry", () => {
    state.status = status({ job: { ...EMULATOR_IDLE_JOB, phase: "failed", error: { code: "NO_SPACE", message: "9.0 GB needed, 2.0 GB free." } } })
    render()
    expect(q("pe-error")?.textContent).toContain("mobileEmulator.errors.NO_SPACE")
    expect(q("pe-error")?.textContent).toContain("9.0 GB needed")
    expect(q("pe-install")?.textContent).toContain("mobileEmulator.actions.retry")
  })

  it("KVM denied shows the one command to copy; the agent Docker missing says there is nowhere to install", () => {
    state.status = status({ kvm: "denied" })
    render()
    expect(q("pe-copy")?.textContent).toContain("setfacl -m u:gora:rw /dev/kvm")
    expect(q("pe-copy")?.textContent).toContain("/etc/udev/rules.d/65-gora-kvm.rules")
    act(() => root.unmount()); root = createRoot(host)
    state.status = status({ kvm: "denied", serviceUser: "svc-gora" })
    render()
    expect(q("pe-copy")?.textContent).toContain("u:svc-gora:rw")
    expect(q("pe-copy")?.textContent).not.toContain("u:gora:rw")
    act(() => root.unmount()); root = createRoot(host)
    state.status = status({ available: false })
    render()
    expect(q("pe-headline")?.textContent).toContain("mobileEmulator.headline.unavailable")
    expect(q("pe-install")).toBeNull()
  })

  it("iPhone section: outside the Mac app it says setup runs on the Mac; with the installer bridge it lists the Mac's state", async () => {
    render()
    expect(q("pe-iphone")?.textContent).toContain("mobileEmulator.iphone.onMacOnly")
    expect(q("pe-mac")?.textContent).toContain("mobileEmulator.iphone.macNone")
    act(() => root.unmount()); root = createRoot(host)
    ;(window as { iosSimulator?: unknown }).iosSimulator = { exec: async () => ({ ok: true, data: {} }), setup: async () => ({ ok: true, data: { xcode: { state: "missing", appInstalled: false }, runtimes: [], runtimeBytes: null, deviceTypes: [], devices: [], brew: { present: false }, idb: { companion: false, client: false }, accessibility: null, freeBytes: null, job: { kind: null, phase: "idle", percent: null, bytes: null, total: null, step: 0, steps: 0, stepLabel: null, startedAt: null, finishedAt: null, error: null, lines: [] }, commands: { selectXcode: "x", brewInstall: "y" } } }) }
    state.iphone = { pairedMac: true, runtimeCommand: "xcodebuild -downloadPlatform iOS" }
    await act(async () => { root.render(<PhoneEmulatorPage />) })
    expect(q("pe-mac")?.textContent).toContain("mobileEmulator.iphone.macPaired")
    expect(q("pe-xcode")?.textContent).toContain("xcodeState.missing")
    expect(q("pe-xcode-store")).not.toBeNull()
  })
})

describe("kvmCommand", () => {
  it("names the service user and refuses a name that is not a plain user name", () => {
    expect(kvmCommand("svc")).toContain("u:svc:rw")
    expect(kvmCommand("x; rm -rf /")).toContain("u:gora:rw")
  })
})

describe("root daemon override", () => {
  it("is shown as a warning only when it is set and the daemon is not rootless", () => {
    state.status = status({ rootDaemonAllowed: true, rootless: false })
    render()
    expect(q("pe-root-daemon")).not.toBeNull()
    act(() => root.unmount()); root = createRoot(host)
    state.status = status({ rootDaemonAllowed: true, rootless: true })
    render()
    expect(q("pe-root-daemon")).toBeNull()
  })
})
