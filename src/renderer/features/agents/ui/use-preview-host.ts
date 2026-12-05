/**
 * The renderer's side of the preview host (src/main/lib/preview-host/): attach the <webview> once it is ready,
 * keep its device emulation in step with the stored viewport, follow the host's counters and forwarded hotkeys,
 * and expose the host's actions. The page itself is only ever driven from the main process.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { trpc, trpcClient } from "../../../lib/trpc"
import type { ViewportState } from "../../../../shared/preview-viewport"
import type { PreviewCounts } from "../../../../shared/preview-host"
import { PreviewFeed } from "./preview-feed"

export type PreviewHotkey = "toggle-panel" | "pick" | "escape" | "zoom-in" | "zoom-out" | "zoom-reset"

export const NO_COUNTS: PreviewCounts = { console: 0, warnings: 0, errors: 0, network: 0, failedRequests: 0, badge: 0 }

interface WebviewLike extends HTMLElement {
  getWebContentsId: () => number
}

export interface PreviewHostOptions {
  previewId: string
  webviewRef: React.RefObject<HTMLElement | null>
  /** Changes whenever a new <webview> element is mounted; null while none is shown. */
  mountKey: number | null
  viewport: ViewportState
  proxy: { origin: string | null; port: number | null }
  drawerOpen: boolean
  onHotkey?: (key: PreviewHotkey) => void
}

export function usePreviewHost(options: PreviewHostOptions) {
  const { previewId, webviewRef, mountKey, viewport, proxy, drawerOpen } = options
  const [attached, setAttached] = useState(false)
  const [counts, setCounts] = useState<PreviewCounts>(NO_COUNTS)
  const [problem, setProblem] = useState<"crash" | "no-debugger" | null>(null)
  const feed = useMemo(() => new PreviewFeed(), [previewId])
  const onHotkey = useRef(options.onHotkey)
  onHotkey.current = options.onHotkey
  const proxyRef = useRef(proxy)
  proxyRef.current = proxy

  // Attach every new webview once it has a page; detach when it goes away.
  useEffect(() => {
    setAttached(false)
    setCounts(NO_COUNTS)
    setProblem(null)
    feed.reset()
    const webview = webviewRef.current as WebviewLike | null
    if (mountKey === null || !webview) return
    let cancelled = false
    const onReady = () => {
      let id: number
      try {
        id = webview.getWebContentsId()
      } catch {
        return
      }
      trpcClient.previewHost.attach
        .mutate({ previewId, webContentsId: id, proxyOrigin: proxyRef.current.origin, port: proxyRef.current.port })
        .then((result) => {
          if (cancelled) return
          setProblem(result.debugger ? null : "no-debugger")
          setAttached(true)
        })
        .catch(() => {})
    }
    webview.addEventListener("dom-ready", onReady, { once: true })
    return () => {
      cancelled = true
      webview.removeEventListener("dom-ready", onReady)
      void trpcClient.previewHost.detach.mutate({ previewId }).catch(() => {})
    }
  }, [previewId, mountKey, webviewRef, feed])

  // Device emulation follows the stored viewport (and is re-sent after every attach)
  useEffect(() => {
    if (!attached) return
    void trpcClient.previewHost.setViewport.mutate({ previewId, viewport }).catch(() => {})
  }, [attached, previewId, viewport])

  useEffect(() => {
    if (!attached) return
    void trpcClient.previewHost.setProxy.mutate({ previewId, proxyOrigin: proxy.origin, port: proxy.port }).catch(() => {})
  }, [attached, previewId, proxy.origin, proxy.port])

  // Entries stream only while the drawer is open; the badge counters always move
  useEffect(() => {
    if (!attached) return
    void trpcClient.previewHost.setFeed.mutate({ previewId, on: drawerOpen }).catch(() => {})
  }, [attached, previewId, drawerOpen])

  trpc.previewHost.events.useSubscription(
    { previewId },
    {
      enabled: attached,
      onData: (event) => {
        switch (event.type) {
          case "counts":
            setCounts(event.payload as PreviewCounts)
            break
          case "console-batch":
            feed.upsert("console", event.payload as never)
            break
          case "network-batch":
            feed.upsert("network", event.payload as never)
            break
          case "crash":
            setProblem("crash")
            break
          case "detached":
            setProblem("no-debugger")
            break
          case "hotkey":
            onHotkey.current?.(event.payload as PreviewHotkey)
            break
        }
      },
    },
  )

  const call = useCallback(
    <T,>(run: () => Promise<T>): Promise<T | null> => (attached ? run() : Promise.resolve(null)),
    [attached],
  )

  return {
    attached,
    counts,
    problem,
    feed,
    reload: useCallback((hard: boolean) => call(() => trpcClient.previewHost.reload.mutate({ previewId, hard })), [call, previewId]),
    openDevTools: useCallback(() => call(() => trpcClient.previewHost.openDevTools.mutate({ previewId })), [call, previewId]),
    clearData: useCallback(() => call(() => trpcClient.previewHost.clearData.mutate({ previewId })), [call, previewId]),
    screenshot: useCallback((full: boolean) => call(() => trpcClient.previewHost.screenshot.mutate({ previewId, full })), [call, previewId]),
    clearEntries: useCallback(
      async (kind: "console" | "network") => {
        await call(() => trpcClient.previewHost.clear.mutate({ previewId, kind }))
        feed.set(kind, [])
      },
      [call, previewId, feed],
    ),
    loadEntries: useCallback(
      async (kind: "console" | "network", errorsOnly: boolean) => {
        const entries = await call(() => trpcClient.previewHost.entries.query({ previewId, kind, errorsOnly }))
        if (entries) feed.set(kind, entries as never)
      },
      [call, previewId, feed],
    ),
  }
}
