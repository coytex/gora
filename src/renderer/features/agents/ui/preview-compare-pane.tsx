"use client"

import { useAtomValue } from "jotai"
import { useEffect, useRef } from "react"
import { Button } from "../../../components/ui/button"
import { Loader2 } from "../../../icons/gora"
import { previewPartition } from "../../../../shared/preview-host"
import type { ViewportState } from "../../../../shared/preview-viewport"
import { useT } from "../../../lib/i18n"
import { isRunnerBusy } from "../../preview-runner/preview-runner-panel"
import { usePreviewRunner } from "../../preview-runner/use-preview-runner"
import { mainSiteChangedAtom } from "../atoms"
import { portOfUrl } from "./preview-version-lib"
import { ViewportFrame } from "./preview-viewport"
import { proxiedPreviewUrl, useServerPreviewProxy } from "./server-preview"
import { usePreviewHost } from "./use-preview-host"
import { Webview, type WebviewElement } from "./webview-element"


interface PreviewComparePaneProps {
  chatId: string
  /** The project's id: the main site shares the project's browser session with the chat's version. */
  projectId: string | null
  viewport: ViewportState
  serverMode: boolean
  /** The preview pane is on screen: a hidden pane neither holds the main site's preview nor starts it. */
  active?: boolean
}

/**
 * The main site next to the chat's version, at the same device size (the same stored viewport drives both frames and
 * both emulations). Its dev server is the project's own preview runner (`main: true`), started when this pane opens.
 * A webview of its own: the chat's webview is never touched when this pane comes or goes.
 */
export function PreviewComparePane({ chatId, projectId, viewport, serverMode, active = true }: PreviewComparePaneProps) {
  const t = useT()
  const runner = usePreviewRunner(chatId, active, true)
  const status = runner.status
  const webviewRef = useRef<WebviewElement | null>(null)
  const started = useRef(false)

  // The main site's server starts by itself, once per time the pane is open (a person's Stop is respected).
  useEffect(() => {
    if (started.current || !status) return
    if ((status.phase === "idle" || status.phase === "stopped") && status.trusted) {
      started.current = true
      runner.start()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on the status only
  }, [status?.phase, status?.trusted])

  const running = status?.phase === "running" && status.url !== null
  const port = running ? portOfUrl(status!.url!) : null
  const { state: proxy, retry } = useServerPreviewProxy(serverMode ? port : null)
  const src = !running ? null : serverMode ? (proxy.status === "ready" ? proxiedPreviewUrl(status!.url!, proxy.url) : null) : status!.url
  const proxyOrigin = proxy.status === "ready" ? safeOrigin(proxy.url) : null

  const mount = useRef({ src: null as string | null, n: 0 })
  if (mount.current.src !== src) mount.current = { src, n: mount.current.n + 1 }
  const host = usePreviewHost({
    previewId: `${chatId}:main`,
    webviewRef,
    mountKey: src ? mount.current.n : null,
    viewport,
    proxy: { origin: serverMode ? proxyOrigin : null, port: serverMode ? port : null },
    drawerOpen: false,
  })

  // A version was accepted into the main site (from the preview or from «Результаты»): this view reloads without
  // its cache, so the page after the accept is what shows, never the one from before it
  const mainChanged = useAtomValue(mainSiteChangedAtom)
  const seenChange = useRef(mainChanged)
  useEffect(() => {
    if (seenChange.current === mainChanged) return
    seenChange.current = mainChanged
    const reload = async () => {
      try {
        if (host.attached) await host.reload(true)
        else webviewRef.current?.reload()
      } catch {
        try {
          webviewRef.current?.reload()
        } catch {
          /* not ready */
        }
      }
    }
    void reload()
  }, [mainChanged, host])

  return (
    <div className="relative min-w-0 flex-1 overflow-hidden border-l border-hairline bg-background" data-testid="preview-compare-pane">
      <div className="pointer-events-none absolute left-2 top-1 z-10 rounded-sm bg-background/90 px-1.5 py-0.5 text-meta text-muted-foreground">{t("chat.preview.version.main")}</div>
      {running && status?.outsideRoot ? (
        <div className="absolute inset-x-0 bottom-0 z-10">
          <PreviewOutsideRootNote folder={status.outsideRoot} main />
        </div>
      ) : null}
      {src ? (
        <ViewportFrame viewport={viewport}>
          <Webview key={src} ref={webviewRef} src={src} partition={previewPartition(projectId ?? `chat-${chatId}`)} className="absolute inset-0 h-full w-full bg-white" />
        </ViewportFrame>
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center text-meta text-muted-foreground">
          {status?.phase === "failed" || status?.phase === "nothing" || proxy.status === "error" ? (
            <>
              {t("chat.preview.version.mainFailed")}
              <Button variant="outline" size="sm" onClick={() => (proxy.status === "error" ? retry() : runner.restart())}>
                {t("chat.preview.runner.retry")}
              </Button>
            </>
          ) : status && !status.trusted ? (
            <>
              {t("chat.preview.version.mainNotTrusted")}
              <Button variant="outline" size="sm" onClick={runner.start}>
                {t("chat.preview.runner.start")}
              </Button>
            </>
          ) : (
            <>
              <Loader2 className="h-5 w-5 animate-spin" />
              {status && isRunnerBusy(status) ? t("chat.preview.version.mainStarting") : t("chat.preview.openingProxy")}
            </>
          )}
        </div>
      )}
    </div>
  )
}

/** The last two parts of a folder, for a short note («…/chat-1/demo»). */
export function shortFolder(path: string): string {
  const parts = path.split("/").filter(Boolean)
  return parts.length <= 2 ? path : `…/${parts.slice(-2).join("/")}`
}

/**
 * The page is served from another folder than the one it stands for (a launcher pointed at a temp copy): what shows is
 * not this version. One line over the page; the full folder in the tooltip.
 */
export function PreviewOutsideRootNote({ folder, main }: { folder: string; main: boolean }) {
  const t = useT()
  return (
    <div className="flex-shrink-0 truncate border-b border-hairline bg-warning/10 px-2 py-1 text-meta text-foreground" role="status" title={folder} data-testid="preview-outside-root">
      {t(main ? "chat.preview.version.mainOutsideRoot" : "chat.preview.runner.outsideRoot", { folder: shortFolder(folder) })}
    </div>
  )
}

function safeOrigin(url: string): string | null {
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}
