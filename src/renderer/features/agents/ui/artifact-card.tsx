"use client"

/**
 * Artifacts an agent published in a chat (`artifact_publish`): `[title](gora-asset://<version>)` where the asset is
 * a `chat-artifact`. The chat shows a card with a live preview; a click opens it in the dock's «Артефакт» tab beside
 * the chat (versions, source, copy, download, full screen); the dialog is the full-screen mode and the Hub fallback.
 *
 * html and svg run in a sandboxed iframe (`sandbox="allow-scripts"`, no same-origin, strict CSP, see
 * shared/artifacts.ts); markdown and mermaid go through the app's own sanitized renderers. Bytes load through
 * `gora-asset://`, metadata through `artifacts.forAsset`.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { atom, useAtom } from "jotai"
import { atomFamily } from "jotai/utils"
import { useQueryClient } from "@tanstack/react-query"
import { useTheme } from "next-themes"
import { toast } from "sonner"
import { Artifact, Check, ChevronDown, Copy, Download, FileCode, Maximize2, X } from "../../../icons/gora"
import { IconSpinner } from "../../../components/ui/icons"
import { ChatMarkdownRenderer } from "../../../components/chat-markdown-renderer"
import { MermaidBlock } from "../../../components/mermaid-block"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../../../components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu"
import { useT } from "../../../lib/i18n"
import { useDock } from "../../dock/use-dock"
import { useChatFilesChatId } from "./chat-file-card"
import { trpc } from "../../../lib/trpc"
import { cn } from "../../../lib/utils"
import {
  ARTIFACT_CSP, ARTIFACT_KIND_INFO, ARTIFACT_SANDBOX, buildArtifactDocument, type ArtifactKind, type ArtifactMeta,
} from "../../../../shared/artifacts"

const assetUrl = (assetId: string) => `gora-asset://${assetId}`

const sourceCache = new Map<string, string>()

/** The text of a stored version (immutable per asset id, so cached for the session). */
function useArtifactSource(assetId: string | null): { source: string | null; error: boolean } {
  const [state, setState] = useState<{ id: string; source: string | null; error: boolean } | null>(null)
  useEffect(() => {
    if (!assetId) return
    const cached = sourceCache.get(assetId)
    if (cached !== undefined) { setState({ id: assetId, source: cached, error: false }); return }
    const controller = new AbortController()
    fetch(assetUrl(assetId), { signal: controller.signal })
      .then((response) => (response.ok ? response.text() : Promise.reject(new Error(String(response.status)))))
      .then((text) => { sourceCache.set(assetId, text); setState({ id: assetId, source: text, error: false }) })
      .catch(() => !controller.signal.aborted && setState({ id: assetId, source: null, error: true }))
    return () => controller.abort()
  }, [assetId])
  return state && state.id === assetId ? { source: state.source, error: state.error } : { source: null, error: false }
}

function useIsDark(): boolean {
  const { resolvedTheme } = useTheme()
  return resolvedTheme !== "light"
}

/**
 * What the owner chose to look at in an artifact (an older version, the source instead of the page). Kept per artifact outside the panel,
 * so the dock tab, the full-screen dialog and a re-opened tab all show the same thing.
 */
const artifactViewAtom = atomFamily((_artifactId: string) => atom<{ picked: number | null; source: boolean }>({ picked: null, source: false }))

/** The sandboxed page of an html or svg artifact. The theme is switched in place (postMessage), without reloading it. */
export function ArtifactFrame({ kind, source, dark, title, className }: { kind: "html" | "svg"; source: string; dark: boolean; title: string; className?: string }) {
  const ref = useRef<HTMLIFrameElement>(null)
  const darkRef = useRef(dark)
  darkRef.current = dark
  const doc = useMemo(() => buildArtifactDocument(kind, source, { dark: darkRef.current }), [kind, source])
  useEffect(() => {
    ref.current?.contentWindow?.postMessage({ goraTheme: dark ? "dark" : "light" }, "*")
  }, [dark])
  const hardened = { csp: ARTIFACT_CSP } as Record<string, string>
  return (
    <iframe
      ref={ref}
      title={title}
      srcDoc={doc}
      sandbox={ARTIFACT_SANDBOX}
      referrerPolicy="no-referrer"
      allow=""
      loading="lazy"
      data-artifact-frame
      className={cn("block size-full border-0 bg-transparent", className)}
      {...hardened}
    />
  )
}

/** The rendered artifact of any kind. */
export function ArtifactBody({ kind, source, title, dark, compact }: { kind: ArtifactKind; source: string; title: string; dark: boolean; compact?: boolean }) {
  if (kind === "html" || kind === "svg") return <ArtifactFrame kind={kind} source={source} dark={dark} title={title} />
  if (kind === "mermaid") return <div className={compact ? "p-2" : "p-3"} data-artifact-mermaid><MermaidBlock code={source} bare={compact} /></div>
  return <div className={cn("p-4", compact && "text-meta")} data-artifact-markdown><ChatMarkdownRenderer content={source} size={compact ? "sm" : "md"} /></div>
}

/** The accent of the artifact content (--gora-accent): lightened on dark surfaces so the icon reads. */
const accentIcon = (dark: boolean) => cn("size-4 shrink-0", dark ? "text-[#6f8cff]" : "text-[#0034ff]")

const smallButton =
  "inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-meta text-ink-secondary transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:pointer-events-none disabled:opacity-50"

function kindLabel(kind: ArtifactKind): string {
  return kind === "html" ? "HTML" : kind === "svg" ? "SVG" : kind === "mermaid" ? "Mermaid" : "Markdown"
}

function useArtifactActions(name: string, assetId: string | null, source: string | null) {
  const t = useT()
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    if (source === null) return
    try {
      await navigator.clipboard.writeText(source)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      toast.error(t("chatTools.artifact.copyFailed"))
    }
  }
  const download = async () => {
    if (!assetId || source === null) return
    const bridge = typeof window === "undefined" ? undefined : window.goraChatFiles
    try {
      if (bridge) {
        const result = await bridge.saveAs({ assetId, name })
        if (result.saved) toast.success(t("chatTools.chatFile.saved"))
        return
      }
      const url = URL.createObjectURL(new Blob([source], { type: "text/plain;charset=utf-8" }))
      const link = document.createElement("a")
      link.href = url
      link.download = name
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 2000)
    } catch {
      toast.error(t("chatTools.chatFile.error.failed"))
    }
  }
  return { copied, copy, download }
}

function fileNameOf(artifact: ArtifactMeta, n: number): string {
  const slug = artifact.title.replace(/[^\p{L}\p{N}.\-_ ()]+/gu, "_").trim().slice(0, 80) || "artifact"
  return `${slug}${n > 1 ? `-v${n}` : ""}.${ARTIFACT_KIND_INFO[artifact.kind].ext}`
}

/**
 * The opened artifact: one header row (icon, title, kind, version, source, copy, download, full screen, close) over the
 * rendered body. The dock's «Артефакт» tab and the full-screen dialog both draw it.
 */
export function ArtifactPanel({
  artifact, onClose, onToggleFull, full, title,
}: {
  artifact: ArtifactMeta
  onClose: () => void
  onToggleFull: () => void
  full?: boolean
  /** The title element; the dialog passes its `DialogTitle`. */
  title?: ReactNode
}) {
  const t = useT()
  const dark = useIsDark()
  const latest = artifact.versions[artifact.versions.length - 1]!
  // A version the owner picked stays; otherwise the panel follows the newest one (the agent publishes v2 while it is open).
  const [view, setView] = useAtom(artifactViewAtom(artifact.id))
  const { picked, source: showSource } = view
  const setPicked = (n: number | null) => setView((prev) => ({ ...prev, picked: n }))
  const setShowSource = (update: (prev: boolean) => boolean) => setView((prev) => ({ ...prev, source: update(prev.source) }))
  const current = artifact.versions.find((candidate) => candidate.n === (picked ?? latest.n)) ?? latest
  const { source, error } = useArtifactSource(current.assetId)
  const actions = useArtifactActions(fileNameOf(artifact, current.n), current.assetId, source)
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col" data-artifact-panel>
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-hairline px-3">
        <Artifact className={accentIcon(dark)} />
        {title ?? <span className="min-w-0 flex-1 truncate text-body font-medium" title={artifact.title}>{artifact.title}</span>}
        <span className="shrink-0 text-meta text-muted-foreground">{kindLabel(artifact.kind)}</span>
        {artifact.versions.length > 1 && (
          <DropdownMenu>
            <DropdownMenuTrigger className={cn(smallButton, "outline-none focus-visible:ring-0")} aria-label={t("chatTools.artifact.version")} data-artifact-versions>
              {t("chatTools.artifact.versionN", { n: current.n })}
              <ChevronDown className="size-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-24">
              {[...artifact.versions].reverse().map((candidate) => (
                <DropdownMenuItem key={candidate.n} onSelect={() => setPicked(candidate.n === latest.n ? null : candidate.n)} className={cn(candidate.n === current.n && "text-foreground")}>
                  {t("chatTools.artifact.versionN", { n: candidate.n })}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <button type="button" className={cn(smallButton, "px-1.5", showSource && "bg-foreground/[0.06] text-foreground")} onClick={() => setShowSource((v) => !v)} title={t("chatTools.artifact.source")} aria-pressed={showSource} data-artifact-source-toggle>
          <FileCode className="size-3.5" />
        </button>
        <button type="button" className={cn(smallButton, "px-1.5")} disabled={source === null} onClick={() => void actions.copy()} title={t("chatTools.artifact.copy")}>
          {actions.copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        </button>
        <button type="button" className={cn(smallButton, "px-1.5")} disabled={source === null} onClick={() => void actions.download()} title={t("chatTools.artifact.download")}>
          <Download className="size-3.5" />
        </button>
        <button type="button" className={cn(smallButton, "px-1.5", full && "bg-foreground/[0.06] text-foreground")} onClick={onToggleFull} title={t("chatTools.artifact.fullscreen")} aria-pressed={!!full} data-artifact-fullscreen>
          <Maximize2 className="size-3.5" />
        </button>
        <button type="button" className={cn(smallButton, "px-1.5")} onClick={onClose} title={t("chatTools.artifact.close")} data-artifact-close>
          <X className="size-3.5" />
        </button>
      </div>
      <div className="relative min-h-0 flex-1 overflow-auto bg-background">
        {source === null ? (
          <div className="flex h-full items-center justify-center text-meta text-muted-foreground">
            {error ? t("chatTools.chatFile.error.failed") : <IconSpinner className="size-4" />}
          </div>
        ) : showSource ? (
          <pre className="whitespace-pre-wrap break-words p-4 font-mono text-caption text-foreground" data-artifact-source>{source}</pre>
        ) : (
          <ArtifactBody kind={artifact.kind} source={source} title={artifact.title} dark={dark} />
        )}
      </div>
    </div>
  )
}

/** The dialog: where there is no dock panel (Hub) and the full-screen mode of the panel. */
export function ArtifactViewer({ artifact, onClose, initialFull = false }: { artifact: ArtifactMeta; onClose: () => void; initialFull?: boolean }) {
  const [full, setFull] = useState(initialFull)
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        data-artifact-viewer
        className={cn(
          "flex flex-col gap-0 overflow-hidden p-0",
          full
            ? "!left-0 !top-0 !h-screen !max-h-none !w-screen !max-w-none !translate-x-0 !translate-y-0 !rounded-none"
            : "h-[min(52rem,90vh)] w-[min(72rem,94vw)] max-w-none",
        )}
      >
        <ArtifactPanel
          key={artifact.id}
          artifact={artifact}
          onClose={onClose}
          full={full}
          // Opened from the dock panel, full screen is the dialog itself: the button returns to the panel
          onToggleFull={initialFull ? onClose : () => setFull((v) => !v)}
          title={<DialogTitle className="min-w-0 flex-1 truncate text-body font-medium" title={artifact.title}>{artifact.title}</DialogTitle>}
        />
      </DialogContent>
    </Dialog>
  )
}

/**
 * «Открыть» on an artifact card: in the dock's «Артефакт» tab of the chat (beside the chat, another card switches it);
 * where the chat has no dock (Hub) `onFallback` opens the dialog.
 */
export function useOpenArtifact(assetId: string, onFallback: () => void) {
  const chatId = useChatFilesChatId()
  const { openPanel } = useDock({ chatId })
  return useCallback(() => {
    if (chatId && openPanel("artifact", { reveal: { kind: "artifact", assetId } }).shown !== false) return
    onFallback()
  }, [chatId, openPanel, assetId, onFallback])
}

const FRAME_W = 960
const FRAME_H = 600
const TEXT_MAX_H = 240

/** html and svg in the card: the page lays out at 960x600 and is scaled down to the card width, so the thumbnail shows it whole. */
function ScaledPreview({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [scale, setScale] = useState(0.6)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => el.clientWidth > 0 && setScale(el.clientWidth / FRAME_W)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return (
    <span ref={ref} className="relative block w-full overflow-hidden" style={{ aspectRatio: `${FRAME_W} / ${FRAME_H}` }}>
      <span className="pointer-events-none absolute left-0 top-0 block origin-top-left" style={{ width: FRAME_W, height: FRAME_H, transform: `scale(${scale})` }}>{children}</span>
    </span>
  )
}

/** mermaid and markdown in the card: natural height up to a cap, with a fade when clipped. */
function ClippedPreview({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [clipped, setClipped] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => setClipped(el.scrollHeight > el.clientHeight + 1)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    if (el.firstElementChild) observer.observe(el.firstElementChild)
    return () => observer.disconnect()
  }, [])
  return (
    <span className="relative block">
      <span ref={ref} className="block overflow-hidden" style={{ maxHeight: TEXT_MAX_H }}>{children}</span>
      {clipped && <span aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-background to-transparent" />}
    </span>
  )
}

export function ArtifactCardView({ artifact, label }: { artifact: ArtifactMeta; label?: ReactNode }) {
  const t = useT()
  const dark = useIsDark()
  const [open, setOpen] = useState(false)
  const latest = artifact.versions[artifact.versions.length - 1]!
  const openArtifact = useOpenArtifact(latest.assetId, useCallback(() => setOpen(true), []))
  const { source } = useArtifactSource(latest.assetId)
  const actions = useArtifactActions(fileNameOf(artifact, latest.n), latest.assetId, source)
  return (
    <span
      className="my-1 flex w-[min(100%,36rem)] max-w-full flex-col overflow-hidden rounded-lg border border-hairline bg-background align-middle"
      data-artifact-card
      data-artifact-kind={artifact.kind}
    >
      <span className="flex items-center gap-2 px-2.5 py-1.5">
        <Artifact className={accentIcon(dark)} />
        <button type="button" className="flex min-w-0 flex-1 flex-col text-left" onClick={openArtifact}>
          <span className="truncate text-body text-foreground" title={artifact.title}>{artifact.title || label}</span>
          <span className="truncate text-meta text-muted-foreground">
            {kindLabel(artifact.kind)}
            {artifact.versions.length > 1 ? ` · ${t("chatTools.artifact.versionN", { n: latest.n })}` : ""}
          </span>
        </button>
        <button type="button" className={cn(smallButton, "px-1.5")} disabled={source === null} onClick={() => void actions.copy()} title={t("chatTools.artifact.copy")}>
          {actions.copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        </button>
        <button type="button" className={cn(smallButton, "px-1.5")} disabled={source === null} onClick={() => void actions.download()} title={t("chatTools.artifact.download")}>
          <Download className="size-3.5" />
        </button>
        <button type="button" className={cn(smallButton, "px-1.5")} onClick={openArtifact} title={t("chatTools.artifact.open")}>
          <Maximize2 className="size-3.5" />
        </button>
      </span>
      <span className="relative block border-t border-hairline" data-artifact-preview>
        {source === null ? (
          <span className="flex h-24 w-full items-center justify-center"><IconSpinner className="size-4 text-muted-foreground" /></span>
        ) : artifact.kind === "html" || artifact.kind === "svg" ? (
          <ScaledPreview><ArtifactBody kind={artifact.kind} source={source} title={artifact.title} dark={dark} compact /></ScaledPreview>
        ) : (
          <ClippedPreview><ArtifactBody kind={artifact.kind} source={source} title={artifact.title} dark={dark} compact /></ClippedPreview>
        )}
        <button type="button" aria-label={t("chatTools.artifact.open")} className="absolute inset-0 cursor-zoom-in" onClick={openArtifact} />
      </span>
      {open && <ArtifactViewer artifact={artifact} onClose={() => setOpen(false)} />}
    </span>
  )
}

/** The card of `[title](gora-asset://id)` when the asset is a published artifact version; null while loading or when it is not one. */
export const ArtifactCard = memo(function ArtifactCard({ assetId, label, fallback }: { assetId: string; label?: ReactNode; fallback?: ReactNode }) {
  const query = trpc.artifacts.forAsset.useQuery({ assetId }, { staleTime: 15_000, retry: false })
  const artifact = query.data?.artifact
  // A card for a version the open panels do not know yet (the agent just published v2 in the same chat): they look again now,
  // not at their next poll
  const queryClient = useQueryClient()
  const knownId = artifact?.id
  useEffect(() => {
    if (!knownId) return
    queryClient.invalidateQueries({
      predicate: (q) => {
        const data = q.state.data as { artifact?: ArtifactMeta | null } | undefined
        const known = data?.artifact
        return JSON.stringify(q.queryKey).includes("forAsset") && !!known && known.id === knownId && !known.versions.some((v) => v.assetId === assetId)
      },
    })
  }, [knownId, assetId, queryClient])
  if (query.isLoading) return null
  if (!artifact || artifact.versions.length === 0) return <>{fallback ?? null}</>
  return <ArtifactCardView artifact={artifact as ArtifactMeta} label={label} />
})
