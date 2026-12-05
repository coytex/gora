/**
 * The preview's page in the browser: a sandboxed <iframe> in place of Electron's <webview> (the desktop one is the
 * `Webview` of src/renderer/features/agents/ui/webview-element.tsx; the web build swaps that module for this one).
 *
 * The frame has NO `allow-same-origin`: the page of a dev server is a stranger to Gora's own origin, so it cannot read
 * Gora's storage, cookies or call `/trpc` with the device's session. It loads from `/preview-t/<ticket>/<port>/` (a
 * short-lived ticket instead of any credential, see src/server/web-tickets.ts) and is sent no referrer, so the ticket does
 * not leak to the sites it links to.
 *
 * What the Electron element told `LocalPreview` is reproduced from what a browser can see: `did-start-loading` /
 * `did-stop-loading` from the frame's own load, and the server's own refusals (nothing listens on the port, the port is
 * not a project port) from one probe request of the same URL (`did-navigate` with `httpStatusText`, `did-fail-load`).
 * The address and history INSIDE the page are out of reach for a sandboxed cross-origin frame, so back/forward stay off
 * and the address bar shows the page that was opened.
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from "react"
import { PREVIEW_STATUS_REFUSED, PREVIEW_STATUS_UNAVAILABLE } from "../../shared/preview-proxy"

export const PREVIEW_FRAME_SANDBOX = "allow-scripts allow-forms allow-popups allow-modals allow-downloads allow-pointer-lock allow-presentation"

export type WebviewElement = HTMLIFrameElement & {
  reload: () => void
  stop: () => void
  goBack: () => void
  goForward: () => void
  canGoBack: () => boolean
  canGoForward: () => boolean
  getURL: () => string
  loadURL: (url: string) => Promise<void>
}

interface FrameProps {
  src?: string
  partition?: string
  className?: string
}

/** The status line the desktop element reports for the server's own refusals, from the probe's answer. */
export function statusTextOf(status: number, errorCode: string | null): string {
  if (errorCode === "upstream_unavailable") return PREVIEW_STATUS_UNAVAILABLE
  if (status === 403 && errorCode) return PREVIEW_STATUS_REFUSED
  return ""
}

export const Webview = forwardRef<WebviewElement, FrameProps>(function WebPreviewFrame({ src, className }, ref) {
  const frame = useRef<HTMLIFrameElement | null>(null)
  const currentUrl = useRef<string>("")
  const probeAbort = useRef<AbortController | null>(null)

  const emit = useCallback((name: string, detail: Record<string, unknown> = {}) => {
    const element = frame.current
    if (!element) return
    element.dispatchEvent(Object.assign(new Event(name), detail))
  }, [])

  const probe = useCallback(
    async (url: string) => {
      probeAbort.current?.abort()
      const controller = new AbortController()
      probeAbort.current = controller
      try {
        const response = await fetch(url, { method: "GET", credentials: "omit", cache: "no-store", signal: controller.signal })
        const status = statusTextOf(response.status, response.headers.get("x-gora-preview-error"))
        controller.abort()
        if (probeAbort.current === controller) emit("did-navigate", { httpStatusText: status, url })
      } catch (error) {
        if ((error as { name?: string })?.name === "AbortError") return
        emit("did-fail-load", { errorCode: -102, validatedURL: url, isMainFrame: true })
      }
    },
    [emit],
  )

  const load = useCallback(
    (url: string) => {
      const element = frame.current
      if (!element) return
      currentUrl.current = url
      emit("did-start-loading")
      void probe(url)
      element.src = url
    },
    [emit, probe],
  )

  useImperativeHandle(
    ref,
    () => {
      const element = frame.current as WebviewElement
      return Object.assign(element, {
        reload: () => load(currentUrl.current),
        stop: () => probeAbort.current?.abort(),
        goBack: () => {},
        goForward: () => {},
        canGoBack: () => false,
        canGoForward: () => false,
        getURL: () => currentUrl.current,
        loadURL: async (url: string) => load(url),
      })
    },
    [load],
  )

  useEffect(() => {
    if (src) load(src)
    // The page is loaded when the address changes, not on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src])

  useEffect(() => () => probeAbort.current?.abort(), [])

  return (
    <iframe
      ref={frame}
      title="preview"
      className={className}
      sandbox={PREVIEW_FRAME_SANDBOX}
      referrerPolicy="no-referrer"
      allow="clipboard-read 'none'; geolocation 'none'; camera 'none'; microphone 'none'"
      onLoad={() => emit("did-stop-loading")}
    />
  )
})
