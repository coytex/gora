"use client"

import { lazy, Suspense, useEffect, useRef, useState, type ReactNode, type TouchEvent } from "react"
import {
  ArrowLeft, ChevronLeft, ChevronRight, Download, ExternalLink, FileText, Info, Maximize2, MessageSquare, Pencil, Trash2 as Trash, ZoomIn, ZoomOut,
} from "../../icons/gora"
import { Button } from "../../components/ui/button"
import { ChatMarkdownRenderer } from "../../components/chat-markdown-renderer"
import { IconAction as SharedIconAction } from "../../components/ui/icon-action"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import { cn } from "../../lib/utils"
import { formatSize, isBlendPreviewOf, isMarkdownName, parentPath, previewKind, rawUrl, thumbUrl, typeLabel, type FileEntryLike } from "./files-format"
import { MODEL_MAX_BYTES } from "./files-model-limits"
import { PhoneViewerHead, swipeDirection } from "../mobile-shell/phone/areas/files/phone-viewer-head"

// three.js is only fetched when a 3D model is opened.
const ModelCanvas = lazy(() => import("./files-model-canvas"))

const TEXT_BYTES = 2 * 1024 * 1024
const SVG_MAX_BYTES = 4 * 1024 * 1024
const ZOOMS = [0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8]

/** Phone: a horizontal swipe on the stage goes to the next / previous file (not while an image is zoomed in, nor over a PDF). */
function useSwipe(enabled: boolean, props: FilesViewerProps) {
  const start = useRef<{ x: number; y: number } | null>(null)
  return {
    onTouchStart: (e: TouchEvent<HTMLDivElement>) => { start.current = enabled && e.touches.length === 1 ? { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY } : null },
    onTouchEnd: (e: TouchEvent<HTMLDivElement>) => {
      const from = start.current
      start.current = null
      const touch = e.changedTouches[0]
      if (!from || !touch) return
      const dir = swipeDirection(touch.clientX - from.x, touch.clientY - from.y)
      if (dir === -1) props.onNext?.()
      else if (dir === 1) props.onPrev?.()
    },
  }
}

/** The shared icon button, drawn with the «Файлы» look (files-icon-btn). */
export function IconAction({ label, shortcut, onClick, disabled, danger, pressed, children }: {
  label: string
  shortcut?: string
  onClick: () => void
  disabled?: boolean
  danger?: boolean
  pressed?: boolean
  children: ReactNode
}) {
  return <SharedIconAction bare className="files-icon-btn" label={label} shortcut={shortcut} onClick={onClick} disabled={disabled} danger={danger} pressed={pressed}>{children}</SharedIconAction>
}

export interface FilesViewerProps {
  entry: FileEntryLike
  /** Position among the folder's files, for ← / →. */
  index: number
  count: number
  /** The folder has more files than are loaded: the count reads «из N+». */
  more?: boolean
  detailsOpen: boolean
  onPrev: (() => void) | null
  onNext: (() => void) | null
  onClose: () => void
  onEdit: (() => void) | null
  onOpenInApp: (() => void) | null
  onDownload: () => void
  onAttach: () => void
  onDetails: () => void
  onTrash: (() => void) | null
  /** On a phone: the compact header (✕, name, ‹ ›, «…») and swipe between files; the actions live in the sheet `onMore` opens. */
  phone?: { onMore: () => void }
}

/**
 * A file on the whole page, without downloading it: images (zoom, 100 %),
 * video, audio, PDF (the built-in viewer: pages, search, print), text and
 * markdown. ← → go through the folder's files, Esc goes back.
 */
export function FilesViewer(props: FilesViewerProps) {
  const t = useT()
  const { entry } = props
  const kind = previewKind(entry)
  const isImage = kind === "image" || kind === "serverImage" || kind === "svg"
  const [zoom, setZoom] = useState<number | "fit">("fit")
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null)
  const [box, setBox] = useState<{ width: number; height: number } | null>(null)
  const stage = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => { setZoom("fit"); setNatural(null) }, [entry.path])
  useEffect(() => { stage.current?.focus() }, [entry.path])
  useEffect(() => {
    const element = stage.current
    if (!element || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(([item]) => setBox({ width: item!.contentRect.width, height: item!.contentRect.height }))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const swipe = useSwipe(Boolean(props.phone) && zoom === "fit" && kind !== "pdf", props)

  const fitScale = () => {
    if (!box || !natural) return 1
    return Math.max(0.01, Math.min(1, (box.width - 48) / natural.width, (box.height - 48) / natural.height))
  }
  const current = zoom === "fit" ? fitScale() : zoom
  const step = (dir: 1 | -1) => {
    const next = dir > 0 ? ZOOMS.find((z) => z > current + 0.001) : [...ZOOMS].reverse().find((z) => z < current - 0.001)
    if (next) setZoom(next)
  }

  // Keys: the viewer owns ← → Esc and the zoom keys; everything else stays with the page.
  const propsRef = useRef(props)
  propsRef.current = props
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Only while the viewer is on screen and has the keyboard: «Файлы» may be kept mounted behind a chat.
      const host = root.current
      if (!host?.isConnected || (typeof host.checkVisibility === "function" && !host.checkVisibility())) return
      const active = document.activeElement
      if (active && active !== document.body && !host.contains(active)) return
      const target = event.target instanceof HTMLElement ? event.target : null
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable || target.closest("[role=dialog], [role=menu]"))) return
      if (target?.tagName === "VIDEO" || target?.tagName === "AUDIO") { if (event.key === "Escape") propsRef.current.onClose(); return }
      const p = propsRef.current
      const meta = event.metaKey || event.ctrlKey
      if (event.key === "Escape") { event.preventDefault(); p.onClose(); return }
      if (!meta && event.key === "ArrowLeft" && p.onPrev) { event.preventDefault(); p.onPrev(); return }
      if (!meta && event.key === "ArrowRight" && p.onNext) { event.preventDefault(); p.onNext(); return }
      if (meta && event.key.toLowerCase() === "i") { event.preventDefault(); p.onDetails(); return }
      if (meta && event.altKey && event.code === "KeyO" && p.onOpenInApp) { event.preventDefault(); p.onOpenInApp(); return }
      if (meta && !event.altKey && event.code === "KeyO" && p.onEdit) { event.preventDefault(); p.onEdit(); return }
      if (meta && event.key === "Backspace" && p.onTrash) { event.preventDefault(); if (!event.repeat) p.onTrash(); return }
      if (!isImage) return
      if ((meta && (event.key === "=" || event.key === "+")) || (!meta && event.key === "+")) { event.preventDefault(); step(1) }
      else if ((meta && event.key === "-") || (!meta && event.key === "-")) { event.preventDefault(); step(-1) }
      else if (meta && event.key === "0") { event.preventDefault(); setZoom("fit") }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  })

  // Pinch on the trackpad (and ⌘ + wheel) zooms images. A native listener: React's wheel is passive and cannot stop the scroll.
  const zoomRef = useRef({ isImage, current })
  zoomRef.current = { isImage, current }
  useEffect(() => {
    const element = stage.current
    if (!element) return
    const onWheel = (event: globalThis.WheelEvent) => {
      const { isImage: image, current: scale } = zoomRef.current
      if (!image || !(event.ctrlKey || event.metaKey)) return
      event.preventDefault()
      setZoom(Math.min(8, Math.max(0.1, scale * Math.exp(-event.deltaY / 200))))
    }
    element.addEventListener("wheel", onWheel, { passive: false })
    return () => element.removeEventListener("wheel", onWheel)
  }, [])

  return (
    <div ref={root} className="files-viewer" aria-label={t("files.viewer.label", { name: entry.name })}>
      {props.phone ? (
        <PhoneViewerHead name={entry.name} position={props.count > 1 || props.more ? t("files.viewer.position", { index: String(props.index + 1), count: `${props.count}${props.more ? "+" : ""}` }) : typeLabel(entry)}
          onClose={props.onClose} onPrev={props.count > 1 || props.more ? props.onPrev : null} onNext={props.count > 1 || props.more ? props.onNext : null} onMore={props.phone.onMore} />
      ) : (
        <div className="files-note-head">
          <IconAction label={t("files.editor.back")} shortcut="Esc" onClick={props.onClose}><ArrowLeft className="h-4 w-4" /></IconAction>
          <span className="files-note-title" title={entry.path}>{entry.name}</span>
          <span className="text-meta text-muted-foreground tabular-nums">{props.count > 1 || props.more ? t("files.viewer.position", { index: String(props.index + 1), count: `${props.count}${props.more ? "+" : ""}` }) : typeLabel(entry)}</span>
          <span className="flex-1" />
          {isImage && (
            <span className="files-viewer-zoom">
              <IconAction label={t("files.viewer.zoomOut")} shortcut="⌘−" onClick={() => step(-1)}><ZoomOut className="h-4 w-4" /></IconAction>
              <button type="button" className="files-viewer-zoom-value tabular-nums" aria-label={zoom === "fit" ? t("files.viewer.actualSize") : t("files.viewer.fit")}
                onClick={() => setZoom(zoom === "fit" ? 1 : "fit")}>{Math.round(current * 100)}%</button>
              <IconAction label={t("files.viewer.zoomIn")} shortcut="⌘+" onClick={() => step(1)}><ZoomIn className="h-4 w-4" /></IconAction>
              <IconAction label={t("files.viewer.fit")} shortcut="⌘0" pressed={zoom === "fit"} onClick={() => setZoom("fit")}><Maximize2 className="h-4 w-4" /></IconAction>
              <span className="files-viewer-sep" />
            </span>
          )}
          {(props.count > 1 || props.more) && (
            <>
              <IconAction label={t("files.viewer.previous")} shortcut="←" disabled={!props.onPrev} onClick={() => props.onPrev?.()}><ChevronLeft className="h-4 w-4" /></IconAction>
              <IconAction label={t("files.viewer.next")} shortcut="→" disabled={!props.onNext} onClick={() => props.onNext?.()}><ChevronRight className="h-4 w-4" /></IconAction>
              <span className="files-viewer-sep" />
            </>
          )}
          {props.onEdit && <IconAction label={t("common.edit")} shortcut="⌘O" onClick={props.onEdit}><Pencil className="h-4 w-4" /></IconAction>}
          {props.onOpenInApp && <IconAction label={t("files.details.openInApp")} shortcut="⌥⌘O" onClick={props.onOpenInApp}><ExternalLink className="h-4 w-4" /></IconAction>}
          <IconAction label={t("files.details.download")} onClick={props.onDownload}><Download className="h-4 w-4" /></IconAction>
          <IconAction label={t("files.details.toChat")} onClick={props.onAttach}><MessageSquare className="h-4 w-4" /></IconAction>
          <IconAction label={t("files.details.title")} shortcut="⌘I" pressed={props.detailsOpen} onClick={props.onDetails}><Info className="h-4 w-4" /></IconAction>
          {props.onTrash && <IconAction label={t("files.details.toTrash")} shortcut="⌘⌫" danger onClick={props.onTrash}><Trash className="h-4 w-4" /></IconAction>}
        </div>
      )}
      <div ref={stage} tabIndex={-1} className={cn("files-viewer-stage", isImage && zoom !== "fit" && "is-zoomed", kind === "pdf" && "is-pdf", kind === "text" && "is-text")}
        // A click into the PDF gives it the keyboard; leaving it gives ← → Esc back to the viewer.
        onPointerLeave={() => { if (document.activeElement?.tagName === "IFRAME") stage.current?.focus() }}
        {...(props.phone ? swipe : {})}>
        <ViewerMedia entry={entry} kind={kind} width={zoom !== "fit" && natural ? Math.round(natural.width * current) : null} onNatural={setNatural}
          onToggleZoom={() => setZoom(zoom === "fit" ? 1 : "fit")} onOpenInApp={props.onOpenInApp} onDownload={props.onDownload} onEdit={props.onEdit} />
      </div>
    </div>
  )
}

function ViewerMedia({ entry, kind, width, onNatural, onToggleZoom, onOpenInApp, onDownload, onEdit }: {
  entry: FileEntryLike
  kind: ReturnType<typeof previewKind>
  /** Pixels wide when zoomed; null: fit the page. */
  width: number | null
  onNatural: (size: { width: number; height: number }) => void
  onToggleZoom: () => void
  onOpenInApp: (() => void) | null
  onDownload: () => void
  onEdit: (() => void) | null
}) {
  const t = useT()
  const [broken, setBroken] = useState(false)
  useEffect(() => setBroken(false), [entry.path, entry.mtimeMs])
  const wantsText = kind === "text" || (kind === "svg" && entry.size <= SVG_MAX_BYTES)
  const text = trpc.fileManager.readText.useQuery({ path: entry.path, maxBytes: kind === "svg" ? SVG_MAX_BYTES : TEXT_BYTES }, { enabled: wantsText, staleTime: 10_000 })
  // Saved elsewhere (the editor, a Mac app): read it again.
  const seen = useRef(entry.mtimeMs)
  useEffect(() => { if (seen.current !== entry.mtimeMs) { seen.current = entry.mtimeMs; if (wantsText) void text.refetch() } }, [entry.mtimeMs])
  const [svgUrl, setSvgUrl] = useState<string | null>(null)
  useEffect(() => {
    if (kind !== "svg" || !text.data || text.data.binary || text.data.truncated) { setSvgUrl(null); return }
    const url = URL.createObjectURL(new Blob([text.data.text], { type: "image/svg+xml" }))
    setSvgUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [kind, text.data])

  // What opening on the Mac does for this file: edits sync back only for a writable file.
  const writable = !entry.readOnly && !entry.link
  const onMac = t(!onOpenInApp ? "files.viewer.hintDownload" : writable ? "files.viewer.hintWritable" : "files.viewer.hintReadOnly")
  const elsewhere = (title: string, body: string) => (
    <div className="files-viewer-other">
      <FileText className="h-10 w-10 text-muted-foreground" />
      <p className="files-empty-title">{title}</p>
      <p className="text-caption text-ink-secondary">{body}</p>
      <div className="flex gap-2">
        {onOpenInApp && <Button size="sm" onClick={onOpenInApp}><ExternalLink className="h-4 w-4" />{t("files.details.openOnMac")}</Button>}
        <Button size="sm" variant="outline" onClick={onDownload}><Download className="h-4 w-4" />{t("files.details.download")}</Button>
      </div>
    </div>
  )

  if (broken) return elsewhere(t("files.viewer.cantShow"), onMac)
  const image = (src: string) => (
    <img src={src} alt={entry.name} draggable={false} className={cn("files-viewer-image", width === null ? "is-fit" : "is-sized")}
      style={width === null ? undefined : { width }}
      onLoad={(e) => onNatural({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
      onClick={onToggleZoom} onError={() => setBroken(true)} />
  )
  switch (kind) {
    case "image": return image(rawUrl(entry.path, entry.mtimeMs))
    case "serverImage": return image(thumbUrl(entry.path, 4096, entry.mtimeMs))
    case "svg":
      if (entry.size > SVG_MAX_BYTES) return elsewhere(t("files.viewer.svgTooLarge"), t("files.viewer.sizeHint", { size: formatSize(entry.size), hint: onMac }))
      return svgUrl ? image(svgUrl) : <p className="files-muted">{t("common.loading")}</p>
    case "video": return <video key={entry.path} src={rawUrl(entry.path, entry.mtimeMs)} controls autoPlay className="files-viewer-video" onError={() => setBroken(true)} />
    case "audio": return (
      <div className="files-viewer-other">
        <p className="files-empty-title">{entry.name}</p>
        <audio key={entry.path} src={rawUrl(entry.path, entry.mtimeMs)} controls autoPlay className="w-full max-w-md" />
      </div>
    )
    case "model":
      if (entry.size > MODEL_MAX_BYTES) return elsewhere(t("files.viewer.model3dTooLarge", { size: formatSize(entry.size) }), onMac)
      return (
        <Suspense fallback={<p className="files-muted">{t("files.viewer.model3dLoading")}</p>}>
          <ModelCanvas key={`${entry.path}:${entry.mtimeMs}`} path={entry.path} version={entry.mtimeMs} />
        </Suspense>
      )
    case "blend": return <BlendStage entry={entry} onNatural={onNatural} fallback={elsewhere(t("files.viewer.blendTitle"), t("files.viewer.blendNoPreview"))} />
    case "pdf": return <iframe key={`${entry.path}:${entry.mtimeMs}`} src={rawUrl(entry.path, entry.mtimeMs)} title={entry.name} className="files-viewer-pdf" />
    case "text":
      if (text.isLoading) return <p className="files-muted">{t("common.loading")}</p>
      if (text.error) return elsewhere(t("files.viewer.cantRead"), text.error.message)
      if (text.data?.binary) return elsewhere(t("files.preview.binaryBody"), onMac)
      return (
        <div className="files-viewer-text">
          {isMarkdownName(entry.name)
            ? <ChatMarkdownRenderer content={text.data?.text ?? ""} size="sm" />
            : <pre className="files-preview-code">{text.data?.text}</pre>}
          {text.data?.truncated && <p className="files-muted mt-4">{t("files.viewer.truncated", { shown: formatSize(TEXT_BYTES), total: formatSize(entry.size) })}</p>}
          {onEdit && !text.data?.truncated && <Button size="sm" variant="outline" className="mt-4" onClick={onEdit}><Pencil className="h-4 w-4" />{t("common.edit")}</Button>}
        </div>
      )
    default:
      return elsewhere(typeLabel(entry), t("files.viewer.otherBody", { size: formatSize(entry.size), hint: onMac }))
  }
}

/**
 * A Blender scene: the .blend itself cannot be drawn here, so show the newest
 * preview render of this scene (the Blender MCP writes <folder>/previews/<scene>-<time>.png
 * next to it); without one, a hint and the usual download.
 */
function BlendStage({ entry, fallback, onNatural }: { entry: FileEntryLike; fallback: ReactNode; onNatural: (size: { width: number; height: number }) => void }) {
  const t = useT()
  const folder = parentPath(entry.path)
  const stem = entry.name.replace(/\.blend$/i, "")
  const previews = trpc.fileManager.list.useQuery(
    { path: `${folder ?? ""}/previews`, sort: "mtime", direction: "desc", limit: 200 },
    { enabled: folder !== null, retry: false, staleTime: 10_000 },
  )
  const latest = previews.data?.entries.find((item) => item.kind === "file" && isBlendPreviewOf(item.name, stem))
  if (!latest) return <>{fallback}</>
  return (
    <div className="files-viewer-blend">
      <img src={rawUrl(latest.path, latest.mtimeMs)} alt={t("files.viewer.blendLatest")} draggable={false} className="files-viewer-image is-fit"
        onLoad={(event) => onNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} />
      <p className="text-caption text-ink-secondary">{t("files.viewer.blendLatest")}</p>
    </div>
  )
}

/** Files the viewer shows on its own (the rest open in a Mac app). */
export const viewable = (entry: FileEntryLike) => entry.kind === "file" && previewKind(entry) !== "none"
