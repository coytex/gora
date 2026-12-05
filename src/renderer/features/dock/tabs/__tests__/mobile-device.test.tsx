// @vitest-environment jsdom
import { Provider, createStore } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { MobileController } from "../mobile-device"

vi.mock("../../../../lib/i18n", () => ({ useT: () => (key: string, vars?: Record<string, unknown>) => `${key}${vars ? JSON.stringify(vars) : ""}`, useLocale: () => "en" }))
vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ mobilePreview: { status: { invalidate: vi.fn() } } }),
    preview: { project: { useQuery: () => ({ data: { projectId: "p1" } }) } },
    mobilePreview: {
      apks: { useQuery: () => ({ data: { apks: [{ path: "app/build/outputs/apk/debug/app-debug.apk", size: 3145728, modifiedAt: 1 }] }, isLoading: false }) },
      logcat: { useQuery: () => ({ data: { ok: true, lines: ["12-03 03:10:03.123  4821  4821 E App: boom", "12-03 03:10:04.456  4821  4877 I App: fine", "12-03 03:10:05.000  4821  4877 W App: careful"] } }) },
    },
  },
  trpcClient: {},
}))
const openSettings = vi.fn()
vi.mock("../../../status-bar/status-bar-actions", () => ({ openPhoneEmulatorSettings: () => openSettings() }))
vi.mock("../../../agents/ui/server-preview", () => ({ useServerPreviewProxy: (port: number | null) => ({ state: port ? { status: "ready", port, url: "http://127.0.0.1:44000/" } : { status: "idle" }, retry: vi.fn() }) }))

import { MobileInputRow, MobileLogcat, MobileScreen, MobileToolbar, PreviewModeSwitch, agoLabel, fitFrame, inlineItems, parseLogLine, streamUrl } from "../mobile-device"

function controller(over: Partial<MobileController> = {}): MobileController {
  return {
    chatId: "c1", available: true, installed: true, status: null, profile: "phone", setProfile: vi.fn(), failure: null, busy: false, crashed: false, markLogsSeen: vi.fn(),
    start: vi.fn(), stop: vi.fn(), key: vi.fn(), rotate: vi.fn(), openUrl: vi.fn(), typeText: vi.fn(), install: vi.fn(), screenshot: vi.fn(), ...over,
  }
}
const status = (over: object = {}) => ({ phase: "ready", profile: "phone", rotated: false, port: 20850, error: null, packageId: null, queuePosition: null, idleMinutes: 12, streamToken: "tok", uptimeSeconds: 5, stoppedBecause: null, limits: { maxDevices: 2, running: 1 }, ...over }) as never

let root: Root
let host: HTMLDivElement
beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

function render(node: React.ReactNode) {
  act(() => root.render(<Provider store={createStore()}>{node}</Provider>))
}

describe("MobileScreen", () => {
  it("offers a start button while off and starts the chosen size", () => {
    const c = controller({ status: status({ phase: "off", port: null }) })
    render(<MobileScreen c={c} chatId="c1" />)
    const button = host.querySelector("[data-testid=mobile-start]") as HTMLButtonElement
    expect(button.textContent).toContain("chat.mobile.start")
    // the size is a chip next to the button, not part of its label
    expect(button.textContent).not.toContain("profile")
    expect(host.querySelector("[data-testid=mobile-profile]")?.textContent).toContain("720×1440")
    act(() => button.click())
    expect(c.start).toHaveBeenCalled()
  })

  it("says the emulator is booting, without a frame", () => {
    render(<MobileScreen c={controller({ status: status({ phase: "booting", port: 20850 }) })} chatId="c1" />)
    expect(host.querySelector("[data-testid=mobile-booting]")?.textContent).toContain("chat.mobile.booting")
    expect(host.querySelector("[data-testid=mobile-webview]")).toBeNull()
  })

  it("shows the live device in a frame sized from the profile, flipped when rotated", () => {
    render(<MobileScreen c={controller({ status: status() })} chatId="c1" />)
    const frame = host.querySelector("[data-testid=mobile-frame]") as HTMLElement
    expect(frame.style.aspectRatio).toBe("720 / 1440")
    // the stream secret goes with the page address
    expect(host.querySelector("[data-testid=mobile-webview]")?.getAttribute("src")).toBe("http://127.0.0.1:44000/?token=tok")
    render(<MobileScreen c={controller({ status: status({ rotated: true }) })} chatId="c1" />)
    expect((host.querySelector("[data-testid=mobile-frame]") as HTMLElement).style.aspectRatio).toBe("1440 / 720")
  })

  it("keeps the bezel the same in both themes and rounds a tablet less", () => {
    render(<MobileScreen c={controller({ status: status() })} chatId="c1" />)
    const frame = host.querySelector("[data-testid=mobile-frame]") as HTMLElement
    expect(frame.className).toContain("bg-neutral-950")
    expect(frame.className).not.toContain("border-foreground")
    expect(frame.className).toContain("rounded-[26px]")
    render(<MobileScreen c={controller({ status: status({ profile: "tablet" }) })} chatId="c1" />)
    expect((host.querySelector("[data-testid=mobile-frame]") as HTMLElement).className).toContain("rounded-[14px]")
  })

  it("never opens the stream without its secret", () => {
    render(<MobileScreen c={controller({ status: status({ streamToken: null }) })} chatId="c1" />)
    expect(host.querySelector("[data-testid=mobile-webview]")).toBeNull()
  })

  it("says under the device which app runs, its size and when it stops, warning in the last two minutes", () => {
    render(<MobileScreen c={controller({ status: status({ packageId: "app.gora.mobile" }) })} chatId="c1" />)
    const line = host.querySelector("[data-testid=mobile-status-line]")!.textContent!
    expect(line).toContain("app.gora.mobile")
    expect(line).toContain("720×1440")
    expect(host.querySelector("[data-testid=mobile-stops-in]")?.className).not.toContain("text-warning")
    render(<MobileScreen c={controller({ status: status({ idleMinutes: 2 }) })} chatId="c1" />)
    expect(host.querySelector("[data-testid=mobile-stops-in]")?.className).toContain("text-warning")
    expect(host.querySelector("[data-testid=mobile-frame]")?.getAttribute("title")).toBeNull()
  })

  it("counts the boot seconds, and does not promise 40 seconds while queued", () => {
    render(<MobileScreen c={controller({ status: status({ phase: "booting", uptimeSeconds: 12 }) })} chatId="c1" />)
    expect(host.querySelector("[data-testid=mobile-booting]")?.textContent).toContain("chat.mobile.bootingFor")
    expect(host.textContent).toContain("chat.mobile.bootingHint")
    render(<MobileScreen c={controller({ status: status({ phase: "queued", queuePosition: 2 }) })} chatId="c1" />)
    expect(host.textContent).not.toContain("chat.mobile.bootingHint")
  })

  it("names a missing KVM as its own error, not a generic failure", () => {
    render(<MobileScreen c={controller({ status: status({ phase: "failed", port: null, error: { code: "NO_KVM", message: "x" } }) })} chatId="c1" />)
    expect(host.querySelector("[data-testid=mobile-error]")?.textContent).toBe("chat.mobile.error.NO_KVM")
  })

  it("for a setup code shows the owner's step to copy and a quiet re-check, no Retry and no Stop", () => {
    const c = controller({ status: status({ phase: "failed", port: null, error: { code: "NO_DOCKER", message: "x" } }) })
    render(<MobileScreen c={c} chatId="c1" />)
    expect(host.querySelector("[data-testid=mobile-setup-step]")?.textContent).toContain("chat.mobile.setup.NO_DOCKER")
    expect(host.querySelector("[data-testid=mobile-retry]")).toBeNull()
    expect(host.textContent).not.toContain("chat.mobile.stop")
    act(() => (host.querySelector("[data-testid=mobile-check-again]") as HTMLButtonElement).click())
    expect(c.start).toHaveBeenCalled()
  })

  it("not installed: says so and the button opens Settings at the emulator section instead of offering Start", () => {
    openSettings.mockClear()
    const c = controller({ installed: false, status: status({ phase: "off", port: null }) })
    render(<MobileScreen c={c} chatId="c1" />)
    expect(host.querySelector("[data-testid=mobile-not-installed]")?.textContent).toBe("chat.mobile.notInstalled.title")
    expect(host.querySelector("[data-testid=mobile-start]")).toBeNull()
    act(() => (host.querySelector("[data-testid=mobile-open-settings]") as HTMLButtonElement).click())
    expect(openSettings).toHaveBeenCalledTimes(1)
  })

  it("a start that answers NOT_INSTALLED shows the same card, not an error with a retry", () => {
    render(<MobileScreen c={controller({ failure: { code: "NOT_INSTALLED", message: "x" } })} chatId="c1" />)
    expect(host.querySelector("[data-testid=mobile-open-settings]")).not.toBeNull()
    expect(host.querySelector("[data-testid=mobile-retry]")).toBeNull()
  })

  it("installed (or not known yet): the Start button stays", () => {
    render(<MobileScreen c={controller({ installed: null, status: status({ phase: "off", port: null }) })} chatId="c1" />)
    expect(host.querySelector("[data-testid=mobile-start]")).not.toBeNull()
  })

  it("for a boot failure shows the raw emulator text in a mono block and a Retry", () => {
    const c = controller({ failure: { code: "BOOT_FAILED", message: "emulator: ERROR: x86_64 emulation requires hardware acceleration" } })
    render(<MobileScreen c={c} chatId="c1" />)
    expect(host.querySelector("[data-testid=mobile-error-raw] code")?.textContent).toContain("hardware acceleration")
    expect(host.querySelector("[data-testid=mobile-setup-step]")).toBeNull()
    act(() => (host.querySelector("[data-testid=mobile-retry]") as HTMLButtonElement).click())
    expect(c.start).toHaveBeenCalled()
  })

  it("explains when the server has no agent Docker", () => {
    render(<MobileScreen c={controller({ available: false })} chatId="c1" />)
    expect(host.textContent).toContain("chat.mobile.unavailable")
  })
})

describe("fitFrame", () => {
  it("fills the pane at the device's proportions, portrait and landscape", () => {
    expect(fitFrame({ width: 720, height: 1440 }, { width: 424, height: 800 })).toEqual({ width: 388, height: 776 })
    expect(fitFrame({ width: 1440, height: 720 }, { width: 424, height: 800 })).toEqual({ width: 400, height: 200 })
    expect(fitFrame({ width: 1440, height: 720 }, { width: 900, height: 300 })).toEqual({ width: 552, height: 276 })
  })
  it("falls back to the CSS size before the pane is measured", () => {
    expect(fitFrame({ width: 720, height: 1440 }, { width: 0, height: 0 })).toEqual({ height: "100%" })
  })
})

describe("MobileToolbar", () => {
  it("sends keys and rotation to the device and stops it", () => {
    const c = controller({ status: status() })
    render(<MobileToolbar c={c} panel="none" onPanel={vi.fn()} />)
    act(() => (host.querySelector("[data-testid=mobile-home]") as HTMLButtonElement).click())
    act(() => (host.querySelector("[data-testid=mobile-back]") as HTMLButtonElement).click())
    act(() => (host.querySelector("[data-testid=mobile-rotate]") as HTMLButtonElement).click())
    act(() => (host.querySelector("[data-testid=mobile-recents]") as HTMLButtonElement).click())
    expect(c.key).toHaveBeenNthCalledWith(1, "home")
    expect(c.key).toHaveBeenNthCalledWith(2, "back")
    expect(c.key).toHaveBeenNthCalledWith(3, "recents")
    expect(c.rotate).toHaveBeenCalled()
    act(() => (host.querySelector("[data-testid=mobile-stop]") as HTMLButtonElement).click())
    expect(c.stop).toHaveBeenCalled()
  })

  it("shows only what applies before the device is up: nothing when off, Size and Stop while it boots", () => {
    render(<MobileToolbar c={controller({ status: status({ phase: "off", port: null }) })} panel="none" onPanel={vi.fn()} />)
    expect(host.querySelector("[data-testid=mobile-home]")).toBeNull()
    expect(host.querySelector("[data-testid=mobile-stop]")).toBeNull()
    render(<MobileToolbar c={controller({ status: status({ phase: "booting" }) })} panel="none" onPanel={vi.fn()} />)
    expect(host.querySelector("[data-testid=mobile-home]")).toBeNull()
    expect(host.querySelector("[data-testid=mobile-profile]")).not.toBeNull()
    expect(host.querySelector("[data-testid=mobile-stop]")).not.toBeNull()
  })

  it("keeps Open link, Type text and Screenshot behind one «…» button", () => {
    render(<MobileToolbar c={controller({ status: status() })} panel="none" onPanel={vi.fn()} />)
    expect(host.querySelector("[data-testid=mobile-more]")).not.toBeNull()
    expect(host.querySelector("[aria-label='chat.mobile.openLink']")).toBeNull()
    expect(host.querySelector("[aria-label='chat.mobile.typeText']")).toBeNull()
    expect(host.querySelector("[aria-label='chat.mobile.screenshot']")).toBeNull()
  })

  it("opens the logcat panel, marks the crash seen, and dots the button for an unseen crash", () => {
    const onPanel = vi.fn()
    const c = controller({ status: status(), crashed: true })
    render(<MobileToolbar c={c} panel="none" onPanel={onPanel} />)
    expect(host.querySelector("[data-testid=mobile-crash-dot]")).not.toBeNull()
    act(() => (host.querySelector("[data-testid=mobile-logcat]") as HTMLButtonElement).click())
    expect(onPanel).toHaveBeenCalledWith("logcat")
    expect(c.markLogsSeen).toHaveBeenCalled()
    render(<MobileToolbar c={controller({ status: status(), crashed: false })} panel="none" onPanel={onPanel} />)
    expect(host.querySelector("[data-testid=mobile-crash-dot]")).toBeNull()
  })

  it("moves the optional controls into «…» as the dock narrows, never Size or Stop", () => {
    expect([...inlineItems(0)]).toEqual(["rotate", "install", "logcat", "recents"])
    expect([...inlineItems(300)]).toEqual(["rotate", "install", "logcat", "recents"])
    expect([...inlineItems(230)]).toEqual(["rotate"])
    expect([...inlineItems(262)]).toEqual(["rotate", "install", "logcat"])
    expect([...inlineItems(150)]).toEqual([])
  })
})

describe("log lines and small helpers", () => {
  it("shortens a threadtime line to time, level, tag and message", () => {
    expect(parseLogLine("12-03 03:10:03.123  4821  4821 E AndroidRuntime: FATAL EXCEPTION: main")).toEqual({ time: "03:10:03", level: "E", tag: "AndroidRuntime", message: "FATAL EXCEPTION: main" })
    expect(parseLogLine("--------- beginning of main")).toBeNull()
  })
  it("puts the stream secret into the page address", () => {
    expect(streamUrl("http://127.0.0.1:44000/", "abc")).toBe("http://127.0.0.1:44000/?token=abc")
    expect(streamUrl("http://127.0.0.1:44000/?x=1", "abc")).toBe("http://127.0.0.1:44000/?x=1&token=abc")
  })
  it("says how old a build is", () => {
    const now = 10_000_000_000
    expect(agoLabel(now - 20_000, now, "en", "just now")).toBe("just now")
    expect(agoLabel(now - 5 * 60_000, now, "en", "just now")).toMatch(/5/)
    expect(agoLabel(now - 3 * 3_600_000, now, "en", "just now")).toMatch(/3/)
  })
})

describe("input rows and logcat", () => {
  it("opens a typed link on Enter and clears the field", () => {
    const c = controller({ status: status() })
    render(<MobileInputRow kind="link" c={c} onClose={vi.fn()} />)
    const input = host.querySelector("[data-testid=mobile-input-link]") as HTMLInputElement
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      setter.call(input, "myapp://home")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    act(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })))
    expect(c.openUrl).toHaveBeenCalledWith("myapp://home")
  })

  it("lists short logcat lines (no date, pid or tid) with errors and warnings coloured", () => {
    render(<MobileLogcat chatId="c1" onClose={vi.fn()} />)
    const panel = host.querySelector("[data-testid=mobile-logcat-panel]")!
    expect(panel.textContent).toContain("03:10:03 E App: boom")
    expect(panel.textContent).not.toContain("4821")
    expect(panel.textContent).not.toContain("12-03")
    const rows = Array.from(panel.querySelectorAll("[title]")).filter((el) => el.textContent?.includes(" App: "))
    expect(rows[0]!.className).toContain("text-negative")
    expect(rows[1]!.className).toContain("text-muted-foreground")
    expect(rows[2]!.className).toContain("text-warning")
    // the full line stays in the tooltip
    expect(rows[0]!.getAttribute("title")).toContain("4821")
  })

  it("shows errors only, and clears what was already read", () => {
    render(<MobileLogcat chatId="c1" onClose={vi.fn()} />)
    const panel = () => host.querySelector("[data-testid=mobile-logcat-panel]")!.textContent!
    act(() => (host.querySelector("[data-testid=mobile-logcat-errors]") as HTMLButtonElement).click())
    expect(panel()).toContain("boom")
    expect(panel()).not.toContain("fine")
    act(() => (host.querySelector("[data-testid=mobile-logcat-errors]") as HTMLButtonElement).click())
    act(() => (host.querySelector("[data-testid=mobile-logcat-clear]") as HTMLButtonElement).click())
    expect(panel()).toContain("chat.mobile.logcatEmpty")
  })

  it("has a resize handle on its top edge", () => {
    render(<MobileLogcat chatId="c1" onClose={vi.fn()} />)
    expect(host.querySelector("[data-testid=mobile-logcat-resize]")).not.toBeNull()
  })

  it("the mode switch reports the chosen mode", () => {
    const onMode = vi.fn()
    render(<PreviewModeSwitch mode="web" onMode={onMode} />)
    act(() => (host.querySelector("[data-testid=preview-mode-phone]") as HTMLButtonElement).click())
    expect(onMode).toHaveBeenCalledWith("phone")
  })
})
