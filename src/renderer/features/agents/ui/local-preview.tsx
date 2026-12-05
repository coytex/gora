"use client"

import { useAtom, useAtomValue, useSetAtom } from "jotai"
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { toast } from "sonner"
import { Loader2 } from "../../../icons/gora"
import { PREVIEW_STATUS_REFUSED, PREVIEW_STATUS_UNAVAILABLE } from "../../../../shared/preview-proxy"
import { previewPartition } from "../../../../shared/preview-host"
import { viewportSize, ZOOM_STEPS } from "../../../../shared/preview-viewport"
import { useT } from "../../../lib/i18n"
import { appStore } from "../../../lib/jotai-store"
import { dockDispatchAtom } from "../../dock/dock-atoms"
import { trpc } from "../../../lib/trpc"
import { isRunnerBusy, PreviewRunnerLog, runnerPanelVisible } from "../../preview-runner/preview-runner-panel"
import { AUTO_START_DELAY_MS, shouldAutoStartPreview } from "../../preview-runner/auto-start"
import { usePreviewRunner } from "../../preview-runner/use-preview-runner"
import { portsRefetchInterval, type PollBackoff } from "../../preview-runner/poll-interval"
import { mainSiteChangedAtom, localPreviewUrlAtomFamily, localPreviewUrlIsSetAtomFamily, previewHistoryAtomFamily, previewViewportAtomFamily } from "../atoms"
import { normalizeAddress, prettyAddress, pushHistory } from "./preview-address"
import { PreviewConsoleDrawer, type DrawerTab } from "./preview-console-drawer"
import { COMMON_PORTS, PreviewCrashNotice, PreviewErrorState, PreviewOpening, PreviewRecipeState } from "./preview-empty-states"
import { PreviewComparePane, PreviewOutsideRootNote } from "./preview-compare-pane"
import { PreviewServersMenu, portCaption } from "./preview-servers-menu"
import { PreviewVersionBar } from "./preview-version-bar"
import { portOfUrl, sameSitePath, shouldAutoReload } from "./preview-version-lib"
import { usePreviewVersion } from "./use-preview-version"
import { PreviewToolbar, type AddressSuggestion } from "./preview-toolbar"
import { useElementSize, ViewportBar, ViewportFrame } from "./preview-viewport"
import { proxiedPreviewUrl, serverPreviewPort, toLogicalPreviewUrl, useServerPreviewProxy } from "./server-preview"
import { usePreviewHost, type PreviewHotkey } from "./use-preview-host"
import { OCCLUSION_HOST_SELECTOR, SnapshotKeeper, pngDataUrl } from "./preview-snapshot"
import { Webview, type WebviewElement } from "./webview-element"

interface LocalPreviewProps {
  chatId: string
  /**
   * Gora runs on a server: `localhost:<port>` means the server's localhost. The webview then loads it through this
   * Mac's local proxy for that port (server-preview.ts) and the empty state offers the project's ports on the server.
   */
  serverTarget?: boolean
  /**
   * The pane is on screen right now (the dock's «Превью» tab is the shown one). A pane that is mounted but hidden neither
   * pings the preview as a viewer nor starts anything, so a preview is never kept up or started for a pane nobody sees.
   */
  active?: boolean
}

type LoadError = "connection-refused" | "load-failed" | "port-refused"

function downloadPng(base64: string, name: string): void {
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
  const url = URL.createObjectURL(new Blob([bytes], { type: "image/png" }))
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export function LocalPreview({ chatId, serverTarget = false, active = true }: LocalPreviewProps) {
  const t = useT()
  const serverMode = serverTarget
  const [storedUrl, setStoredUrl] = useAtom(localPreviewUrlAtomFamily(chatId))
  // False until this chat has an address of its own: the 3000 default is not shown as if it were the project's
  const addressIsSet = useAtomValue(localPreviewUrlIsSetAtomFamily(chatId))
  const [viewport, setViewport] = useAtom(previewViewportAtomFamily(chatId))
  const [history, setHistory] = useAtom(previewHistoryAtomFamily(chatId))
  const [rootRef, rootSize] = useElementSize<HTMLDivElement>()

  const webviewRef = useRef<WebviewElement | null>(null)

  // The project's own session: one per project, so no preview sees another project's cookies
  const projectQuery = trpc.preview.project.useQuery({ chatId }, { retry: false, staleTime: Infinity })
  const partitionReady = projectQuery.isSuccess || projectQuery.isError
  const partition = previewPartition(projectQuery.data?.projectId ?? `chat-${chatId}`)

  // The URL actually loaded into the webview (changes only on explicit navigation)
  const [otherPortsOpen, setOtherPortsOpen] = useState(false)
  const [loadedUrl, setLoadedUrl] = useState(storedUrl)
  // The page the webview is on now, as the logical address (follows live navigation)
  const [liveUrl, setLiveUrl] = useState(storedUrl)

  const [isLoading, setIsLoading] = useState(true)
  const [canGoBack, setCanGoBack] = useState(false)
  const [canGoForward, setCanGoForward] = useState(false)
  const [loadError, setLoadError] = useState<LoadError | null>(null)
  const [reloadKey, setReloadKey] = useState(0)

  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerTab, setDrawerTab] = useState<DrawerTab>("console")
  const [errorsOnly, setErrorsOnly] = useState(false)
  const [frameScale, setFrameScale] = useState(1)

  // ── Server target: the port on the server, this Mac's proxy for it, the project's ports ──
  const serverPort = serverMode ? serverPreviewPort(loadedUrl) : null
  const { state: proxy, retry: retryProxy } = useServerPreviewProxy(serverPort)
  const portsBackoff = useRef<PollBackoff>({ seen: 0, count: 0 })
  const portsQuery = trpc.preview.ports.useQuery(
    { chatId },
    {
      enabled: serverMode,
      // Quicker while the chosen port is not up yet (the dev server is starting), slower once it is.
      // 3 s, 6 s, 12 s … 30 s while it is not up (an error or a missing port), 10 s once it is. Hidden window: no polls.
      refetchInterval: serverMode
        ? (query) =>
            portsRefetchInterval(
              portsBackoff.current,
              query.state,
              !!loadError || !query.state.data?.ports.some((entry) => entry.port === serverPort && entry.listening),
            )
        : false,
    },
  )
  const runner = usePreviewRunner(chatId, active)
  // «Версия из этого чата»: a chat with its own copy of the project previews that copy (the runner above already runs
  // its dev server), and the strip over the preview says so, compares it with the main site and accepts or rejects it
  const [compare, setCompare] = useState(false)
  const reloadRef = useRef<(hard?: boolean) => void>(() => {})
  const version = usePreviewVersion(chatId, {
    onAccepted: () => {
      // The main site's view and this page reload from the shared signal below
      setMainAccepted((n) => n + 1)
    },
  })
  const setMainAccepted = useSetAtom(mainSiteChangedAtom)
  const mainChanged = useAtomValue(mainSiteChangedAtom)
  const seenMainChange = useRef(mainChanged)
  // A version was accepted into the main site (here or from «Результаты»): this page, which is that version, reloads
  // without its cache so it never shows the page from before the accept
  useEffect(() => {
    if (seenMainChange.current === mainChanged) return
    seenMainChange.current = mainChanged
    reloadRef.current(true)
  }, [mainChanged])
  const ownCopy = version.status?.hasCopy === true
  const serverPorts = portsQuery.data?.ports ?? []
  const selectedPort = serverPorts.find((entry) => entry.port === serverPort)
  const portsKnown = serverMode && portsQuery.data?.supported === true
  const utils = trpc.useUtils()
  const onPortsChanged = () => void utils.preview.ports.invalidate({ chatId })
  const addPort = trpc.preview.addPort.useMutation({ onSuccess: onPortsChanged, onError: (error) => toast.error(error.message) })
  const removePort = trpc.preview.removePort.useMutation({ onSuccess: onPortsChanged, onError: (error) => toast.error(error.message) })
  /** Why the webview is not shown on a server target (null: show it). */
  const serverGate: "not-listening" | "proxy-error" | "opening" | null =
    !serverMode || serverPort === null
      ? null
      : portsKnown && !selectedPort?.listening
        ? "not-listening"
        : proxy.status === "error"
          ? "proxy-error"
          : proxy.status !== "ready"
            ? "opening"
            : null
  const proxyUrl = proxy.status === "ready" ? proxy.url : null
  const webviewSrc = !serverMode || serverPort === null ? loadedUrl : proxyUrl ? proxiedPreviewUrl(loadedUrl, proxyUrl) : null
  const showWebview = !loadError && !serverGate && webviewSrc !== null && partitionReady
  const proxyOrigin = useMemo(() => {
    if (!proxyUrl) return null
    try {
      return new URL(proxyUrl).origin
    } catch {
      return null
    }
  }, [proxyUrl])

  // ── The host in the main process: console, network, device emulation, DevTools ──
  const zoomBy = useCallback(
    (key: PreviewHotkey) => {
      if (!viewportSize(viewport)) return
      const current = viewport.zoom === "fit" ? frameScale : viewport.zoom
      if (key === "zoom-reset") return setViewport({ ...viewport, zoom: 1 })
      const next = key === "zoom-in" ? ZOOM_STEPS.find((step) => step > current + 0.01) : [...ZOOM_STEPS].reverse().find((step) => step < current - 0.01)
      if (next) setViewport({ ...viewport, zoom: next })
    },
    [viewport, frameScale, setViewport],
  )
  const host = usePreviewHost({
    previewId: chatId,
    webviewRef,
    mountKey: showWebview ? reloadKey : null,
    viewport,
    proxy: { origin: proxyOrigin, port: serverPort },
    drawerOpen,
    // ⌘⌥P belongs to the dock: the guest swallows it, so it is forwarded here and run as the dock's own «Превью»
    // toggle. ⌘⇧E is the element picker (no consumer yet). Esc and the zoom keys are the preview's own
    onHotkey: (key) => {
      if (key === "toggle-panel") appStore.set(dockDispatchAtom, { type: "toggle", tab: "preview" })
      else if (key === "zoom-in" || key === "zoom-out" || key === "zoom-reset") zoomBy(key)
    },
  })
  const hostReady = host.attached && host.problem !== "no-debugger"
  // Stable, so the drawer loads the entries when it opens or the host attaches, not on every render
  const loadEntries = host.loadEntries
  const onDrawerLoad = useCallback((kind: DrawerTab) => void loadEntries(kind, false), [loadEntries])

  // ── A menu is open over the preview: the page steps aside, its last picture stays ──
  const [occluded, setOccluded] = useState(false)
  const [frame, setFrame] = useState<string | null>(null)
  const screenshotRef = useRef(host.screenshot)
  screenshotRef.current = host.screenshot
  const keeper = useMemo(
    () => new SnapshotKeeper(async () => {
      const shot = await screenshotRef.current(false)
      return shot?.png ? pngDataUrl(shot.png) : null
    }, setFrame),
    [chatId],
  )
  useEffect(() => {
    const dockHost = rootRef.current?.closest(OCCLUSION_HOST_SELECTOR)
    if (!dockHost || typeof MutationObserver === "undefined") return
    const read = () => setOccluded(dockHost.hasAttribute("data-occluded"))
    read()
    const observer = new MutationObserver(read)
    observer.observe(dockHost, { attributes: true, attributeFilter: ["data-occluded"] })
    return () => observer.disconnect()
  }, [rootRef])
  // Another page: the old picture is not it
  useEffect(() => {
    keeper.forget()
  }, [keeper, reloadKey, loadedUrl])
  const takePicture = useCallback((minGapMs = 0) => void keeper.refresh(minGapMs), [keeper])
  const pictureAfterLoad = useRef(takePicture)
  pictureAfterLoad.current = takePicture
  useEffect(() => {
    if (occluded) takePicture(1500)
  }, [occluded, takePicture])

  // Keep loaded/live in sync when the stored URL changes (e.g. first mount)
  useEffect(() => {
    setLoadedUrl(storedUrl)
    setLiveUrl(storedUrl)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storedUrl])

  // Wire up webview events imperatively
  useEffect(() => {
    const wv = webviewRef.current
    if (!wv) return

    const syncNav = () => {
      try {
        setCanGoBack(wv.canGoBack())
        setCanGoForward(wv.canGoForward())
        const current = wv.getURL()
        if (current && !current.startsWith("about:")) setLiveUrl(serverMode ? toLogicalPreviewUrl(current) : current)
      } catch {
        // webview not ready yet
      }
    }

    const handleStartLoading = () => {
      setIsLoading(true)
      setLoadError(null)
    }
    const handleStopLoading = () => {
      setIsLoading(false)
      syncNav()
      // The page has settled: that is the picture a menu will cover
      setTimeout(() => pictureAfterLoad.current(0), 600)
    }
    const handleNavigate = (e: Event) => {
      syncNav()
      // The server answers its own refusals with these status lines; the app's own errors keep theirs.
      const status = (e as unknown as { httpStatusText?: string }).httpStatusText
      if (serverMode && status === PREVIEW_STATUS_UNAVAILABLE) setLoadError("connection-refused")
      else if (serverMode && status === PREVIEW_STATUS_REFUSED) setLoadError("port-refused")
    }
    const handleFailLoad = (e: Event) => {
      const evt = e as unknown as { errorCode: number; validatedURL: string; isMainFrame: boolean }
      // -3 == ERR_ABORTED (happens on normal redirects), ignore
      if (evt.errorCode === -3) return
      // Only surface main-frame failures
      if ("isMainFrame" in evt && evt.isMainFrame === false) return
      setIsLoading(false)
      setLoadError(evt.errorCode === -102 || evt.errorCode === -105 ? "connection-refused" : "load-failed")
    }

    wv.addEventListener("did-start-loading", handleStartLoading)
    wv.addEventListener("did-stop-loading", handleStopLoading)
    wv.addEventListener("did-navigate", handleNavigate)
    wv.addEventListener("did-navigate-in-page", handleNavigate)
    wv.addEventListener("did-fail-load", handleFailLoad as EventListener)

    return () => {
      wv.removeEventListener("did-start-loading", handleStartLoading)
      wv.removeEventListener("did-stop-loading", handleStopLoading)
      wv.removeEventListener("did-navigate", handleNavigate)
      wv.removeEventListener("did-navigate-in-page", handleNavigate)
      wv.removeEventListener("did-fail-load", handleFailLoad as EventListener)
    }
  }, [reloadKey, showWebview, serverMode])

  const navigateTo = useCallback(
    (rawUrl: string) => {
      const url = normalizeAddress(rawUrl, loadedUrl)
      setLoadError(null)
      setStoredUrl(url)
      setLoadedUrl(url)
      setLiveUrl(url)
      setHistory((previous) => pushHistory(previous, url))
      setIsLoading(true)
      // Remount the webview so it reliably loads the new src
      setReloadKey((k) => k + 1)
    },
    [setStoredUrl, setHistory, loadedUrl],
  )
  const openPort = useCallback((port: number) => navigateTo(`http://localhost:${port}`), [navigateTo])

  // A chat that has no address yet takes the project's own server when one is up, instead of offering localhost:3000
  const ownPort = serverPorts.find((entry) => entry.listening)?.port
  useEffect(() => {
    if (!addressIsSet && serverMode && ownPort !== undefined) openPort(ownPort)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the project's port shows up
  }, [addressIsSet, serverMode, ownPort])

  // An agent opened an address (preview_open): the window is the one to navigate, like the owner typing it
  trpc.previewHost.agentEvents.useSubscription(undefined, {
    onData: (event) => {
      if (event.kind === "open" && event.previewId === chatId && event.url) navigateTo(event.url)
    },
  })

  // «Запустить превью»: when the runner's dev server is up, the preview opens it by itself
  const runnerPhase = runner.status?.phase ?? null
  const runnerUrl = runner.status?.url ?? null
  const runnerPort = runner.status?.port ?? null
  const previousRunnerPhase = useRef<string | null>(null)
  const followedPort = useRef<number | null>(null)
  useEffect(() => {
    const before = previousRunnerPhase.current
    previousRunnerPhase.current = runnerPhase
    if (runnerPhase !== "running" || !runnerUrl) return
    // A chat with its own copy follows that copy's server (once per port; later the owner may go anywhere)
    const follow = ownCopy && followedPort.current !== runnerPort && portOfUrl(loadedUrl) !== runnerPort
    if (ownCopy) followedPort.current = runnerPort
    // A start that just finished, or a preview that was already up while this one has nothing to show
    if (follow || (before !== null && before !== "running") || (before === null && (loadError || serverGate === "not-listening"))) {
      navigateTo(ownCopy ? sameSitePath(runnerUrl, loadedUrl) : runnerUrl)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on a phase change
  }, [runnerPhase, runnerUrl, ownCopy])

  // The chat's copy has no server yet: it starts by itself once the pane has been on screen a moment (once; a Stop by the
  // owner stays a stop). Clicking through chats with the pane open does not start one preview per chat passed.
  const autoStarted = useRef(false)
  // Away from the screen, back later: a preview that idled out meanwhile starts again, as it does on a fresh open
  useEffect(() => {
    if (!active) autoStarted.current = false
  }, [active])
  const startable = shouldAutoStartPreview({ active, ownCopy, alreadyStarted: autoStarted.current, status: runner.status })
  useEffect(() => {
    if (!startable) return
    const timer = setTimeout(() => {
      if (autoStarted.current) return
      autoStarted.current = true
      runner.start()
    }, AUTO_START_DELAY_MS)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on the decision only
  }, [startable])

  // The agent changes files in the chat's copy or finishes a run: the page reloads by itself
  const lastVersionSeen = useRef<{ fingerprint: string; working: boolean } | null>(null)
  const versionFingerprint = version.status?.fingerprint
  const versionWorking = version.status?.working
  useEffect(() => {
    if (!ownCopy || versionFingerprint === undefined) return
    const next = { fingerprint: versionFingerprint, working: versionWorking === true }
    const kind = shouldAutoReload(lastVersionSeen.current, next)
    lastVersionSeen.current = next
    if (kind === "none") return
    const timer = setTimeout(() => {
      if (runnerPhaseRef.current === "running") reloadRef.current(false)
    }, kind === "run-ended" ? 600 : 1_200)
    return () => clearTimeout(timer)
  }, [ownCopy, versionFingerprint, versionWorking])
  const runnerPhaseRef = useRef(runnerPhase)
  runnerPhaseRef.current = runnerPhase

  const handleReload = useCallback(
    (hard = false) => {
      setLoadError(null)
      if (serverMode) {
        void portsQuery.refetch()
        if (proxy.status === "error") retryProxy()
      }
      const wv = webviewRef.current
      if (wv && !loadError) {
        setIsLoading(true)
        try {
          if (hard && host.attached) void host.reload(true)
          else wv.reload()
          return
        } catch {
          // fall through to remount
        }
      }
      setReloadKey((k) => k + 1)
      setIsLoading(true)
    },
    [loadError, serverMode, portsQuery, proxy.status, retryProxy, host],
  )

  reloadRef.current = handleReload

  const handleBack = useCallback(() => {
    try {
      webviewRef.current?.goBack()
    } catch {
      // ignore
    }
  }, [])

  const handleForward = useCallback(() => {
    try {
      webviewRef.current?.goForward()
    } catch {
      // ignore
    }
  }, [])

  const openExternal = useCallback(() => {
    // On a server target the browser opens this Mac's proxy address: the server's localhost is not reachable here.
    const fallback = serverMode && proxyUrl ? proxiedPreviewUrl(loadedUrl, proxyUrl) : loadedUrl
    const url = (() => {
      try {
        const current = webviewRef.current?.getURL()
        return current && !current.startsWith("about:") ? current : fallback
      } catch {
        return fallback
      }
    })()
    if (window.desktopApi?.openExternal) {
      window.desktopApi.openExternal(url)
    } else {
      window.open(url, "_blank")
    }
  }, [loadedUrl, serverMode, proxyUrl])

  const screenshot = useCallback(
    async (full: boolean) => {
      try {
        const result = await host.screenshot(full)
        if (result?.png) downloadPng(result.png, `gora-preview-${new Date().toISOString().replace(/[:.]/g, "-")}.png`)
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error))
      }
    },
    [host],
  )
  const clearData = useCallback(async () => {
    try {
      await host.clearData()
      toast.success(t("chat.preview.clearDataDone"))
      handleReload(true)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }, [host, handleReload, t])

  const runnerStatus = runner.status
  const emptyState = serverMode ? !!(loadError || serverGate === "not-listening" || serverGate === "proxy-error") : !!loadError
  const runnerShown = runnerPanelVisible(runnerStatus) && (isRunnerBusy(runnerStatus) || emptyState)
  const listeningPorts = serverPorts.filter((entry) => entry.listening)

  const suggestions = useMemo<AddressSuggestion[]>(() => {
    const out: AddressSuggestion[] = []
    for (const entry of serverPorts) if (entry.listening) out.push({ url: `http://localhost:${entry.port}`, hint: portCaption(entry, t) ?? t("chat.preview.projectPort") })
    if (runnerUrl) out.push({ url: runnerUrl, hint: t("chat.preview.recipeAddress") })
    for (const url of history) out.push({ url })
    const seen = new Set<string>()
    return out.filter((entry) => (seen.has(entry.url) ? false : (seen.add(entry.url), true)))
  }, [serverPorts, runnerUrl, history, t])

  // The row of the size, zoom and colour scheme is for a chosen device; «Авто» has nothing to set
  const showViewportRow = viewportSize(viewport) !== null
  const errorBadge = host.counts.badge

  return (
    <div ref={rootRef} className="flex h-full flex-col bg-tl-background" onPointerDownCapture={(event) => { if ((event.target as Element).closest("[data-preview-toolbar]")) takePicture(0) }}>
      <PreviewToolbar
        width={rootSize.width}
        canGoBack={canGoBack}
        canGoForward={canGoForward}
        loading={isLoading && showWebview}
        onBack={handleBack}
        onForward={handleForward}
        onReload={handleReload}
        address={{
          url: addressIsSet ? liveUrl : "",
          onSubmit: navigateTo,
          suggestions,
          proxyTitle: proxyUrl ? t("chat.preview.proxyTitle", { url: prettyAddress(proxyUrl) }) : undefined,
        }}
        servers={
          <PreviewServersMenu
            runner={runner}
            ports={serverMode ? serverPorts : []}
            currentPort={serverPort}
            onOpenPort={openPort}
            onAddPort={serverMode && portsQuery.data?.projectId ? (port) => addPort.mutate({ projectId: portsQuery.data!.projectId, port }, { onSuccess: () => openPort(port) }) : undefined}
            onRemovePort={serverMode && portsQuery.data?.projectId ? (port) => removePort.mutate({ projectId: portsQuery.data!.projectId, port }) : undefined}
            serverMode={serverMode}
          />
        }
        errorCount={errorBadge}
        consoleOpen={drawerOpen}
        onToggleConsole={() => setDrawerOpen((open) => !open)}
        onShowErrors={() => {
          setDrawerTab("console")
          setErrorsOnly(true)
          setDrawerOpen(true)
        }}
        viewport={viewport}
        onViewport={setViewport}
        hostReady={hostReady}
        onScreenshot={(full) => void screenshot(full)}
        onDevTools={() => void host.openDevTools()}
        onOpenExternal={openExternal}
        onClearData={() => void clearData()}
        onOtherPort={runnerShown && !isRunnerBusy(runnerStatus) ? () => setOtherPortsOpen(true) : undefined}
      />

      <PreviewVersionBar chatId={chatId} version={version} working={version.status?.working === true} compare={compare && ownCopy} onToggleCompare={() => setCompare((on) => !on)} />
      {runnerStatus?.phase === "running" && runnerStatus.outsideRoot ? <PreviewOutsideRootNote folder={runnerStatus.outsideRoot} main={!ownCopy} /> : null}

      {showViewportRow ? <div data-preview-toolbar=""><ViewportBar viewport={viewport} onChange={setViewport} scale={frameScale} className="border-b border-hairline px-2" /></div> : null}

      {/* Content: the chat's page, and next to it the main site while comparing (the chat's webview stays where it is) */}
      <div className="flex min-h-0 flex-1">
      <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-background">
        {runnerShown ? (
          <PreviewRecipeState runner={runner} ports={serverMode ? listeningPorts : COMMON_PORTS} onOpenPort={openPort} showPorts={otherPortsOpen} />
        ) : serverMode && (loadError || serverGate === "not-listening" || serverGate === "proxy-error") ? (
          <PreviewStartingGate eligible={loadError !== "port-refused" && loadError !== "load-failed" && serverGate !== "proxy-error"}>
          <PreviewErrorState
            title={loadError === "port-refused" ? t("chat.preview.portRefused") : serverGate === "proxy-error" ? t("chat.preview.proxyFailed") : loadError === "load-failed" ? t("chat.preview.loadFailed") : t("chat.preview.devServerDown")}
            body={
              loadError === "port-refused"
                ? t("chat.preview.portRefusedBody")
                : serverGate === "proxy-error" && proxy.status === "error"
                  ? proxy.message
                  : t("chat.preview.serverNoResponse", { url: prettyAddress(loadedUrl) })
            }
            hint={t("chat.preview.serverHint")}
            onRetry={() => handleReload(false)}
            ports={serverPorts}
            portsTitle={serverPorts.some((entry) => entry.listening) ? t("chat.preview.serverPortsTitle") : t("chat.preview.serverNoPorts")}
            onOpenPort={openPort}
          />
          </PreviewStartingGate>
        ) : serverGate === "opening" ? (
          <PreviewOpening />
        ) : loadError ? (
          <PreviewStartingGate eligible={loadError === "connection-refused"}>
          <PreviewErrorState
            title={loadError === "connection-refused" ? t("chat.preview.devServerDown") : t("chat.preview.loadFailed")}
            body={t("chat.preview.noResponse", { url: prettyAddress(loadedUrl) })}
            onRetry={() => handleReload(false)}
            ports={COMMON_PORTS}
            onOpenPort={openPort}
          />
          </PreviewStartingGate>
        ) : !partitionReady ? (
          <div className="absolute inset-0 flex items-center justify-center">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <ViewportFrame viewport={viewport} onScale={setFrameScale}>
            <Webview key={reloadKey} ref={webviewRef} src={webviewSrc ?? loadedUrl} partition={partition} className="absolute inset-0 h-full w-full bg-white" />
            {occluded && frame ? <img src={frame} alt="" data-testid="preview-last-frame" draggable={false} className="pointer-events-none absolute inset-0 h-full w-full select-none bg-white object-fill" /> : null}
          </ViewportFrame>
        )}

        {host.problem === "crash" ? <PreviewCrashNotice onReload={() => handleReload(false)} /> : null}

        {runner.logOpen && runnerStatus?.phase === "running" ? <PreviewRunnerLog lines={runner.logLines} onClose={runner.toggleLog} /> : null}

        {/* Initial loading shimmer overlay */}
        {isLoading && showWebview && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        )}

        {compare && ownCopy ? (
          <div className="pointer-events-none absolute left-2 top-1 z-10 rounded-sm bg-background/90 px-1.5 py-0.5 text-meta text-muted-foreground">{t("chat.preview.version.thisChat")}</div>
        ) : null}
      </div>
      {compare && ownCopy ? <PreviewComparePane chatId={chatId} projectId={projectQuery.data?.projectId ?? null} viewport={viewport} serverMode={serverMode} active={active} /> : null}
      </div>

      {drawerOpen ? (
        <PreviewConsoleDrawer
          feed={host.feed}
          tab={drawerTab}
          errorsOnly={errorsOnly}
          onTab={setDrawerTab}
          onErrorsOnly={setErrorsOnly}
          onClose={() => setDrawerOpen(false)}
          onClear={(kind) => void host.clearEntries(kind)}
          onLoad={onDrawerLoad}
          className="h-[38%] max-h-[340px] min-h-[120px] flex-shrink-0"
        />
      ) : null}
    </div>
  )
}

/** The first seconds after a new preview opens the dev server is usually still starting: say so calmly, keep the technical details behind «Подробнее». */
const STARTING_GRACE_MS = 8_000
function PreviewStartingGate({ eligible, children }: { eligible: boolean; children: ReactNode }) {
  const t = useT()
  const [waiting, setWaiting] = useState(true)
  const [details, setDetails] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setWaiting(false), STARTING_GRACE_MS)
    return () => clearTimeout(timer)
  }, [])
  if (!eligible || !waiting || details) return <>{children}</>
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center" data-testid="preview-starting">
      <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      <p className="text-body text-foreground">{t("chat.preview.starting")}</p>
      <button type="button" className="text-meta text-muted-foreground underline underline-offset-2 hover:text-foreground" onClick={() => setDetails(true)} data-testid="preview-starting-more">
        {t("chat.preview.startingMore")}
      </button>
    </div>
  )
}
