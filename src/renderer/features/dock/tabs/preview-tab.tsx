"use client"

import { useAtom, useSetAtom } from "jotai"
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { localPreviewUrlAtomFamily, previewViewportAtomFamily } from "../../agents/atoms"
import { DEFAULT_VIEWPORT } from "../../../../shared/preview-viewport"
import { LocalPreview } from "../../agents/ui/local-preview"
import { toLogicalPreviewUrl } from "../../agents/ui/server-preview-urls"
import { useRuntimeTarget } from "../../../lib/runtime-target"
import { cn } from "../../../lib/utils"
import { isWebBuild } from "../../../lib/utils/platform"
import { MobileInputRow, MobileLogcat, MobileScreen, MobileToolbar, PreviewModeSwitch, useMobileController, type PreviewMode } from "./mobile-device"
import { IosLogs, IosScreen, IosToolbar, IosWebNote, PlatformSwitch, iosBridge, loadPlatform, savePlatform, useIosController, type IosPanel, type PhonePlatform } from "./ios-device"
import { patchPreviewUrl } from "./chat-tab-store"
import { useChatContent } from "./tab-state"
import { useFocusOnRequest } from "./use-focus-on-request"
import { PREVIEW_UNLOAD_MS, useLazyMount } from "./use-lazy-mount"

export interface PreviewTabProps {
  chatId: string
  /** True while this tab is the visible one of its half and the dock is open */
  visible: boolean
}

/**
 * The address the webview is on right now, when it is a real page (not about:blank). A page on this Mac's
 * server-preview proxy is remembered by its logical address (`http://localhost:<server port>/...`), not by the
 * proxy's local port, which changes between launches.
 */
export function liveWebviewUrl(host: HTMLElement | null): string | null {
  const webview = host?.querySelector("webview:not([data-testid=mobile-webview])") as (HTMLElement & { getURL?: () => string }) | null
  try {
    const url = webview?.getURL?.()
    return url && /^https?:\/\//i.test(url) ? toLogicalPreviewUrl(url) : null
  } catch {
    return null
  }
}

/**
 * «Превью»: the webview is expensive to restart, so it mounts the first time the tab is shown, stays mounted while
 * the owner switches tabs (the dock hides it with visibility, not display) and unloads after ten minutes hidden.
 * The address is remembered per chat (`preview.url` of the dock's chat record): whatever unloads the tab, this
 * one or the dock, first saves the page the webview is on, and a new start comes back to it.
 */
export const PreviewTab = memo(function PreviewTab({ chatId, visible }: PreviewTabProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  useFocusOnRequest("preview", hostRef, { chatId })
  const [content, updateContent] = useChatContent(chatId)
  const [atomUrl, setAtomUrl] = useAtom(useMemo(() => localPreviewUrlAtomFamily(chatId), [chatId]))
  const savedUrl = content.preview?.url ?? null
  // On a server target the dev server runs there: the preview goes through this Mac's proxy for its port
  const serverTarget = useRuntimeTarget().target?.kind === "server"

  // LocalPreview reads its start address from the per-chat atom: bring the saved address there before it mounts
  const [syncedChat, setSyncedChat] = useState<string | null>(null)
  useEffect(() => {
    if (savedUrl && savedUrl !== atomUrl) setAtomUrl(savedUrl)
    setSyncedChat(chatId)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per chat
  }, [chatId])

  const save = () => {
    const url = liveWebviewUrl(hostRef.current)
    if (!url) return
    setAtomUrl(url)
    updateContent((prev) => patchPreviewUrl(prev, url))
  }
  const saveRef = useRef(save)
  saveRef.current = save

  const mounted = useLazyMount(visible, PREVIEW_UNLOAD_MS, () => saveRef.current())

  // «Телефон»: the project's Android emulator on the server, next to the web preview (only on a server target)
  const [mode, setMode] = useState<PreviewMode>("web")
  const [phonePanel, setPhonePanel] = useState<"none" | "link" | "text" | "logcat">("none")
  // Android runs on the server; the iPhone runs in the Simulator of this Mac (Gora on a Mac only), which also covers a local project
  const [chosenPlatform, setChosenPlatform] = useState<PhonePlatform>(loadPlatform)
  const iosHere = iosBridge() !== null
  const platform: PhonePlatform = serverTarget ? chosenPlatform : "ios"
  const choosePlatform = (next: PhonePlatform) => { setChosenPlatform(next); savePlatform(next) }
  // The phone emulator streams through this Mac's local proxy: not in a browser.
  const webBuild = isWebBuild()
  const mobile = useMobileController(chatId, { enabled: serverTarget && visible && !webBuild, viewing: serverTarget && visible && !webBuild && mode === "phone" && platform === "android" })
  const ios = useIosController(chatId, { enabled: visible && mode === "phone" && platform === "ios", viewing: visible && mode === "phone" && platform === "ios" })
  const [iosPanel, setIosPanel] = useState<IosPanel>("none")
  const [iosWebNote, setIosWebNote] = useState(false)
  const setViewport = useSetAtom(useMemo(() => previewViewportAtomFamily(chatId), [chatId]))
  // «Веб в рамке iPhone»: no Simulator to use, so the web preview takes the iPhone viewport (it already has the iPhone's size and user agent)
  const showWebInIphone = () => { setViewport({ ...DEFAULT_VIEWPORT, preset: "phone" }); setIosWebNote(true); setMode("web") }
  const showModes = !webBuild && ((serverTarget && (mobile.available || mode === "phone")) || iosHere || mode === "phone")
  // The dock may unmount the whole tab (its own ten-minute unload): the webview is still in the DOM in this cleanup
  useLayoutEffect(() => () => saveRef.current(), [])

  return (
    <div ref={hostRef} tabIndex={-1} className="flex h-full min-h-0 flex-col overflow-hidden bg-tl-background outline-none">
      {showModes ? (
        <div className="flex h-9 flex-shrink-0 items-center gap-1 border-b border-hairline px-2">
          <PreviewModeSwitch mode={mode} onMode={setMode} />
          {mode === "phone" && serverTarget ? <PlatformSwitch platform={platform} onPlatform={choosePlatform} /> : null}
          {mode === "phone" && platform === "android" ? <MobileToolbar c={mobile} panel={phonePanel} onPanel={setPhonePanel} /> : null}
          {mode === "phone" && platform === "ios" ? <IosToolbar c={ios} panel={iosPanel} onPanel={setIosPanel} /> : null}
        </div>
      ) : null}
      {mode === "web" && iosWebNote ? <IosWebNote onClose={() => setIosWebNote(false)} /> : null}
      {mode === "phone" && platform === "android" && (phonePanel === "link" || phonePanel === "text") ? <MobileInputRow kind={phonePanel} c={mobile} onClose={() => setPhonePanel("none")} /> : null}
      {mode === "phone" && platform === "ios" && (iosPanel === "link" || iosPanel === "text") ? <MobileInputRow kind={iosPanel} c={ios} onClose={() => setIosPanel("none")} /> : null}
      <div className="relative min-h-0 flex-1">
        <div className={cn("absolute inset-0", mode === "phone" && "pointer-events-none invisible")}>
          {mounted && syncedChat === chatId ? <LocalPreview key={chatId} chatId={chatId} serverTarget={serverTarget} active={visible && mode === "web"} /> : null}
        </div>
        {mode === "phone" ? (
          <div className="absolute inset-0 bg-tl-background">
            {platform === "ios" ? <IosScreen c={ios} onWebFallback={showWebInIphone} /> : <MobileScreen c={mobile} chatId={chatId} />}
          </div>
        ) : null}
      </div>
      {mode === "phone" && platform === "ios" && iosPanel === "logs" && ios.phase === "ready" ? <IosLogs c={ios} onClose={() => setIosPanel("none")} /> : null}
      {mode === "phone" && platform === "android" && phonePanel === "logcat" ? <MobileLogcat chatId={chatId} landscape={Boolean(mobile.status?.rotated)} onClose={() => setPhonePanel("none")} /> : null}
    </div>
  )
})
