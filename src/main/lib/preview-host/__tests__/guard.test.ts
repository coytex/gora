import { describe, expect, it, vi } from "vitest"
import { approveGuest, forgetGuest, guardPreviewSession, hardenWebviewAttach, installGuestPolicy, isApprovedGuest } from "../guard"

describe("webview attach", () => {
  const dirty = () => ({
    preload: "/x/preload.js",
    preloadURL: "file:///x",
    nodeIntegration: true,
    nodeIntegrationInSubFrames: true,
    contextIsolation: false,
    sandbox: false,
    webSecurity: false,
    allowRunningInsecureContent: true,
  })

  it("forces the locked-down preferences and drops the preload and popups", () => {
    const prefs: Record<string, unknown> = dirty()
    const params: Record<string, unknown> = { src: "http://localhost:3000", partition: "persist:preview:p1", allowpopups: "true", preload: "x", disablewebsecurity: "" }
    expect(hardenWebviewAttach(prefs, params)).toEqual({ ok: true })
    expect(prefs).toMatchObject({
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    })
    expect(prefs.preload).toBeUndefined()
    expect(prefs.preloadURL).toBeUndefined()
    expect(params.allowpopups).toBeUndefined()
    expect(params.preload).toBeUndefined()
    expect(params.disablewebsecurity).toBeUndefined()
  })

  it("accepts only the project's own partition", () => {
    for (const partition of [undefined, "persist:preview", "persist:main", "persist:preview:../x", "preview", ""]) {
      expect(hardenWebviewAttach(dirty(), { src: "http://localhost:3000", partition })).toEqual({ ok: false, reason: "partition" })
    }
  })

  it("refuses sources that are not http, https or blank", () => {
    for (const src of ["file:///etc/passwd", "javascript:alert(1)", "gora-asset://x", "chrome://settings"]) {
      expect(hardenWebviewAttach(dirty(), { src, partition: "persist:preview:p" })).toEqual({ ok: false, reason: "src" })
    }
    expect(hardenWebviewAttach(dirty(), { partition: "persist:preview:p" })).toEqual({ ok: true })
    expect(hardenWebviewAttach(dirty(), { src: "about:blank", partition: "persist:preview:p" })).toEqual({ ok: true })
  })

  it("tracks the approved guests", () => {
    expect(isApprovedGuest(991)).toBe(false)
    approveGuest(991)
    expect(isApprovedGuest(991)).toBe(true)
    forgetGuest(991)
    expect(isApprovedGuest(991)).toBe(false)
  })
})

function fakeGuest() {
  const handlers = new Map<string, (...args: any[]) => void>()
  let open: ((details: { url: string }) => { action: "deny" }) | null = null
  return {
    id: 1,
    handlers,
    loadURL: vi.fn(),
    isDestroyed: () => false,
    on: (event: string, listener: (...args: any[]) => void) => void handlers.set(event, listener),
    setWindowOpenHandler: (handler: (details: { url: string }) => { action: "deny" }) => void (open = handler),
    open: (url: string) => open!({ url }),
  }
}

describe("guest policy", () => {
  it("blocks navigation, redirects and frame loads to other schemes", () => {
    const guest = fakeGuest()
    installGuestPolicy(guest, { confirmAndOpenExternal: vi.fn() })
    for (const event of ["will-navigate", "will-redirect", "will-frame-navigate"]) {
      const bad = { url: "file:///etc/passwd", preventDefault: vi.fn() }
      guest.handlers.get(event)!(bad)
      expect(bad.preventDefault).toHaveBeenCalled()
      const good = { url: "http://localhost:3000/a", preventDefault: vi.fn() }
      guest.handlers.get(event)!(good)
      expect(good.preventDefault).not.toHaveBeenCalled()
    }
  })

  it("window.open: loopback stays in the tab, other sites ask, the rest is dropped; never a popup", () => {
    vi.useFakeTimers()
    const guest = fakeGuest()
    const confirm = vi.fn()
    installGuestPolicy(guest, { confirmAndOpenExternal: confirm })
    expect(guest.open("http://localhost:3000/b")).toEqual({ action: "deny" })
    vi.runAllTimers()
    expect(guest.loadURL).toHaveBeenCalledWith("http://localhost:3000/b")
    expect(guest.open("https://example.com/")).toEqual({ action: "deny" })
    expect(confirm).toHaveBeenCalledWith("https://example.com/")
    guest.open("javascript:alert(1)")
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(guest.loadURL).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })
})

describe("preview session", () => {
  it("refuses permission prompts (except the sanitized clipboard write) and downloads, once", () => {
    let request: ((...args: any[]) => void) | null = null
    let download: ((event: { preventDefault(): void }) => void) | null = null
    const session = {
      setPermissionRequestHandler: vi.fn((handler) => (request = handler)),
      setPermissionCheckHandler: vi.fn(),
      on: vi.fn((_event, listener) => (download = listener)),
    }
    guardPreviewSession(session)
    guardPreviewSession(session)
    expect(session.setPermissionRequestHandler).toHaveBeenCalledTimes(1)
    const answer = vi.fn()
    request!(null, "geolocation", answer)
    request!(null, "clipboard-sanitized-write", answer)
    expect(answer.mock.calls).toEqual([[false], [true]])
    const event = { preventDefault: vi.fn() }
    download!(event)
    expect(event.preventDefault).toHaveBeenCalled()
  })
})
