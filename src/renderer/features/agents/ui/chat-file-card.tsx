"use client"

/**
 * Files an agent handed over in a chat (contract C2) on the desktop:
 *
 *   ChatFileCard   `[name](gora-asset://id)`  icon, name, size, «Открыть» (the built-in viewer: the dock «Файлы»,
 *                  or a window where the dock has no such tab), then «Открыть на компьютере», «Сохранить как…»,
 *                  «Показать в Finder» (after a save/open); a video or a sound also gets a player above the row
 *                  (nothing plays until asked). A file the viewer cannot show opens on the computer at once.
 *   ChatImage      `![alt](gora-asset://id)`  click opens a lightbox with «Сохранить»
 *   PathChip       an absolute server path in a link or inline code; a click
 *                  asks the server (`chatFiles.resolvePath`) to import the file
 *                  into the asset store and opens it in the viewer
 *   PathRef        a path in prose, inline code or a link: a chip only when the server says the file exists and may be opened
 *
 * Bytes never go through here: «Открыть» and «Сохранить как…» are done by the
 * main process through the asset protocol (`window.goraChatFiles`), previews
 * (image, PDF, text) load `gora-asset://<id>` straight into the page. A
 * `gora-asset://` link is never given to `shell.openExternal`.
 */
import { createContext, memo, useCallback, useContext, useEffect, useState, type ReactNode } from "react"
import { toast } from "sonner"
import { Archive, ChevronLeft, ChevronRight, Download, ExternalLink, Eye, FileCode, FileImage, FileText, FileVideo, Folder } from "../../../icons/gora"
import { IconSpinner } from "../../../components/ui/icons"
import { ArtifactCard } from "./artifact-card"
import { ARTIFACT_ASSET_KIND } from "../../../../shared/artifacts"
import { DeckCard } from "./deck-card"
import { DECK_ASSET_KIND } from "../../../../shared/presentations/schema"
import { StudioAudioIcon } from "../../../icons/gora/studio-audio"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../../../components/ui/dialog"
import { currentIntlLocale, translate, useT } from "../../../lib/i18n"
import { trpc, trpcUntypedClient } from "../../../lib/trpc"
import { cn } from "../../../lib/utils"
import { useDock } from "../../dock/use-dock"
import { AssetViewerBody } from "../../dock/tabs/asset-viewer-body"
import {
  chatFileIconKind,
  chatFileKind,
  chatViewKind,
  assetIdFromHref,
  isResolveError,
  looksLikeFilePath,
  type ChatFileRef,
  type ResolvePathResult,
} from "../../../../shared/chat-files"

/** The chat whose messages are on screen: `PathChip` resolves paths inside its project. */
const ChatFilesContext = createContext<string | null>(null)

export function ChatFilesProvider({ chatId, children }: { chatId: string | null | undefined; children: ReactNode }) {
  return <ChatFilesContext.Provider value={chatId ?? null}>{children}</ChatFilesContext.Provider>
}

export const useChatFilesChatId = (): string | null => useContext(ChatFilesContext)

export interface ChatFileInfo {
  assetId: string
  name: string
  mime: string
  size: number
}

export const assetUrl = (assetId: string) => `gora-asset://${assetId}`

export function formatFileSize(bytes: number): string {
  const number = (value: number) => new Intl.NumberFormat(currentIntlLocale(), { maximumFractionDigits: value < 10 ? 1 : 0 }).format(value)
  if (!Number.isFinite(bytes) || bytes < 0) return ""
  if (bytes < 1024) return translate("chatTools.chatFile.size.b", { value: bytes })
  if (bytes < 1024 * 1024) return translate("chatTools.chatFile.size.kb", { value: number(bytes / 1024) })
  if (bytes < 1024 * 1024 * 1024) return translate("chatTools.chatFile.size.mb", { value: number(bytes / 1024 / 1024) })
  return translate("chatTools.chatFile.size.gb", { value: number(bytes / 1024 / 1024 / 1024) })
}

/** The IPC error carries the main process's code in its message. */
function errorMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  if (/not_found|invalid_asset/.test(text)) return translate("chatTools.chatFile.error.notFound")
  if (/no_connection/.test(text)) return translate("chatTools.chatFile.error.noConnection")
  return translate("chatTools.chatFile.error.failed")
}

export function FileIcon({ mime, name, className }: { mime: string; name: string; className?: string }) {
  const kind = chatFileIconKind(mime, name)
  const Icon = kind === "image" ? FileImage : kind === "video" ? FileVideo : kind === "audio" ? StudioAudioIcon : kind === "archive" ? Archive : kind === "code" ? FileCode : FileText
  return <Icon className={className} />
}

interface FileActions {
  busy: "open" | "save" | null
  localPath: string | null
  open: () => Promise<void>
  save: () => Promise<void>
  reveal: () => Promise<void>
  available: boolean
}

export function useFileActions(file: ChatFileInfo): FileActions {
  const [busy, setBusy] = useState<"open" | "save" | null>(null)
  const [localPath, setLocalPath] = useState<string | null>(null)
  const bridge = typeof window === "undefined" ? undefined : window.goraChatFiles

  const run = async (kind: "open" | "save", job: () => Promise<void>) => {
    setBusy(kind)
    try {
      await job()
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setBusy(null)
    }
  }

  return {
    busy,
    localPath,
    available: Boolean(bridge),
    open: () =>
      run("open", async () => {
        if (!bridge) throw new Error("unavailable")
        const result = await bridge.open({ assetId: file.assetId, name: file.name, size: file.size })
        setLocalPath(result.path)
        if (!result.opened) toast(translate(result.reason === "runnable" ? "chatTools.chatFile.runnable" : "chatTools.chatFile.noApp"))
      }),
    save: () =>
      run("save", async () => {
        if (!bridge) throw new Error("unavailable")
        const result = await bridge.saveAs({ assetId: file.assetId, name: file.name })
        if (result.saved) {
          setLocalPath(result.path)
          toast.success(translate("chatTools.chatFile.saved"))
        }
      }),
    reveal: async () => {
      if (!bridge || !localPath) return
      await bridge.reveal(localPath).catch(() => undefined)
    },
  }
}

/**
 * «Открыть»: shows the file in the built-in viewer. In the dock «Файлы» when the chat has that tab on screen
 * (a working copy, not Hub); otherwise `onFallback` (a window with the same viewer). A file the viewer cannot
 * draw (office documents, archives, programs) is `viewable: false`: the caller opens it on the computer.
 */
export function useOpenInViewer(file: ChatFileRef, onFallback: () => void) {
  const chatId = useChatFilesChatId()
  const { openPanel } = useDock({ chatId })
  const open = useCallback(() => {
    if (chatId) {
      const result = openPanel("files", { reveal: { kind: "asset", asset: file } })
      if (result.shown !== false) return
    }
    onFallback()
  }, [chatId, openPanel, file, onFallback])
  return open
}

export const smallButton =
  "inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-meta text-ink-secondary transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:pointer-events-none disabled:opacity-50"

function FileRow({ file, children }: { file: ChatFileInfo; children?: ReactNode }) {
  const t = useT()
  const actions = useFileActions(file)
  const [previewing, setPreviewing] = useState(false)
  const kind = chatFileKind(file.mime, file.name)
  const previewable = chatViewKind(file.mime, file.name) !== "other"
  const openInViewer = useOpenInViewer(file, useCallback(() => setPreviewing(true), []))
  // A video or a sound the player cannot read (an odd codec) falls back to the plain file row.
  const [mediaFailed, setMediaFailed] = useState(false)
  const inline = (kind === "video" || kind === "audio") && !mediaFailed
  const row = (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-2 px-2.5 py-2",
        inline ? "w-full" : "my-0.5 w-[min(100%,26rem)] rounded-lg border border-hairline bg-background align-middle",
      )}
      data-chat-file-card={inline ? undefined : ""}
      data-chat-file-row
    >
      {previewable ? (
        <span className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left" data-chat-file-title onClick={openInViewer}>
          <FileIcon mime={file.mime} name={file.name} className="size-5 shrink-0 text-muted-foreground" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-body text-foreground" title={file.name}>
              {file.name}
            </span>
            <span className="truncate text-meta text-muted-foreground">{formatFileSize(file.size)}</span>
          </span>
        </span>
      ) : (
        <>
          <FileIcon mime={file.mime} name={file.name} className="size-5 shrink-0 text-muted-foreground" />
          <span className="flex min-w-0 flex-1 flex-col text-left">
            <span className="truncate text-body text-foreground" title={file.name}>
              {file.name}
            </span>
            <span className="truncate text-meta text-muted-foreground">{formatFileSize(file.size)}</span>
          </span>
        </>
      )}
      {previewable ? (
        <>
          <button type="button" className={cn(smallButton, "border border-hairline bg-foreground/[0.06] text-foreground")} data-chat-file-open onClick={openInViewer}>
            <Eye className="size-3.5" />
            {t("chatTools.chatFile.open")}
          </button>
          <button
            type="button"
            className={cn(smallButton, "px-1.5")}
            aria-label={t("chatTools.chatFile.openLocal")}
            title={t("chatTools.chatFile.openLocal")}
            disabled={actions.busy !== null || !actions.available}
            onClick={() => void actions.open()}
          >
            {actions.busy === "open" ? <IconSpinner className="size-3.5" /> : <ExternalLink className="size-3.5" />}
          </button>
        </>
      ) : (
        <button
          type="button"
          className={cn(smallButton, "px-1.5")}
          aria-label={t("chatTools.chatFile.openLocal")}
          title={t("chatTools.chatFile.openLocal")}
          data-chat-file-open
          disabled={actions.busy !== null || !actions.available}
          onClick={() => void actions.open()}
        >
          {actions.busy === "open" ? <IconSpinner className="size-3.5" /> : <ExternalLink className="size-3.5" />}
        </button>
      )}
      <button
        type="button"
        className={cn(smallButton, "px-1.5")}
        aria-label={t("chatTools.chatFile.saveAs")}
        title={t("chatTools.chatFile.saveAs")}
        disabled={actions.busy !== null || !actions.available}
        onClick={() => void actions.save()}
      >
        {actions.busy === "save" ? <IconSpinner className="size-3.5" /> : <Download className="size-3.5" />}
      </button>
      {actions.localPath && (
        <button
          type="button"
          className={cn(smallButton, "px-1.5")}
          aria-label={t("chatTools.chatFile.reveal")}
          title={t("chatTools.chatFile.reveal")}
          onClick={() => void actions.reveal()}
        >
          <Folder className="size-3.5" />
        </button>
      )}
      {children}
      {previewing && <ChatFilePreview file={file} onClose={() => setPreviewing(false)} />}
    </span>
  )
  if (!inline) return row
  return (
    <span
      className="my-1 inline-flex w-[min(100%,26rem)] max-w-full flex-col overflow-hidden rounded-lg border border-hairline bg-background align-middle"
      data-chat-file-card
      data-chat-file-kind={kind}
    >
      {kind === "audio"
        ? <ChatAudio file={file} className="w-full" onError={() => setMediaFailed(true)} />
        : <ChatVideo file={file} className="max-h-80 w-full bg-black" onError={() => setMediaFailed(true)} />}
      {row}
    </span>
  )
}

/** The player of a sound file: only metadata loads until the owner presses play; it never starts by itself. */
export function ChatAudio({ file, className, onError }: { file: ChatFileInfo; className?: string; onError?: () => void }) {
  return (
    <audio
      src={assetUrl(file.assetId)}
      controls
      preload="metadata"
      aria-label={file.name}
      className={className}
      onError={onError}
      data-chat-file-audio
    />
  )
}

/**
 * The player of a video file: only metadata loads until the owner presses play, and it starts silent (the player's own
 * control turns the sound on). `#t=0.1` makes the first frame the poster.
 */
export function ChatVideo({ file, className, onError }: { file: ChatFileInfo; className?: string; onError?: () => void }) {
  return (
    <video
      src={`${assetUrl(file.assetId)}#t=0.1`}
      controls
      muted
      playsInline
      preload="metadata"
      aria-label={file.name}
      className={className}
      onError={onError}
      data-chat-file-video
    />
  )
}

/** `[name](gora-asset://id)` for a file that is not an image: metadata from `assets.get`, then the card. */
export const ChatFileCard = memo(function ChatFileCard({ assetId, label }: { assetId: string; label?: ReactNode }) {
  const t = useT()
  const query = trpc.assets.get.useQuery({ id: assetId }, { staleTime: Infinity, retry: false })
  const asset = query.data

  if (query.isLoading) {
    return (
      <span className="my-0.5 inline-flex items-center gap-2 text-body text-muted-foreground" data-chat-file-state="loading">
        <IconSpinner className="size-3.5" />
        {label}
      </span>
    )
  }
  if (!asset) {
    return (
      <span className="my-0.5 inline-flex items-center gap-2 text-body text-muted-foreground" data-chat-file-state="unavailable">
        <FileText className="size-4 shrink-0" />
        <span className="truncate">{label}</span>
        <span className="text-meta">{t("chatTools.chatFile.unavailable")}</span>
      </span>
    )
  }
  const row = <FileRow file={{ assetId: asset.id, name: asset.name, mime: asset.mime, size: asset.size }} />
  // A published artifact version: the live card (a trimmed or unknown one stays a plain file).
  if (asset.kind === ARTIFACT_ASSET_KIND) return <ArtifactCard assetId={asset.id} label={label} fallback={row} />
  // A presentation snapshot: the deck card (a trimmed or unreadable one stays a plain file).
  if (asset.kind === DECK_ASSET_KIND) return <DeckCard assetId={asset.id} label={label} fallback={row} />
  return row
})

/** The same viewer as the dock «Файлы», in a window: where the chat has no such tab (Hub) or no dock. */
function ChatFilePreview({ file, onClose }: { file: ChatFileInfo; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent showCloseButton={false} className="flex h-[min(80vh,46rem)] w-[min(56rem,92vw)] max-w-none flex-col gap-0 overflow-hidden p-0" aria-describedby={undefined}>
        <DialogHeader className="sr-only">
          <DialogTitle>{file.name}</DialogTitle>
        </DialogHeader>
        <AssetViewerBody asset={file} inWindow onClose={onClose} />
      </DialogContent>
    </Dialog>
  )
}

const assetIdOfSrc = (src: string | undefined): string | null =>
  typeof src === "string" ? /^gora-asset:\/\/([a-z0-9]{8,64})\/?$/i.exec(src)?.[1]?.toLowerCase() ?? null : null

/** `![alt](src)`: the picture, and for an asset a lightbox with «Сохранить» on click. */
export const ChatImage = memo(function ChatImage({ src, alt, className }: { src?: string; alt?: string; className?: string }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)
  if (!src) return null
  if (failed) return <span className="text-meta text-muted-foreground">{alt || t("chatTools.imageItem.loadFailed")}</span>

  return (
    <>
      <img
        src={src}
        alt={alt ?? ""}
        loading="lazy"
        onError={() => setFailed(true)}
        onClick={() => setOpen(true)}
        className={cn("my-1 inline-block max-h-96 max-w-full cursor-zoom-in rounded-lg border border-hairline object-contain", className)}
      />
      {open && <ImageLightbox items={[{ src, alt }]} onClose={() => setOpen(false)} />}
    </>
  )
})

export interface GalleryItem {
  src: string
  alt?: string
}

/** Tiles shown for 7+ images; the last one carries «+N». */
const GALLERY_MAX_TILES = 6

function GalleryTile({ item, index, onOpen, extra, single }: { item: GalleryItem; index: number; onOpen: (index: number) => void; extra?: number; single?: boolean }) {
  const t = useT()
  const [failed, setFailed] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const label = item.alt || undefined
  return (
    <button
      type="button"
      data-gallery-tile
      title={label}
      aria-label={label ?? t("chatTools.imageItem.imageN", { n: index + 1 })}
      onClick={() => onOpen(index)}
      className={cn(
        "group relative block cursor-zoom-in overflow-hidden rounded-lg border border-hairline bg-muted",
        single ? (loaded ? "w-fit max-w-full" : "h-40 w-64 max-w-full") : "aspect-[4/3] w-full",
      )}
    >
      {failed ? (
        <span className="flex size-full items-center justify-center p-2 text-meta text-muted-foreground">{item.alt || t("chatTools.imageItem.loadFailed")}</span>
      ) : (
        <img
          src={item.src}
          alt={item.alt ?? ""}
          loading="lazy"
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          className={single ? "m-0 block max-h-80 max-w-full object-contain" : "absolute inset-0 m-0 h-full w-full object-cover object-left-top"}
        />
      )}
      {extra ? (
        <span data-gallery-more className="absolute inset-0 flex items-center justify-center bg-black/55 text-title font-medium text-white">+{extra}</span>
      ) : null}
      {label && !single && !extra ? (
        <span className="pointer-events-none absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/60 to-transparent px-2 pb-1 pt-4 text-left text-meta text-white opacity-0 transition-opacity group-hover:opacity-100">{label}</span>
      ) : null}
    </button>
  )
}

/**
 * Consecutive images of one message as one compact block: a single picture capped
 * in height, 2-4 in an equal-height grid, more with a «+N» tile; a click opens the lightbox
 * on that picture with arrows, keys and a counter. Tiles reserve their box (4:3 or a
 * fixed placeholder) so streaming images do not move the text.
 */
export const ChatImageGallery = memo(function ChatImageGallery({ items }: { items: GalleryItem[] }) {
  const [openAt, setOpenAt] = useState<number | null>(null)
  const count = items.length
  if (count === 0) return null
  const overflow = count > GALLERY_MAX_TILES
  const visible = overflow ? items.slice(0, GALLERY_MAX_TILES) : items
  const cols = count === 1 ? "" : count === 2 || count === 4 ? "grid-cols-2" : "grid-cols-3"
  return (
    <>
      <div
        data-chat-gallery
        data-count={count}
        className={cn("my-1", count === 1 ? "flex" : cn("grid max-w-xl gap-1.5", cols))}
      >
        {visible.map((item, index) => (
          <GalleryTile
            key={`${index}:${item.src}`}
            item={item}
            index={index}
            single={count === 1}
            onOpen={setOpenAt}
            extra={overflow && index === GALLERY_MAX_TILES - 1 ? count - (GALLERY_MAX_TILES - 1) : undefined}
          />
        ))}
      </div>
      {openAt !== null && <ImageLightbox items={items} startIndex={openAt} onClose={() => setOpenAt(null)} />}
    </>
  )
})

const navButton = "absolute top-1/2 z-10 flex size-9 -translate-y-1/2 items-center justify-center rounded-full bg-black/50 text-white transition-colors hover:bg-black/70"

export function ImageLightbox({ items, startIndex = 0, onClose }: { items: GalleryItem[]; startIndex?: number; onClose: () => void }) {
  const t = useT()
  const [index, setIndex] = useState(Math.min(Math.max(startIndex, 0), Math.max(items.length - 1, 0)))
  const multiple = items.length > 1
  const current = items[index] ?? items[0]
  const src = current?.src ?? ""
  const alt = current?.alt
  const assetId = assetIdOfSrc(src)
  const meta = trpc.assets.get.useQuery({ id: assetId ?? "" }, { enabled: Boolean(assetId), staleTime: Infinity, retry: false })
  const file: ChatFileInfo | null = assetId
    ? { assetId, name: meta.data?.name || alt || "image", mime: meta.data?.mime || "image/png", size: meta.data?.size ?? 0 }
    : null
  const actions = useFileActions(file ?? { assetId: "", name: "", mime: "", size: 0 })
  const step = (delta: number) => setIndex((i) => (i + delta + items.length) % items.length)

  useEffect(() => {
    if (!multiple) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") { e.preventDefault(); step(-1) }
      else if (e.key === "ArrowRight") { e.preventDefault(); step(1) }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [multiple, items.length])

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="flex max-h-[92vh] w-[min(64rem,94vw)] max-w-none flex-col gap-3 overflow-hidden p-3" aria-describedby={undefined}>
        <DialogHeader className="flex-row items-center gap-3 pr-8">
          <DialogTitle className="min-w-0 flex-1 truncate text-body font-medium">{file?.name ?? alt ?? ""}</DialogTitle>
          {multiple && <span data-lightbox-counter className="shrink-0 text-meta tabular-nums text-muted-foreground">{index + 1} / {items.length}</span>}
          {file && (
            <button type="button" className={smallButton} disabled={actions.busy !== null || !actions.available} onClick={() => void actions.save()}>
              <Download className="size-3.5" />
              {t("chatTools.chatFile.save")}
            </button>
          )}
        </DialogHeader>
        <div className="relative min-h-0 flex-1 overflow-auto">
          <img src={src} alt={alt ?? ""} className="mx-auto max-h-[78vh] max-w-full object-contain" />
          {multiple && (
            <>
              <button type="button" className={cn(navButton, "left-2")} aria-label={t("chatTools.imageItem.previous")} onClick={() => step(-1)}>
                <ChevronLeft className="size-5" />
              </button>
              <button type="button" className={cn(navButton, "right-2")} aria-label={t("chatTools.imageItem.next")} onClick={() => step(1)}>
                <ChevronRight className="size-5" />
              </button>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

type PathState = { status: "idle" } | { status: "loading" } | { status: "ok"; file: ChatFileInfo } | { status: "error"; code: "not_found" | "outside" | "too_large" | "failed" }

/** An absolute server path in a link or inline code: resolved on click, then opened in the viewer. */
export const PathChip = memo(function PathChip({ path, chatId, label }: { path: string; chatId: string; label?: ReactNode }) {
  const t = useT()
  const [state, setState] = useState<PathState>({ status: "idle" })
  const [previewing, setPreviewing] = useState(false)
  const name = path.split("/").filter(Boolean).pop() ?? path
  const { openPanel } = useDock({ chatId })

  const resolve = async () => {
    if (state.status === "loading") return
    setState({ status: "loading" })
    try {
      const result = (await trpcUntypedClient.mutation("chatFiles.resolvePath", { chatId, path })) as ResolvePathResult
      if (isResolveError(result)) return setState({ status: "error", code: result.error })
      const file = { assetId: result.assetId, name: result.name, mime: result.mime, size: result.size }
      setState({ status: "idle" })
      if (chatViewKind(file.mime, file.name) === "other") {
        // nothing in the viewer for it: the card (open on the computer, save) as before
        setState({ status: "ok", file })
        return
      }
      if (openPanel("files", { reveal: { kind: "asset", asset: file } }).shown === false) setPreviewing(true)
      setPreviewFile(file)
    } catch {
      setState({ status: "error", code: "failed" })
    }
  }
  const [previewFile, setPreviewFile] = useState<ChatFileInfo | null>(null)

  if (state.status === "ok") return <FileRow file={state.file} />

  const error = state.status === "error" ? state.code : null
  return (
    <>
      <button
        type="button"
        onClick={() => void resolve()}
        title={path}
        data-path-chip
        data-path-state={state.status === "error" ? state.code : state.status}
        className={cn(
          "inline-flex max-w-full items-center gap-1 rounded-md bg-foreground/[0.06] px-1.5 py-px align-baseline font-mono text-caption transition-colors hover:bg-foreground/[0.1]",
          error ? "text-muted-foreground" : "text-foreground",
        )}
      >
        {state.status === "loading" ? <IconSpinner className="size-3 shrink-0" /> : <FileText className="size-3 shrink-0 text-muted-foreground" />}
        <span className="truncate">{label ?? name}</span>
        {error && <span className="shrink-0 font-sans text-meta">{t(`chatTools.chatFile.path.${error}`)}</span>}
      </button>
      {previewing && previewFile && <ChatFilePreview file={previewFile} onClose={() => setPreviewing(false)} />}
    </>
  )
})

/**
 * A path written in prose, inline code or a link (`src/a.ts`, `docs/plan.md`, `/srv/x/report.pdf`): the server is asked
 * (after a short pause, so a path still streaming costs nothing) whether it names a file this chat may open. If so it is a
 * `PathChip`; if not, the text stays as it was. Also nothing without a chat.
 */
export const PathRef = memo(function PathRef({ path, fallback, children }: { path: string; fallback?: ReactNode; children?: ReactNode }) {
  const chatId = useChatFilesChatId()
  const [ready, setReady] = useState(false)
  const valid = Boolean(chatId) && looksLikeFilePath(path, { bare: true })
  useEffect(() => {
    if (!valid) return
    const timer = setTimeout(() => setReady(true), 500)
    return () => { clearTimeout(timer); setReady(false) }
  }, [valid, path])
  const query = trpc.chatFiles.check.useQuery({ chatId: chatId ?? "", path }, { enabled: valid && ready, staleTime: 60_000, retry: false })
  if (chatId && query.data?.exists) return <PathChip path={path} chatId={chatId} label={children ?? path} />
  return <>{fallback ?? children ?? path}</>
})

/** What a `data-file` part of a user message carries (the uploaded document, by asset id). */
export interface AttachedFilePart {
  type?: string
  data?: { assetId?: string; url?: string; filename?: string; name?: string; mediaType?: string; mime?: string; size?: number }
}

/** The documents a user attached to a message, as the same cards agents' files get. */
export function ChatAttachedFile({ part }: { part: AttachedFilePart }) {
  const t = useT()
  const data = part.data ?? {}
  const assetId = data.assetId ?? assetIdFromHref(data.url) ?? null
  const name = data.filename ?? data.name ?? "file"
  if (!assetId) {
    return (
      <span className="inline-flex max-w-full items-center gap-2 rounded-lg border border-hairline px-2.5 py-2 text-body text-muted-foreground" data-chat-file-state="unavailable" title={t("chatTools.chatFile.unavailable")}>
        <FileText className="size-5 shrink-0" />
        <span className="truncate">{name}</span>
      </span>
    )
  }
  return <FileRow file={{ assetId, name, mime: data.mediaType ?? data.mime ?? "application/octet-stream", size: data.size ?? 0 }} />
}
