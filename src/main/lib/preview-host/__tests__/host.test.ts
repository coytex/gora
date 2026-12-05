import { EventEmitter } from "node:events"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_VIEWPORT, withPreset } from "../../../../shared/preview-viewport"
import { approveGuest, forgetGuest } from "../guard"
import { hotkeyAction, PreviewHost, type GuestWebContents } from "../host"
import { PreviewRegistry } from "../registry"

class FakeDebugger extends EventEmitter {
  attached = false
  sent: { method: string; params: any }[] = []
  failOn: string | null = null
  attach() {
    this.attached = true
  }
  detach() {
    this.attached = false
  }
  isAttached() {
    return this.attached
  }
  async sendCommand(method: string, params: any = {}) {
    if (this.failOn === method) throw new Error(`${method} failed`)
    this.sent.push({ method, params })
    return method === "Page.captureScreenshot" ? { data: "UE5H" } : {}
  }
  cdp(method: string, params: object) {
    this.emit("message", {}, method, params)
  }
}

function fakeWc(id = 7) {
  const wc = new EventEmitter() as EventEmitter & Record<string, any>
  wc.id = id
  wc.debugger = new FakeDebugger()
  wc.destroyed = false
  wc.isDestroyed = () => wc.destroyed
  wc.reload = vi.fn()
  wc.reloadIgnoringCache = vi.fn()
  wc.openDevTools = vi.fn()
  wc.session = { clearStorageData: vi.fn(async () => {}), clearCache: vi.fn(async () => {}) }
  return wc as unknown as GuestWebContents & EventEmitter & { debugger: FakeDebugger; destroyed: boolean }
}

async function started(isMac = true) {
  const wc = fakeWc()
  const host = new PreviewHost("chat-1", wc, isMac)
  host.setProxy("http://127.0.0.1:41234", 5173)
  await host.start()
  return { wc, host, dbg: wc.debugger }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe("PreviewHost", () => {
  it("attaches the debugger and enables the domains it needs", async () => {
    const { dbg } = await started()
    expect(dbg.attached).toBe(true)
    expect(dbg.sent.map((c) => c.method)).toEqual(expect.arrayContaining(["Runtime.enable", "Log.enable", "Network.enable"]))
    expect(dbg.sent.find((c) => c.method === "Network.enable")?.params).toEqual({ maxPostDataSize: 0 })
  })

  it("starts in no-debugger mode when the debugger cannot be attached", async () => {
    const wc = fakeWc()
    wc.debugger.failOn = "Runtime.enable"
    const host = new PreviewHost("c", wc, true)
    const detached = vi.fn()
    host.on("detached", detached)
    expect(await host.start()).toBe(false)
    expect(detached).toHaveBeenCalled()
  })

  it("records console messages and exceptions as redacted text with logical addresses", async () => {
    const { host, dbg } = await started()
    dbg.cdp("Runtime.consoleAPICalled", {
      type: "error",
      args: [{ type: "string", value: "fetch failed:" }, { type: "string", value: "http://127.0.0.1:41234/api?token=abc123" }],
      stackTrace: { callFrames: [{ url: "http://127.0.0.1:41234/src/app.js", lineNumber: 11 }] },
    })
    dbg.cdp("Runtime.exceptionThrown", { exceptionDetails: { text: "Uncaught", exception: { description: "TypeError: x\n    at http://127.0.0.1:41234/src/a.js:1:2" }, url: "http://127.0.0.1:41234/src/a.js", lineNumber: 0 } })
    dbg.cdp("Log.entryAdded", { entry: { source: "network", level: "error", text: "Failed to load resource: 404" } })
    dbg.cdp("Log.entryAdded", { entry: { source: "security", level: "warning", text: "mixed content" } })
    const entries = host.entries("console", false) as { level: string; text: string; source?: string }[]
    expect(entries.map((e) => e.level)).toEqual(["error", "exception", "warn"])
    const everything = JSON.stringify(entries)
    expect(everything).not.toContain("41234")
    expect(everything).not.toContain("abc123")
    expect(entries[0].text).toBe("fetch failed: http://localhost:5173/api?token=***")
    expect(entries[0].source).toBe("http://localhost:5173/src/app.js:12")
  })

  it("builds network entries without any request or response header it was not allowed", async () => {
    const { host, dbg } = await started()
    dbg.cdp("Network.requestWillBeSent", { requestId: "1", type: "Fetch", request: { method: "POST", url: "http://127.0.0.1:41234/api?key=sekret&q=1", headers: { Authorization: "Bearer topsecret", Cookie: "sid=1" } } })
    dbg.cdp("Network.responseReceived", { requestId: "1", type: "Fetch", response: { status: 500, statusText: "Err", headers: { "Set-Cookie": "sid=2", "Content-Type": "application/json" } } })
    dbg.cdp("Network.loadingFinished", { requestId: "1", encodedDataLength: 321 })
    dbg.cdp("Network.requestWillBeSent", { requestId: "2", request: { method: "GET", url: "data:image/png;base64," + "A".repeat(500) } })
    const entries = host.entries("network", false) as any[]
    expect(entries).toHaveLength(2)
    const dump = JSON.stringify(entries)
    for (const secret of ["topsecret", "sid=1", "sid=2", "sekret", "41234", "Set-Cookie", "Authorization"]) expect(dump).not.toContain(secret)
    expect(entries[0]).toMatchObject({ method: "POST", status: 500, size: 321, headers: { "content-type": "application/json" } })
    expect(entries[0].url).toBe("http://localhost:5173/api?key=***&q=1")
    expect(entries[1].url.length).toBeLessThan(80)
    expect(host.counts()).toMatchObject({ failedRequests: 1, badge: 1 })
  })

  it("moves the counters without streaming entries while the drawer is closed, and batches them when it is open", async () => {
    const { host, dbg } = await started()
    const counts = vi.fn()
    const batch = vi.fn()
    host.on("counts", counts)
    host.on("console-batch", batch)
    for (let i = 0; i < 300; i++) dbg.cdp("Runtime.consoleAPICalled", { type: "error", args: [{ type: "string", value: `e${i}` }] })
    vi.advanceTimersByTime(500)
    expect(batch).not.toHaveBeenCalled()
    expect(counts).toHaveBeenCalledTimes(1)
    expect(counts.mock.calls[0][0]).toMatchObject({ errors: 300, badge: 300 })

    host.setFeed(true)
    for (let i = 0; i < 300; i++) dbg.cdp("Runtime.consoleAPICalled", { type: "log", args: [{ type: "string", value: `l${i}` }] })
    expect(batch).not.toHaveBeenCalled()
    vi.advanceTimersByTime(250)
    expect(batch).toHaveBeenCalledTimes(1)
    expect(batch.mock.calls[0][0]).toHaveLength(200)
  })

  it("masks key-shaped secrets in console text", async () => {
    const { host, dbg } = await started()
    dbg.cdp("Runtime.consoleAPICalled", { type: "log", args: [{ type: "string", value: "auth header sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789" }] })
    const text = (host.entries("console", false) as { text: string }[])[0].text
    expect(text).not.toContain("abcdefghijklmnop")
  })

  it("starts a new page with a clean console, but not for in-page navigation or frames", async () => {
    const { host, wc, dbg } = await started()
    dbg.cdp("Runtime.consoleAPICalled", { type: "error", args: [{ type: "string", value: "a" }] })
    wc.emit("did-start-navigation", {}, "http://x/#h", true, true)
    wc.emit("did-start-navigation", {}, "http://x/f", false, false)
    expect(host.counts().errors).toBe(1)
    wc.emit("did-start-navigation", {}, "http://x/next", false, true)
    expect(host.counts().errors).toBe(0)
  })

  it("applies the viewport as CDP emulation and re-sends it on dom-ready", async () => {
    const { host, wc, dbg } = await started()
    dbg.sent.length = 0
    await host.setViewport(withPreset(DEFAULT_VIEWPORT, "phone"))
    expect(dbg.sent[0]).toEqual({
      method: "Emulation.setDeviceMetricsOverride",
      params: { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, screenWidth: 390, screenHeight: 844 },
    })
    expect(dbg.sent.map((c) => c.method)).toContain("Emulation.setUserAgentOverride")
    dbg.sent.length = 0
    wc.emit("dom-ready")
    await vi.advanceTimersByTimeAsync(0)
    expect(dbg.sent[0].method).toBe("Emulation.setDeviceMetricsOverride")
    await host.setViewport(DEFAULT_VIEWPORT)
    expect(dbg.sent.map((c) => c.method)).toContain("Emulation.clearDeviceMetricsOverride")
  })

  it("hard reload ignores the cache and turns the cache back on when the page has loaded", async () => {
    const { host, wc, dbg } = await started()
    dbg.sent.length = 0
    await host.reload(true)
    expect(dbg.sent[0]).toEqual({ method: "Network.setCacheDisabled", params: { cacheDisabled: true } })
    expect(wc.reloadIgnoringCache).toHaveBeenCalledTimes(1)
    wc.emit("did-stop-loading")
    await vi.advanceTimersByTimeAsync(0)
    expect(dbg.sent.at(-1)).toEqual({ method: "Network.setCacheDisabled", params: { cacheDisabled: false } })
    await host.reload(false)
    expect(wc.reload).toHaveBeenCalledTimes(1)
  })

  it("opens DevTools detached, takes a screenshot and clears the project's site data", async () => {
    const { host, wc, dbg } = await started()
    host.openDevTools()
    expect(wc.openDevTools).toHaveBeenCalledWith({ mode: "detach" })
    expect(await host.screenshot(true)).toBe("UE5H")
    expect(dbg.sent.at(-1)).toEqual({ method: "Page.captureScreenshot", params: { format: "png", captureBeyondViewport: true, fromSurface: true } })
    await host.clearData()
    expect(wc.session.clearStorageData).toHaveBeenCalled()
    expect(wc.session.clearCache).toHaveBeenCalled()
  })

  it("reports a crash and a lost debugger, and detaches on dispose", async () => {
    const { host, wc, dbg } = await started()
    const crash = vi.fn()
    const detached = vi.fn()
    host.on("crash", crash)
    host.on("detached", detached)
    wc.emit("render-process-gone", {}, { reason: "oom" })
    expect(crash).toHaveBeenCalledWith("oom")
    dbg.emit("detach", {}, "target closed")
    expect(detached).toHaveBeenCalledWith("target closed")
    host.dispose()
    expect(dbg.attached).toBe(false)
    expect(dbg.listenerCount("message")).toBe(0)
    expect(wc.listenerCount("before-input-event")).toBe(0)
  })

  it("forwards the preview's hotkeys from the guest", async () => {
    const { host, wc } = await started()
    const seen: string[] = []
    host.on("hotkey", (action) => seen.push(action))
    const prevent = vi.fn()
    wc.emit("before-input-event", { preventDefault: prevent }, { type: "keyDown", key: "=", meta: true })
    wc.emit("before-input-event", { preventDefault: prevent }, { type: "keyDown", key: "Escape" })
    wc.emit("before-input-event", { preventDefault: prevent }, { type: "keyDown", key: "a", meta: true })
    expect(seen).toEqual(["zoom-in", "escape"])
    expect(prevent).toHaveBeenCalledTimes(1)
  })
})

describe("hotkeyAction", () => {
  const key = (input: Record<string, unknown>) => ({ type: "keyDown", key: "", ...input }) as Parameters<typeof hotkeyAction>[0]
  it("maps the preview's keys on macOS and on other systems", () => {
    expect(hotkeyAction(key({ key: "p", meta: true, alt: true }), true)).toEqual({ action: "toggle-panel", consume: true })
    expect(hotkeyAction(key({ key: "E", meta: true, shift: true }), true)).toEqual({ action: "pick", consume: true })
    expect(hotkeyAction(key({ key: "-", meta: true }), true)).toEqual({ action: "zoom-out", consume: true })
    expect(hotkeyAction(key({ key: "0", meta: true }), true)).toEqual({ action: "zoom-reset", consume: true })
    expect(hotkeyAction(key({ key: "Escape" }), true)).toEqual({ action: "escape", consume: false })
    expect(hotkeyAction(key({ key: "=", control: true }), false)).toEqual({ action: "zoom-in", consume: true })
  })
  it("matches the physical key: Option+P is reported as the letter π on macOS, ⌘⇧= is zoom in", () => {
    expect(hotkeyAction(key({ key: "π", code: "KeyP", meta: true, alt: true }), true)).toEqual({ action: "toggle-panel", consume: true })
    expect(hotkeyAction(key({ key: "É", code: "KeyE", meta: true, shift: true }), true)).toEqual({ action: "pick", consume: true })
    expect(hotkeyAction(key({ key: "+", code: "Equal", meta: true, shift: true }), true)).toEqual({ action: "zoom-in", consume: true })
    expect(hotkeyAction(key({ key: "_", code: "Minus", meta: true, shift: true }), true)).toBeNull()
  })
  it("ignores everything else, including ⌘⇧C (Open in: copy path) and key-up", () => {
    expect(hotkeyAction(key({ key: "c", meta: true, shift: true }), true)).toBeNull()
    expect(hotkeyAction(key({ key: "p", meta: true }), true)).toBeNull()
    expect(hotkeyAction(key({ key: "=", control: true }), true)).toBeNull()
    expect(hotkeyAction({ type: "keyUp", key: "=", meta: true }, true)).toBeNull()
  })
})

describe("PreviewRegistry", () => {
  it("attaches only guests that passed the webview guard, and forwards their events", async () => {
    const wc = fakeWc(42)
    const registry = new PreviewRegistry((id) => (id === 42 ? wc : null), true)
    await expect(registry.attach({ previewId: "p", webContentsId: 42 })).rejects.toThrow("not a preview webview")
    approveGuest(42)
    const events: any[] = []
    registry.events.on("event", (event) => events.push(event))
    expect(await registry.attach({ previewId: "p", webContentsId: 42, proxyOrigin: "http://127.0.0.1:1", port: 3000 })).toEqual({ debugger: true })
    wc.debugger.cdp("Runtime.consoleAPICalled", { type: "error", args: [{ type: "string", value: "x" }] })
    vi.advanceTimersByTime(300)
    expect(events.find((event) => event.type === "counts")).toMatchObject({ previewId: "p", payload: { errors: 1 } })
    expect(registry.has("p")).toBe(true)
    registry.detach("p")
    expect(registry.has("p")).toBe(false)
    expect(() => registry.get("p")).toThrow()
    await expect(registry.attach({ previewId: "p", webContentsId: 43 })).rejects.toThrow()
    forgetGuest(42)
  })

  it("a second attach for the same preview replaces the first", async () => {
    const a = fakeWc(1)
    const b = fakeWc(2)
    const registry = new PreviewRegistry((id) => (id === 1 ? a : b), true)
    approveGuest(1)
    approveGuest(2)
    await registry.attach({ previewId: "p", webContentsId: 1 })
    await registry.attach({ previewId: "p", webContentsId: 2 })
    expect(a.debugger.attached).toBe(false)
    expect(b.debugger.attached).toBe(true)
    expect(registry.get("p").webContentsId).toBe(2)
    b.destroyed = true
    ;(b as unknown as EventEmitter).emit("destroyed")
    expect(registry.has("p")).toBe(false)
    forgetGuest(1)
    forgetGuest(2)
  })
})
