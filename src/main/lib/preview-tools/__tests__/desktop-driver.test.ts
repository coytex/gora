import { describe, expect, it, vi } from "vitest"
import { DEFAULT_VIEWPORT } from "../../../../shared/preview-viewport"
import { PreviewControlError } from "../../preview-host/control"
import { checkAgentUrl, DesktopPreviewDriver, type AgentPreviewEvent, type DriverRegistry } from "../desktop-driver"

function fakeHost(overrides: Record<string, any> = {}) {
  let url = "http://localhost:5300/"
  const host: any = {
    control: { snapshot: vi.fn(async () => ({ lines: ['ref_1 button "Go"'], nodes: 1, truncated: false })), click: vi.fn(async () => {}), type: vi.fn(async () => {}), highlight: vi.fn(async () => {}), box: vi.fn(async () => ({ x: 1, y: 2, width: 3, height: 4 })) },
    pageInfo: vi.fn(async () => ({ url, title: "Home", ready: true })),
    capture: vi.fn(async () => ({ data: "UE5H", format: "png" as const })),
    counts: vi.fn(() => ({ console: 3, warnings: 1, errors: 2, network: 4, failedRequests: 1, badge: 3 })),
    entries: vi.fn(() => [{ id: 1, level: "error", text: "boom" }, { id: 2, level: "log", text: "hi" }]),
    currentViewport: vi.fn(() => DEFAULT_VIEWPORT),
    setViewport: vi.fn(async () => {}),
    reload: vi.fn(async () => {}),
    ...overrides,
  }
  return { host, setUrl: (next: string) => { url = next } }
}

function setup(attached = true, hostOverrides: Record<string, any> = {}) {
  const { host, setUrl } = fakeHost(hostOverrides)
  const events: AgentPreviewEvent[] = []
  let has = attached
  const registry: DriverRegistry = { has: () => has, get: () => host, emitAgent: (event) => { events.push(event) } }
  const driver = new DesktopPreviewDriver(registry, { sleep: async () => {}, settleMs: 0, attachWaitMs: 50, loadTimeoutMs: 200 })
  return { driver, host, events, setUrl, attach: () => { has = true } }
}

describe("checkAgentUrl", () => {
  it("accepts only loopback pages with a port and no credentials", () => {
    expect(checkAgentUrl("http://localhost:5300/a").ok).toBe(true)
    expect(checkAgentUrl("http://127.0.0.1:5173").ok).toBe(true)
    for (const bad of ["http://example.com:5300", "http://localhost/", "file:///etc/passwd", "javascript:alert(1)", "http://u:p@localhost:5300", "http://0.0.0.0:5300", "nonsense"]) {
      expect(checkAgentUrl(bad).ok, bad).toBe(false)
    }
  })
})

describe("DesktopPreviewDriver", () => {
  it("answers PREVIEW_NOT_OPEN for everything but open and status when the window has no preview", async () => {
    const { driver } = setup(false)
    for (const args of [
      { action: "snapshot", chatId: "c" }, { action: "click", chatId: "c", ref: "ref_1" }, { action: "console", chatId: "c" },
      { action: "screenshot", chatId: "c" }, { action: "resize", chatId: "c", preset: "phone" },
    ] as const) {
      expect(await driver.exec(args), args.action).toEqual({ ok: false, code: "PREVIEW_NOT_OPEN" })
    }
    expect(await driver.exec({ action: "status", chatId: "c" })).toEqual({ ok: true, data: { open: false } })
  })

  it("refuses an address outside localhost before touching the window", async () => {
    const { driver, events } = setup(false)
    expect(await driver.exec({ action: "open", chatId: "c", url: "https://evil.example/" })).toMatchObject({ ok: false, code: "PREVIEW_URL_REFUSED" })
    expect(events).toEqual([])
  })

  it("opens: asks the window to show the address, waits for the load and reports title, status and errors", async () => {
    const { driver, events, setUrl, host } = setup(true)
    host.entries = vi.fn(() => [{ id: 1, type: "Document", status: 200 }])
    let polls = 0
    host.pageInfo = vi.fn(async () => (++polls < 3 ? { url: "http://localhost:5300/", title: "Old", ready: true } : { url: "http://localhost:5300/app", title: "App", ready: true }))
    const result = await driver.exec({ action: "open", chatId: "c", url: "http://localhost:5300/app" })
    expect(events).toEqual([{ previewId: "c", kind: "open", url: "http://localhost:5300/app" }])
    expect(result).toMatchObject({ ok: true, data: { loaded: true, url: "http://localhost:5300/app", title: "App", status: 200, errors: { console: 2, network: 1 } } })
    expect(setUrl).toBeDefined()
  })

  it("reloads in place when the page is already on that address", async () => {
    const { driver, events, host } = setup(true)
    const result = await driver.exec({ action: "open", chatId: "c", url: "http://localhost:5300/" })
    expect(host.reload).toHaveBeenCalledWith(true)
    expect(events).toEqual([])
    expect(result).toMatchObject({ ok: true, data: { loaded: true } })
  })

  it("says so when the page never finishes loading", async () => {
    const { driver, host } = setup(true)
    host.pageInfo = vi.fn(async () => ({ url: "http://localhost:5300/", title: "", ready: false }))
    const result = await driver.exec({ action: "open", chatId: "c", url: "http://localhost:5300/other" })
    expect(result).toMatchObject({ ok: true, data: { loaded: false } })
  })

  it("asks a closed window to show the tab and waits for its preview; gives up with PREVIEW_NOT_OPEN", async () => {
    const closed = setup(false)
    expect(await closed.driver.exec({ action: "open", chatId: "c", url: "http://localhost:5300/" })).toEqual({ ok: false, code: "PREVIEW_NOT_OPEN" })
    expect(closed.events).toEqual([{ previewId: "c", kind: "open", url: "http://localhost:5300/" }])
  })

  it("maps control errors and a lost debugger to their codes", async () => {
    const { driver, host } = setup(true)
    host.control.click = vi.fn(async () => { throw new PreviewControlError("PREVIEW_STALE_REF", "gone") })
    expect(await driver.exec({ action: "click", chatId: "c", ref: "ref_1" })).toEqual({ ok: false, code: "PREVIEW_STALE_REF", message: "gone" })
    host.control.snapshot = vi.fn(async () => { throw new Error("preview debugger is not attached") })
    expect(await driver.exec({ action: "snapshot", chatId: "c" })).toEqual({ ok: false, code: "PREVIEW_NO_DEBUGGER" })
    host.control.snapshot = vi.fn(async () => { throw new Error("x".repeat(500)) })
    const failed = await driver.exec({ action: "snapshot", chatId: "c" })
    expect(failed).toMatchObject({ ok: false, code: "PREVIEW_FAILED" })
    if (!failed.ok) expect(failed.message!.length).toBeLessThanOrEqual(200)
  })

  it("refuses to read or drive a page that has left localhost, also after a click navigated away", async () => {
    const { driver, host, setUrl } = setup(true)
    setUrl("https://example.com/")
    for (const args of [{ action: "snapshot" }, { action: "screenshot" }, { action: "console" }, { action: "click", selector: "#a" }, { action: "type", selector: "#a", text: "x" }, { action: "highlight", selector: "#a" }] as const) {
      expect(await driver.exec({ chatId: "c", ...args } as any)).toMatchObject({ ok: false, code: "PREVIEW_URL_REFUSED" })
    }
    expect(host.control.click).not.toHaveBeenCalled()
    expect(host.control.type).not.toHaveBeenCalled()
    expect(await driver.exec({ action: "status", chatId: "c" })).toMatchObject({ ok: true })
    // A click on a local page that navigates out is reported as refused, not as a page state.
    const second = setup(true)
    second.host.control.click = vi.fn(async () => { second.setUrl("https://evil.example/") })
    expect(await second.driver.exec({ action: "click", chatId: "c", selector: "#go" })).toMatchObject({ ok: false, code: "PREVIEW_URL_REFUSED" })
  })

  it("snapshot, console, status", async () => {
    const { driver } = setup(true)
    expect(await driver.exec({ action: "snapshot", chatId: "c" })).toMatchObject({ ok: true, data: { nodes: 1, tree: 'ref_1 button "Go"', title: "Home" } })
    expect(await driver.exec({ action: "console", chatId: "c", errorsOnly: true, limit: 1 })).toMatchObject({ ok: true, data: { kind: "console", total: 2, shown: 1 } })
    expect(await driver.exec({ action: "status", chatId: "c" })).toMatchObject({ ok: true, data: { open: true, url: "http://localhost:5300/", ready: true } })
  })

  it("screenshot: viewport, whole page, one element; a huge PNG falls back to JPEG", async () => {
    const { driver, host } = setup(true)
    expect(await driver.exec({ action: "screenshot", chatId: "c" })).toMatchObject({ ok: true, data: { format: "png", imageBase64: "UE5H", mode: "viewport" } })
    await driver.exec({ action: "screenshot", chatId: "c", mode: "full" })
    expect(host.capture).toHaveBeenLastCalledWith({ full: true, clip: undefined })
    await driver.exec({ action: "screenshot", chatId: "c", mode: "element", ref: "ref_1" })
    expect(host.capture).toHaveBeenLastCalledWith({ full: false, clip: { x: 1, y: 2, width: 3, height: 4 } })
    host.capture = vi.fn(async (options: any) => (options.format === "jpeg" ? { data: "small", format: "jpeg" } : { data: "x".repeat(6_000_000), format: "png" }))
    expect(await driver.exec({ action: "screenshot", chatId: "c" })).toMatchObject({ ok: true, data: { format: "jpeg", imageBase64: "small" } })
    host.capture = vi.fn(async () => ({ data: "x".repeat(12_000_000), format: "png" }))
    expect(await driver.exec({ action: "screenshot", chatId: "c" })).toMatchObject({ ok: false, code: "PREVIEW_FAILED" })
  })

  it("click and type report the page state and error counters; type never echoes a password", async () => {
    const { driver, host } = setup(true)
    expect(await driver.exec({ action: "click", chatId: "c", selector: "#go" })).toMatchObject({ ok: true, data: { clicked: true, errors: { console: 2, network: 1 } } })
    expect(host.control.click).toHaveBeenCalledWith({ ref: undefined, selector: "#go" })
    expect(await driver.exec({ action: "type", chatId: "c", ref: "ref_2", text: "hello", submit: true })).toMatchObject({ ok: true, data: { typed: 5, submitted: true } })
    host.control.type = vi.fn(async () => { throw new PreviewControlError("PREVIEW_PASSWORD_FIELD", "Password field") })
    expect(await driver.exec({ action: "type", chatId: "c", ref: "ref_2", text: "hunter2" })).toMatchObject({ ok: false, code: "PREVIEW_PASSWORD_FIELD" })
  })

  it("resize applies the viewport to the host and tells the window, so the owner sees it", async () => {
    const { driver, host, events } = setup(true)
    const phone = await driver.exec({ action: "resize", chatId: "c", preset: "phone", scheme: "dark" })
    expect(phone).toMatchObject({ ok: true, data: { viewport: { preset: "phone", width: 1280, dpr: 3, scheme: "dark" } } })
    expect(host.setViewport).toHaveBeenCalledWith(expect.objectContaining({ preset: "phone", scheme: "dark" }))
    expect(events).toEqual([{ previewId: "c", kind: "viewport", viewport: expect.objectContaining({ preset: "phone" }) }])
    await driver.exec({ action: "resize", chatId: "c", width: 500, height: 700, dpr: 2 })
    expect(host.setViewport).toHaveBeenLastCalledWith(expect.objectContaining({ preset: "custom", width: 500, height: 700, dpr: 2 }))
  })

  it("highlight frames the element and sends the label to the window", async () => {
    const { driver, host, events } = setup(true)
    expect(await driver.exec({ action: "highlight", chatId: "c", ref: "ref_1", label: "Look here" })).toEqual({ ok: true, data: { highlighted: true, ms: 5000 } })
    expect(host.control.highlight).toHaveBeenCalledWith({ ref: "ref_1", selector: undefined }, 5000)
    expect(events).toEqual([{ previewId: "c", kind: "highlight", label: "Look here", ms: 5000 }])
  })
})
