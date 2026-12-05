/**
 * `gora-asset://` in the browser.
 *
 * On the Mac the renderer puts `gora-asset://<id>` straight into `<img>`, `<video>`, `<audio>`, `<iframe>` and fetch(), and a
 * protocol handler in the main process adds the device token (src/main/runtime/electron/asset-protocol.ts). A browser
 * cannot add a header to an element's request. So an element gets `/assets/<id>?gt=<ticket>`: a short-lived read ticket
 * (src/web/tickets.ts, server: src/server/web-tickets.ts) instead of the token, and the browser loads it itself, with Range
 * for video and audio. fetch() keeps sending the credentials as headers. When the server has no tickets, an element falls
 * back to the phase-1 way: fetch with the token and give it a blob URL (no Range, whole file in memory).
 *
 * Mapping (same as the desktop handler): gora-asset://<id> -> /assets/<id>; gora-asset://files/raw|thumb?path=... ->
 * /files/raw|thumb?path=....
 */
import { authHeaders, type WebLogin } from "./session"
import type { TicketClient } from "./tickets"

export const ASSET_SCHEME = "gora-asset:"

/** The server path a `gora-asset://` URL stands for, or null when it is not one (or not valid). */
export function mapAssetUrl(value: string): string | null {
  if (!/^gora-asset:/i.test(value)) return null
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return null
  }
  if (parsed.hostname === "files") {
    if (parsed.pathname !== "/raw" && parsed.pathname !== "/thumb") return null
    const path = parsed.searchParams.get("path")
    if (!path) return null
    const query = new URLSearchParams({ path })
    const size = parsed.searchParams.get("size")
    if (parsed.pathname === "/thumb" && size && /^\d{2,4}$/.test(size)) query.set("size", size)
    if (parsed.pathname === "/raw" && parsed.searchParams.get("download") === "1") query.set("download", "1")
    return `/files${parsed.pathname}?${query.toString()}`
  }
  const id = parsed.hostname || parsed.pathname.replace(/^\/+/, "")
  if (!/^[a-z0-9]{8,64}$/i.test(id)) return null
  return `/assets/${encodeURIComponent(id.toLowerCase())}`
}

export interface AssetBridgeOptions {
  getLogin: () => WebLogin | null
  /**
   * With a ticket client (src/web/tickets.ts) an element's `src` becomes the plain `/assets/<id>?gt=<ticket>` URL: the
   * browser streams it itself, with Range (video seeking), caching and no whole-file download. Without a ticket (an older
   * server that has no `/tickets`) the phase-1 blob URL is used.
   */
  tickets?: Pick<TicketClient, "readTicketNow" | "withTicket" | "renewRead">
  win?: Window & typeof globalThis
  fetchImpl?: typeof fetch
  baseUrl?: string
}

type SrcElement = HTMLImageElement | HTMLMediaElement | HTMLSourceElement | HTMLIFrameElement | HTMLEmbedElement

const SRC_PROTOTYPES = ["HTMLImageElement", "HTMLMediaElement", "HTMLSourceElement", "HTMLIFrameElement", "HTMLEmbedElement"] as const
const SRC_TAGS = new Set(["IMG", "VIDEO", "AUDIO", "SOURCE", "IFRAME", "EMBED"])

/**
 * Patch fetch and the `src` of media elements for `gora-asset://`. Returns an uninstall function (tests).
 */
export function installAssetBridge(options: AssetBridgeOptions): () => void {
  const win = options.win ?? window
  const baseUrl = options.baseUrl ?? ""
  const originalFetch = win.fetch
  const realFetch = options.fetchImpl ?? win.fetch.bind(win)
  const blobUrls = new Map<string, Promise<string>>()

  const authedFetch = (path: string, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers)
    for (const [name, value] of Object.entries(authHeaders(options.getLogin()))) headers.set(name, value)
    return realFetch(`${baseUrl}${path}`, { ...init, headers })
  }

  const blobUrlOf = (url: string, path: string): Promise<string> => {
    let pending = blobUrls.get(url)
    if (!pending) {
      pending = authedFetch(path).then(async (response) => {
        if (!response.ok) throw new Error(`asset ${response.status}`)
        return win.URL.createObjectURL(await response.blob())
      })
      pending.catch(() => blobUrls.delete(url))
      blobUrls.set(url, pending)
    }
    return pending
  }

  const patchedFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    const path = mapAssetUrl(raw)
    if (!path) return realFetch(input as RequestInfo, init)
    const method = init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")
    const signal = init?.signal ?? (typeof input === "object" && "signal" in input ? input.signal : undefined)
    return authedFetch(path, { method, ...(signal ? { signal } : {}) })
  }) as typeof fetch
  win.fetch = patchedFetch

  const restores: Array<() => void> = []

  // Element src: the value is redirected to a blob URL once the authenticated fetch finished.
  const setSrc = (element: SrcElement, value: string, assign: (v: string) => void): boolean => {
    const path = mapAssetUrl(value)
    if (!path) return false
    element.setAttribute("data-gora-asset", value)
    // Cookie mode: the browser sends the session cookie with the element's own request, so the element loads the URL itself
    // (Range, caching and streaming for video and audio included).
    if (options.getLogin()?.csrf) {
      assign(`${baseUrl}${path}`)
      return true
    }
    const ticket = options.tickets?.readTicketNow() ?? null
    if (ticket && options.tickets) {
      const tickets = options.tickets
      assign(tickets.withTicket(path, ticket))
      // The ticket aged out while the page slept: ask for a new one once and put the element on it.
      element.addEventListener(
        "error",
        () => {
          if (element.getAttribute("data-gora-asset") !== value) return
          void tickets.renewRead().then((next) => {
            if (next !== ticket && element.getAttribute("data-gora-asset") === value) assign(tickets.withTicket(path, next))
          }, () => {})
        },
        { once: true },
      )
      return true
    }
    void blobUrlOf(value, path).then(
      (blob) => {
        // The element may have been pointed elsewhere meanwhile.
        if (element.getAttribute("data-gora-asset") === value) assign(blob)
      },
      () => element.dispatchEvent(new win.Event("error")),
    )
    return true
  }

  for (const name of SRC_PROTOTYPES) {
    const proto = (win as unknown as Record<string, { prototype: HTMLElement } | undefined>)[name]?.prototype
    if (!proto) continue
    const descriptor = Object.getOwnPropertyDescriptor(proto, "src")
    if (!descriptor?.set) continue
    const originalSet = descriptor.set
    const originalGet = descriptor.get
    Object.defineProperty(proto, "src", {
      configurable: true,
      enumerable: descriptor.enumerable,
      get() {
        return (this as Element).getAttribute("data-gora-asset") ?? originalGet?.call(this)
      },
      set(value: string) {
        if (!setSrc(this as SrcElement, String(value), (blob) => originalSet.call(this, blob))) {
          ;(this as Element).removeAttribute("data-gora-asset")
          originalSet.call(this, value)
        }
      },
    })
    restores.push(() => Object.defineProperty(proto, "src", descriptor))
  }

  // React assigns `src` with setAttribute.
  const originalSetAttribute = win.Element.prototype.setAttribute
  win.Element.prototype.setAttribute = function (this: Element, name: string, value: string): void {
    if (name.toLowerCase() === "src" && SRC_TAGS.has(this.tagName) && typeof value === "string") {
      const element = this as SrcElement
      if (setSrc(element, value, (blob) => originalSetAttribute.call(element, "src", blob))) return
      this.removeAttribute("data-gora-asset")
    }
    originalSetAttribute.call(this, name, value)
  }
  restores.push(() => {
    win.Element.prototype.setAttribute = originalSetAttribute
  })

  return () => {
    win.fetch = originalFetch
    for (const restore of restores) restore()
    for (const pending of blobUrls.values()) void pending.then((url) => win.URL.revokeObjectURL(url), () => {})
    blobUrls.clear()
  }
}
