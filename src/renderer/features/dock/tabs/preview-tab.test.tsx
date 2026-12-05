// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest"
import { liveWebviewUrl } from "./preview-tab"

afterEach(() => {
  document.body.innerHTML = ""
})

function hostWithWebview(getURL?: () => string) {
  const host = document.createElement("div")
  const webview = document.createElement("webview") as HTMLElement & { getURL?: () => string }
  if (getURL) webview.getURL = getURL
  host.appendChild(webview)
  return host
}

it("reads the address the webview is on", () => {
  expect(liveWebviewUrl(hostWithWebview(() => "http://localhost:5173/app?x=1"))).toBe("http://localhost:5173/app?x=1")
})

it("remembers a page on the server-preview proxy by its logical address, not the proxy's local port", async () => {
  const { rememberServerPreviewOrigin, proxiedPreviewUrl, serverPreviewPort } = await import("../../agents/ui/server-preview-urls")
  rememberServerPreviewOrigin("http://127.0.0.1:44000/", 3000)
  expect(liveWebviewUrl(hostWithWebview(() => "http://127.0.0.1:44000/dashboard?tab=1#top"))).toBe("http://localhost:3000/dashboard?tab=1#top")
  expect(liveWebviewUrl(hostWithWebview(() => "https://example.com/x"))).toBe("https://example.com/x")
  expect(serverPreviewPort("http://localhost:3000/a")).toBe(3000)
  expect(serverPreviewPort("http://127.0.0.1:5173")).toBe(5173)
  expect(serverPreviewPort("https://example.com:8443/")).toBeNull()
  expect(serverPreviewPort("http://localhost/")).toBeNull()
  expect(proxiedPreviewUrl("http://localhost:3000/a/b?c=1#d", "http://127.0.0.1:44000/")).toBe("http://127.0.0.1:44000/a/b?c=1#d")
})

it("ignores about:blank and a webview that is not ready", () => {
  expect(liveWebviewUrl(hostWithWebview(() => "about:blank"))).toBeNull()
  expect(liveWebviewUrl(hostWithWebview(() => ""))).toBeNull()
  expect(liveWebviewUrl(hostWithWebview())).toBeNull()
  expect(
    liveWebviewUrl(
      hostWithWebview(() => {
        throw new Error("The WebView must be attached to the DOM")
      }),
    ),
  ).toBeNull()
})

it("is null without a host or a webview", () => {
  expect(liveWebviewUrl(null)).toBeNull()
  expect(liveWebviewUrl(document.createElement("div"))).toBeNull()
})

// ---------------------------------------------------------------------------------------------
// The tab itself: mounts on the first show, unloads after ten minutes hidden, remembers the page
// ---------------------------------------------------------------------------------------------
import { Provider, createStore } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { beforeEach, describe, vi } from "vitest"
import { localPreviewUrlAtomFamily, previewViewportAtomFamily } from "../../agents/atoms"
import { dockChatContentAtomFamily, dockChatContentWriteAtom } from "../dock-atoms"
import { patchPreviewUrl } from "./chat-tab-store"
import { PREVIEW_UNLOAD_MS } from "./use-lazy-mount"

let liveUrl: string | null = null
let previewMounts = 0
let startAddress: string | null = null
let lastActive: boolean | undefined
vi.mock("../../agents/ui/local-preview", async () => {
  const { useAtomValue } = await import("jotai")
  const { localPreviewUrlAtomFamily } = await import("../../agents/atoms")
  return {
    LocalPreview: ({ chatId, active }: { chatId: string; active?: boolean }) => {
      lastActive = active
      // LocalPreview starts from this atom
      const address = useAtomValue(localPreviewUrlAtomFamily(chatId))
      React.useEffect(() => {
        previewMounts++
        startAddress = address
        // eslint-disable-next-line react-hooks/exhaustive-deps -- the address at the first render
      }, [])
      return (
        <div data-testid="local-preview" data-chat={chatId}>
          {React.createElement("webview", { ref: (el: (HTMLElement & { getURL?: () => string }) | null) => void (el && (el.getURL = () => liveUrl ?? "")) })}
        </div>
      )
    },
  }
})

// The phone mode talks to the server through tRPC; the tab only needs its controller and switch here.
let phoneAvailable = false
vi.mock("./mobile-device", () => ({
  useMobileController: () => ({ available: phoneAvailable, status: null }),
  PreviewModeSwitch: ({ onMode }: { onMode: (mode: "web" | "phone") => void }) => <button data-testid="mode-phone" onClick={() => onMode("phone")} />,
  MobileToolbar: () => <div data-testid="mobile-toolbar" />,
  MobileScreen: () => <div data-testid="mobile-screen" />,
  MobileInputRow: () => null,
  MobileLogcat: () => null,
}))
// The iPhone half lives in the Simulator of the Mac; the tab only needs its pieces here.
let platformChoice: "android" | "ios" = "android"
let iosOnThisMac = false
vi.mock("./ios-device", () => ({
  useIosController: () => ({ phase: "off", hasBridge: iosOnThisMac, device: null, devices: [] }),
  IosToolbar: () => <div data-testid="ios-toolbar" />,
  IosScreen: ({ onWebFallback }: { onWebFallback: () => void }) => <button data-testid="ios-screen" onClick={onWebFallback} />,
  IosLogs: () => null,
  IosWebNote: () => <div data-testid="ios-web-note" />,
  PlatformSwitch: ({ onPlatform }: { onPlatform: (platform: "android" | "ios") => void }) => <button data-testid="platform-ios" onClick={() => onPlatform("ios")} />,
  iosBridge: () => (iosOnThisMac ? {} : null),
  loadPlatform: () => platformChoice,
  savePlatform: () => {},
}))
vi.mock("../../../lib/runtime-target", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../../lib/runtime-target")>()), useRuntimeTarget: () => ({ target: { kind: "server" } }) as never }))

import { PreviewTab } from "./preview-tab"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe("PreviewTab", () => {
  let root: Root | null = null
  beforeEach(() => {
    liveUrl = null
    previewMounts = 0
    startAddress = null
    lastActive = undefined
    localStorage.clear()
    vi.useFakeTimers()
  })
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = null
    document.body.innerHTML = ""
    vi.useRealTimers()
  })

  async function render(visible: boolean, store = createStore()) {
    root ??= createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () =>
      root!.render(
        <Provider store={store}>
          <PreviewTab chatId="chat-1" visible={visible} />
        </Provider>,
      ),
    )
    return store
  }
  const preview = () => document.querySelector('[data-testid="local-preview"]')

  it("does not start the webview until the tab is shown", async () => {
    await render(false)
    expect(preview()).toBeNull()
    await render(true)
    expect(preview()).not.toBeNull()
  })

  it("tells the preview whether its pane is on screen: a kept but hidden pane is not a viewer", async () => {
    const store = createStore()
    await render(true, store)
    expect(lastActive).toBe(true)
    await render(false, store)
    expect(preview()).not.toBeNull()
    expect(lastActive).toBe(false)
  })

  it("shows the phone mode only on a server that offers it, and keeps the web preview mounted underneath", async () => {
    phoneAvailable = false
    await render(true)
    expect(document.querySelector('[data-testid="mode-phone"]')).toBeNull()
    phoneAvailable = true
    await render(true)
    expect(document.querySelector('[data-testid="mode-phone"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="mobile-screen"]')).toBeNull()
    const mountsBefore = previewMounts
    await act(async () => (document.querySelector('[data-testid="mode-phone"]') as HTMLButtonElement).click())
    expect(document.querySelector('[data-testid="mobile-screen"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="mobile-toolbar"]')).not.toBeNull()
    expect(preview()).not.toBeNull()
    expect(previewMounts).toBe(mountsBefore)
    expect(lastActive).toBe(false)
    phoneAvailable = false
  })

  it("iPhone: the platform switch opens the Simulator screen, and without a Simulator the web fallback returns to the web preview in the iPhone viewport with a note", async () => {
    phoneAvailable = true
    const store = await render(true)
    await act(async () => (document.querySelector('[data-testid="mode-phone"]') as HTMLButtonElement).click())
    expect(document.querySelector('[data-testid="mobile-screen"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="ios-screen"]')).toBeNull()
    await act(async () => (document.querySelector('[data-testid="platform-ios"]') as HTMLButtonElement).click())
    expect(document.querySelector('[data-testid="mobile-screen"]')).toBeNull()
    expect(document.querySelector('[data-testid="mobile-toolbar"]')).toBeNull()
    expect(document.querySelector('[data-testid="ios-toolbar"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="ios-web-note"]')).toBeNull()
    await act(async () => (document.querySelector('[data-testid="ios-screen"]') as HTMLButtonElement).click())
    expect(document.querySelector('[data-testid="ios-screen"]')).toBeNull()
    expect(store.get(previewViewportAtomFamily("chat-1")).preset).toBe("phone")
    expect(document.querySelector('[data-testid="ios-web-note"]')).not.toBeNull()
    phoneAvailable = false
  })

  it("on a Mac the iPhone mode is offered even when the server has no phone", async () => {
    iosOnThisMac = true
    await render(true)
    expect(document.querySelector('[data-testid="mode-phone"]')).not.toBeNull()
    iosOnThisMac = false
  })

  it("keeps the webview while the owner switches tabs, without reloading it", async () => {
    const store = createStore()
    await render(true, store)
    await render(false, store)
    await act(async () => void vi.advanceTimersByTime(PREVIEW_UNLOAD_MS - 1000))
    await render(true, store)
    expect(preview()).not.toBeNull()
    expect(previewMounts).toBe(1)
  })

  it("unloads after ten minutes hidden and saves the page the webview was on", async () => {
    liveUrl = "http://localhost:5173/settings"
    const store = await render(true)
    await render(false, store)
    await act(async () => void vi.advanceTimersByTime(PREVIEW_UNLOAD_MS))
    expect(preview()).toBeNull()
    expect(store.get(localPreviewUrlAtomFamily("chat-1"))).toBe("http://localhost:5173/settings")
  })

  it("keeps the saved address when the webview has no page to report", async () => {
    const store = createStore()
    store.set(localPreviewUrlAtomFamily("chat-1"), "http://localhost:4000")
    liveUrl = "about:blank"
    await render(true, store)
    await render(false, store)
    await act(async () => void vi.advanceTimersByTime(PREVIEW_UNLOAD_MS))
    expect(store.get(localPreviewUrlAtomFamily("chat-1"))).toBe("http://localhost:4000")
  })

  it("starts again after an unload, from the saved address", async () => {
    const store = await render(true)
    await render(false, store)
    await act(async () => void vi.advanceTimersByTime(PREVIEW_UNLOAD_MS))
    await render(true, store)
    expect(preview()).not.toBeNull()
    expect(previewMounts).toBe(2)
  })
  it("saves the page into the chat's record too, so it survives a restart", async () => {
    liveUrl = "http://localhost:5173/settings"
    const store = await render(true)
    await render(false, store)
    await act(async () => void vi.advanceTimersByTime(PREVIEW_UNLOAD_MS))
    expect(store.get(dockChatContentAtomFamily("chat-1")).preview?.url).toBe("http://localhost:5173/settings")
  })

  it("starts from the address remembered for the chat", async () => {
    const store = createStore()
    store.set(dockChatContentWriteAtom, { chatId: "chat-1", update: (prev) => patchPreviewUrl(prev, "http://localhost:4000/admin") })
    await render(true, store)
    expect(preview()).not.toBeNull()
    expect(startAddress).toBe("http://localhost:4000/admin")
    expect(previewMounts).toBe(1)
  })

  it("keeps the page when the dock unmounts the whole tab (its own ten-minute unload)", async () => {
    liveUrl = "http://localhost:5173/billing"
    const store = await render(true)
    await act(async () => root!.unmount())
    root = null
    expect(store.get(dockChatContentAtomFamily("chat-1")).preview?.url).toBe("http://localhost:5173/billing")
    expect(store.get(localPreviewUrlAtomFamily("chat-1"))).toBe("http://localhost:5173/billing")
  })
})
