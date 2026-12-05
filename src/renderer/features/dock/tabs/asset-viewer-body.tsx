"use client"

import { memo, useEffect, useMemo, useState, type ReactNode } from "react"
import { ChatMarkdownRenderer } from "../../../components/chat-markdown-renderer"
import { IconSpinner } from "../../../components/ui/icons"
import { IconAction } from "../../../components/ui/icon-action"
import { Code, Download, ExternalLink, FileWarning, Globe, X } from "../../../icons/gora"
import { useT } from "../../../lib/i18n"
import { cn } from "../../../lib/utils"
import { PREVIEW_TEXT_LIMIT_BYTES, chatViewKind, type ChatFileRef, type ChatViewKind } from "../../../../shared/chat-files"
import { fenceLanguage, pageDocument } from "./asset-viewer-text"
import { OfficeViewerBody } from "./office-viewer"
import { ChatAudio, ChatVideo, FileIcon, assetUrl, formatFileSize, useFileActions } from "../../agents/ui/chat-file-card"

export type AssetViewKind = ChatViewKind

export const assetViewKind = (file: Pick<ChatFileRef, "mime" | "name">): AssetViewKind => chatViewKind(file.mime, file.name)


function useAssetText(file: ChatFileRef, enabled: boolean): { text: string } | { error: "large" | "failed" } | null {
  const [state, setState] = useState<{ text: string } | { error: "large" | "failed" } | null>(null)
  const tooLarge = file.size > PREVIEW_TEXT_LIMIT_BYTES
  useEffect(() => {
    setState(null)
    if (!enabled) return
    if (tooLarge) return setState({ error: "large" })
    const controller = new AbortController()
    fetch(assetUrl(file.assetId), { signal: controller.signal })
      .then((response) => (response.ok ? response.text() : Promise.reject(new Error(String(response.status)))))
      .then((text) => setState({ text }))
      .catch(() => !controller.signal.aborted && setState({ error: "failed" }))
    return () => controller.abort()
  }, [file.assetId, enabled, tooLarge])
  return state
}

function Notice({ title, hint, children }: { title: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-4">
      <div className="flex max-w-[300px] flex-col items-center gap-2 text-center">
        <FileWarning className="size-8 text-muted-foreground" />
        <p className="text-body text-foreground">{title}</p>
        {hint && <p className="text-meta text-muted-foreground">{hint}</p>}
        {children}
      </div>
    </div>
  )
}

/**
 * The «Файлы» tab's viewer for a file that came in the chat (an agent's `send_file`, a `gora-asset://` link or a
 * path it wrote): same header rhythm as the working-copy viewer (‹ › · icon · name · actions), body by kind.
 * «Открыть на компьютере» and «Сохранить как…» stay as secondary actions.
 */
export const AssetViewerBody = memo(function AssetViewerBody({
  asset,
  headerStart,
  onClose,
  inWindow,
}: {
  asset: ChatFileRef
  headerStart?: ReactNode
  onClose?: () => void
  /** In a dialog the viewer's own ✕ closes the window. */
  inWindow?: boolean
}) {
  const t = useT()
  const actions = useFileActions(asset)
  const kind = useMemo(() => assetViewKind(asset), [asset])
  const [source, setSource] = useState(false)
  useEffect(() => setSource(false), [asset.assetId])
  const needsText = kind === "markdown" || kind === "code" || kind === "html"
  const text = useAssetText(asset, needsText)
  const busy = actions.busy !== null || !actions.available

  const body = (() => {
    if (kind === "html" && !source && text && "text" in text) {
      return <iframe title={asset.name} srcDoc={pageDocument(text.text)} sandbox="" className="min-h-0 w-full flex-1 border-0 bg-white" />
    }
    switch (kind) {
      case "image":
        return (
          <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-muted/30 p-3">
            <img src={assetUrl(asset.assetId)} alt={asset.name} className="max-h-full max-w-full object-contain" />
          </div>
        )
      case "video":
        return (
          <div className="flex min-h-0 flex-1 items-center justify-center bg-black">
            <ChatVideo file={asset} className="max-h-full max-w-full" />
          </div>
        )
      case "audio":
        return (
          <div className="flex min-h-0 flex-1 items-center justify-center p-4">
            <ChatAudio file={asset} className="w-full max-w-xl" />
          </div>
        )
      case "office":
        return <OfficeViewerBody asset={asset} />
      case "pdf":
        return <embed src={assetUrl(asset.assetId)} type="application/pdf" className="min-h-0 w-full flex-1" />
      case "markdown":
      case "html":
      case "code": {
        if (!text) return <div className="flex flex-1 items-center justify-center"><IconSpinner className="size-4 text-muted-foreground" /></div>
        if ("error" in text) {
          return <Notice title={t(text.error === "large" ? "chatTools.chatFile.tooLargeToPreview" : "chatTools.chatFile.error.failed")} />
        }
        const content = kind === "markdown" ? text.text : "```" + fenceLanguage(asset.name) + "\n" + text.text.replace(/\n$/, "") + "\n```"
        return (
          <div className="min-h-0 flex-1 overflow-auto px-4 py-3" data-asset-viewer-text>
            <ChatMarkdownRenderer content={content} size="sm" />
          </div>
        )
      }
      default:
        return (
          <Notice title={t("core.fileViewer.cannotShow")} hint={t("macDock.files.assetOpenHint")}>
            <button type="button" className={cn(SMALL, "border border-hairline px-2.5")} disabled={busy} onClick={() => void actions.open()}>
              {t("chatTools.chatFile.openLocal")}
            </button>
          </Notice>
        )
    }
  })()

  return (
    <div className="flex h-full min-h-0 flex-col bg-background" data-asset-viewer data-asset-kind={kind}>
      <div className="flex h-8 flex-shrink-0 items-center gap-1 border-b border-hairline px-2">
        {headerStart}
        <FileIcon mime={asset.mime} name={asset.name} className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-body text-foreground" title={asset.name}>
          {asset.name}
        </span>
        {asset.size > 0 && <span className="shrink-0 text-meta text-muted-foreground">{formatFileSize(asset.size)}</span>}
        {kind === "html" && (
          <div className="flex shrink-0 items-center rounded-md bg-foreground/[0.06] p-px" role="group" data-asset-html-toggle>
            <button
              type="button"
              className={cn(SEGMENT, !source && "bg-background text-foreground shadow-sm")}
              aria-pressed={!source}
              aria-label={t("macDock.files.assetPage")}
              title={t("macDock.files.assetPage")}
              onClick={() => setSource(false)}
            >
              <Globe className="size-3.5" />
            </button>
            <button
              type="button"
              className={cn(SEGMENT, source && "bg-background text-foreground shadow-sm")}
              aria-pressed={source}
              aria-label={t("macDock.files.assetSource")}
              title={t("macDock.files.assetSource")}
              onClick={() => setSource(true)}
            >
              <Code className="size-3.5" />
            </button>
          </div>
        )}
        <IconAction label={t("chatTools.chatFile.openLocal")} size="sm" disabled={busy} onClick={() => void actions.open()}>
          {actions.busy === "open" ? <IconSpinner className="size-3.5" /> : <ExternalLink />}
        </IconAction>
        <IconAction label={t("chatTools.chatFile.saveAs")} size="sm" disabled={busy} onClick={() => void actions.save()}>
          {actions.busy === "save" ? <IconSpinner className="size-3.5" /> : <Download />}
        </IconAction>
        {onClose && (
          <IconAction label={t("macDock.files.assetClose")} size="sm" onClick={onClose}>
            <X />
          </IconAction>
        )}
      </div>
      {body}
    </div>
  )
})

const SEGMENT =
  "inline-flex h-[22px] w-6 items-center justify-center rounded-[5px] text-ink-secondary transition-colors hover:text-foreground"
const SMALL =
  "inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-meta text-ink-secondary transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
