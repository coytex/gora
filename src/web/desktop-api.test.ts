// @vitest-environment jsdom
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"
import { installDocumentLifecycle } from "../renderer/features/diary/document-lifecycle"
import { isWebBuild } from "../renderer/lib/utils/platform"
import { DESKTOP_API_DECISIONS, EVENT_METHODS, createDesktopApiShim, installDesktopApiShim } from "./desktop-api"
import { EventHub, startWebEvents, type EventsClient } from "./events"

/** The top-level members of the preload's `exposeInMainWorld("desktopApi", { ... })` object. */
function preloadMembers(): string[] {
  const source = readFileSync(join(__dirname, "../preload/index.ts"), "utf8")
  const start = source.indexOf('contextBridge.exposeInMainWorld("desktopApi", {')
  const end = source.indexOf("\n})\n", start)
  const body = source.slice(start, end)
  const members = new Set<string>()
  for (const line of body.split("\n")) {
    const match = /^ {2}([A-Za-z][A-Za-z0-9]*)\s*[:(]/.exec(line)
    if (match) members.add(match[1]!)
  }
  return [...members]
}

describe("desktopApi shim", () => {
  it("has a decision for every member of the preload (add a method: decide it)", () => {
    const members = preloadMembers()
    expect(members.length).toBeGreaterThan(60)
    expect(members.filter((name) => !DESKTOP_API_DECISIONS[name])).toEqual([])
    expect(Object.keys(DESKTOP_API_DECISIONS).filter((name) => !members.includes(name))).toEqual([])
  })

  it("defines what the decisions say works or substitutes, and leaves hidden members to the renderer's own fallbacks", () => {
    const shim = createDesktopApiShim({ hub: new EventHub() })
    for (const [name, decision] of Object.entries(DESKTOP_API_DECISIONS)) {
      if (decision.handling === "works" || decision.handling === "substitute") expect(shim, name).toHaveProperty(name)
    }
    // Absent on purpose: the onboarding store, the updater UI and the Mac menus read absence as "not here".
    for (const name of ["updater", "getOnboarding", "updateOnboarding", "setUiLocale", "uiLang", "onShortcutNewAgent"]) {
      expect(shim, name).not.toHaveProperty(name)
    }
  })

  it("reports a platform without macOS chrome or a Windows title bar", () => {
    expect(createDesktopApiShim({ hub: new EventHub() }).platform).toBe("linux")
  })

  it("installs window.desktopApi and marks the page as the web build", () => {
    installDesktopApiShim({ hub: new EventHub() })
    expect(typeof window.desktopApi.openExternal).toBe("function")
    expect(isWebBuild()).toBe(true)
  })

  it("does not leave the page inert after the tab was hidden (the diary flush ends by itself)", async () => {
    installDesktopApiShim({ hub: new EventHub() })
    installDocumentLifecycle()
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" })
    document.dispatchEvent(new Event("visibilitychange"))
    expect(document.documentElement.inert).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(document.documentElement.inert).toBe(false)
  })

  it("maps every on* event to its runtime.events channel", () => {
    const hub = new EventHub()
    const shim = createDesktopApiShim({ hub }) as unknown as Record<string, (cb: (p: unknown) => void) => () => void>
    for (const [method, channel] of Object.entries(EVENT_METHODS)) {
      const seen: unknown[] = []
      const off = shim[method]!((payload) => seen.push(payload))
      hub.publish(channel, { n: 1 })
      off()
      hub.publish(channel, { n: 2 })
      expect(seen, method).toEqual([{ n: 1 }])
    }
    expect(Object.keys(EVENT_METHODS).every((name) => DESKTOP_API_DECISIONS[name]?.handling === "works")).toBe(true)
  })

  it("openExternal uses window.open with noopener and refuses other schemes", async () => {
    const open = vi.fn()
    const win = { document, navigator, open, addEventListener: () => {} } as never
    const shim = createDesktopApiShim({ hub: new EventHub(), win })
    await shim.openExternal!("https://example.com/x")
    await shim.openExternal!("file:///etc/passwd")
    expect(open).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledWith("https://example.com/x", "_blank", "noopener,noreferrer")
  })

  it("newWindow opens another tab with the window id and chat ids", async () => {
    const open = vi.fn(() => ({}))
    const win = { document, navigator, open, location: { pathname: "/" }, addEventListener: () => {} } as never
    const shim = createDesktopApiShim({ hub: new EventHub(), win, newWindowId: () => "w9" })
    expect(await shim.newWindow!({ chatId: "c1", subChatId: "s1" })).toEqual({ blocked: false })
    expect(open).toHaveBeenCalledWith("/?windowId=w9&chatId=c1&subChatId=s1", "_blank")
  })

  it("setWindowTitle sets the tab title, clipboard goes through navigator.clipboard", async () => {
    const writeText = vi.fn(async () => {})
    const win = { document, navigator: { clipboard: { writeText, readText: async () => "pasted" } }, addEventListener: () => {} } as never
    const shim = createDesktopApiShim({ hub: new EventHub(), win })
    await shim.setWindowTitle!("Чат")
    expect(document.title).toBe("Чат")
    await shim.clipboardWrite!("abc")
    expect(writeText).toHaveBeenCalledWith("abc")
    expect(await shim.clipboardRead!()).toBe("pasted")
  })

  it("claimChat is always granted", async () => {
    expect(await createDesktopApiShim({ hub: new EventHub() }).claimChat!("c")).toEqual({ ok: true })
  })
})

describe("server events bridge", () => {
  it("publishes runtime.events into the hub, resyncs on a gap", () => {
    const hub = new EventHub()
    const got: Array<[string, unknown]> = []
    for (const channel of ["chat:messages-changed", "runtime:events-resync"]) hub.on(channel, (payload) => got.push([channel, payload]))
    let handlers: { onData: (value: unknown) => void } | undefined
    const client: EventsClient = {
      subscription: (_path, _input, callbacks) => {
        handlers = callbacks
        return { unsubscribe() {} }
      },
    }
    startWebEvents(client, hub, () => {})
    handlers!.onData({ type: "replay", events: [], gap: false, lastSeq: 5 })
    handlers!.onData({ type: "event", event: { seq: 6, channel: "chat:messages-changed", payload: { chatId: "c" } } })
    handlers!.onData({ type: "event", event: { seq: 9, channel: "chat:messages-changed", payload: { chatId: "d" } } })
    expect(got[0]).toEqual(["chat:messages-changed", { chatId: "c" }])
    expect(got.some(([channel]) => channel === "runtime:events-resync")).toBe(true)
    expect(got.filter(([channel]) => channel === "chat:messages-changed")).toHaveLength(2)
  })
})
