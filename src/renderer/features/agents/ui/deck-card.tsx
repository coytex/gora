"use client"

/**
 * Presentations an agent made in a chat (`presentation` tool): `[title](gora-asset://<snapshot>)` where the asset is a
 * `chat-deck` (the deck as JSON, pictures inlined). The chat shows a card with the first slide, theme switch and PPTX /
 * PDF buttons; a click opens the viewer (all slides, arrows, thumbnails, full screen). Slides are drawn by the shared
 * renderer into a sandboxed iframe (`sandbox="allow-scripts"`, no same-origin, CSP without network, see
 * shared/presentations/render-html.ts).
 */
import { memo, useEffect, useMemo, useState, type ReactNode } from "react"
import { useTheme } from "next-themes"
import { toast } from "sonner"
import { Deck, Download, Maximize2, Moon, Sun, X } from "../../../icons/gora"
import { IconSpinner } from "../../../components/ui/icons"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../../../components/ui/dialog"
import { useT } from "../../../lib/i18n"
import { trpc } from "../../../lib/trpc"
import { cn } from "../../../lib/utils"
import { DECK_CSP, renderDeckHtml } from "../../../../shared/presentations/render-html"
import type { Deck as DeckData, ThemePreset } from "../../../../shared/presentations/schema"

const deckCache = new Map<string, DeckData>()

function useDeck(assetId: string): { deck: DeckData | null; error: boolean } {
  const [state, setState] = useState<{ id: string; deck: DeckData | null; error: boolean } | null>(null)
  useEffect(() => {
    const cached = deckCache.get(assetId)
    if (cached) { setState({ id: assetId, deck: cached, error: false }); return }
    const controller = new AbortController()
    fetch(`gora-asset://${assetId}`, { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
      .then((json: DeckData) => {
        if (!json || !Array.isArray(json.slides) || json.slides.length === 0) throw new Error("not a deck")
        deckCache.set(assetId, json)
        setState({ id: assetId, deck: json, error: false })
      })
      .catch(() => !controller.signal.aborted && setState({ id: assetId, deck: null, error: true }))
    return () => controller.abort()
  }, [assetId])
  return state && state.id === assetId ? { deck: state.deck, error: state.error } : { deck: null, error: false }
}

function useFontCss(): string | null {
  const query = trpc.presentations.fontCss.useQuery(undefined, { staleTime: Infinity, retry: false })
  return query.data ?? null
}

const accentIcon = (dark: boolean) => cn("size-4 shrink-0", dark ? "text-[#6f8cff]" : "text-[#0034ff]")
const smallButton =
  "inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-meta text-ink-secondary transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:pointer-events-none disabled:opacity-50"

/** The preset shown by the theme switch: the deck's own until the owner flips it. */
function useDeckTheme(deck: DeckData) {
  const [preset, setPreset] = useState<ThemePreset | null>(null)
  const current = preset ?? deck.theme.preset
  const dark = current === "gora-dark"
  return { preset: current, dark, toggle: () => setPreset(dark ? "gora-light" : "gora-dark") }
}

function useDeckExport(assetId: string, deck: DeckData) {
  const t = useT()
  const [busy, setBusy] = useState<"pptx" | "pdf" | null>(null)
  const mutation = trpc.presentations.export.useMutation()
  const run = async (format: "pptx" | "pdf") => {
    if (busy) return
    setBusy(format)
    try {
      const file = await mutation.mutateAsync({ assetId, format })
      const bridge = typeof window === "undefined" ? undefined : window.goraChatFiles
      if (bridge) {
        const result = await bridge.saveAs({ assetId: file.assetId, name: file.name })
        if (result.saved) toast.success(t("chatTools.chatFile.saved"))
      } else {
        const link = document.createElement("a")
        link.href = `gora-asset://${file.assetId}`
        link.download = file.name
        link.click()
      }
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : t("chatTools.deck.exportFailed"))
    } finally {
      setBusy(null)
    }
  }
  void deck
  return { busy, run }
}

function DeckFrame({ deck, mode, fontCss, preset, title, className }: { deck: DeckData; mode: "thumb" | "viewer"; fontCss: string; preset: ThemePreset; title: string; className?: string }) {
  const doc = useMemo(() => renderDeckHtml(deck, { mode, slide: 0, fontCss, preset }), [deck, mode, fontCss, preset])
  const hardened = { csp: DECK_CSP } as Record<string, string>
  return (
    <iframe
      title={title}
      srcDoc={doc}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      allow="fullscreen"
      data-deck-frame={mode}
      className={cn("block size-full border-0 bg-transparent", className)}
      {...hardened}
    />
  )
}

function ExportButtons({ assetId, deck, compact }: { assetId: string; deck: DeckData; compact?: boolean }) {
  const t = useT()
  const { busy, run } = useDeckExport(assetId, deck)
  return (
    <>
      {(["pptx", "pdf"] as const).map((format) => (
        <button key={format} type="button" className={cn(smallButton, compact && "px-1.5")} disabled={busy !== null} onClick={() => void run(format)} title={t("chatTools.deck.download", { format: format.toUpperCase() })} data-deck-export={format}>
          {busy === format ? <IconSpinner className="size-3.5" /> : <Download className="size-3.5" />}
          <span>{format.toUpperCase()}</span>
        </button>
      ))}
    </>
  )
}

function ThemeButton({ dark, onToggle }: { dark: boolean; onToggle: () => void }) {
  const t = useT()
  return (
    <button type="button" className={cn(smallButton, "px-1.5")} onClick={onToggle} title={t(dark ? "chatTools.deck.lightTheme" : "chatTools.deck.darkTheme")} aria-pressed={dark} data-deck-theme>
      {dark ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
    </button>
  )
}

export function DeckViewer({ assetId, deck, fontCss, initialPreset, onClose }: { assetId: string; deck: DeckData; fontCss: string; initialPreset: ThemePreset; onClose: () => void }) {
  const t = useT()
  const { resolvedTheme } = useTheme()
  const appDark = resolvedTheme !== "light"
  const [preset, setPreset] = useState<ThemePreset>(initialPreset)
  const dark = preset === "gora-dark"
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent showCloseButton={false} aria-describedby={undefined} data-deck-viewer className="flex h-[min(46rem,90vh)] w-[min(72rem,94vw)] max-w-none flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="flex-row items-center gap-2 border-b border-hairline px-3 py-2">
          <Deck className={accentIcon(appDark)} />
          <DialogTitle className="min-w-0 flex-1 truncate text-body font-medium" title={deck.title}>{deck.title}</DialogTitle>
          <span className="shrink-0 text-meta text-muted-foreground">{t("chatTools.deck.slides", { n: deck.slides.length })}</span>
          <ThemeButton dark={dark} onToggle={() => setPreset(dark ? "gora-light" : "gora-dark")} />
          <ExportButtons assetId={assetId} deck={deck} />
          <button type="button" className={smallButton} onClick={onClose} title={t("chatTools.deck.close")}><X className="size-3.5" /></button>
        </DialogHeader>
        <div className="min-h-0 flex-1 bg-background">
          <DeckFrame deck={deck} mode="viewer" fontCss={fontCss} preset={preset} title={deck.title} />
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function DeckCardView({ assetId, deck, label }: { assetId: string; deck: DeckData; label?: ReactNode }) {
  const t = useT()
  const { resolvedTheme } = useTheme()
  const appDark = resolvedTheme !== "light"
  const fontCss = useFontCss()
  const theme = useDeckTheme(deck)
  const [open, setOpen] = useState(false)
  return (
    <span className="my-1 flex w-[min(100%,36rem)] max-w-full flex-col overflow-hidden rounded-lg border border-hairline bg-background align-middle" data-deck-card>
      <span className="flex items-center gap-2 px-2.5 py-1.5">
        <Deck className={accentIcon(appDark)} />
        <button type="button" className="flex min-w-0 flex-1 flex-col text-left" onClick={() => setOpen(true)}>
          <span className="truncate text-body text-foreground" title={deck.title}>{deck.title || label}</span>
          <span className="truncate text-meta text-muted-foreground">{t("chatTools.deck.slides", { n: deck.slides.length })}{deck.rev > 1 ? ` · r${deck.rev}` : ""}</span>
        </button>
        <ThemeButton dark={theme.dark} onToggle={theme.toggle} />
        <ExportButtons assetId={assetId} deck={deck} compact />
        <button type="button" className={cn(smallButton, "px-1.5")} onClick={() => setOpen(true)} title={t("chatTools.deck.open")}><Maximize2 className="size-3.5" /></button>
      </span>
      <span className="relative block border-t border-hairline" data-deck-preview style={{ aspectRatio: "16 / 9" }}>
        {fontCss === null ? (
          <span className="flex h-full w-full items-center justify-center"><IconSpinner className="size-4 text-muted-foreground" /></span>
        ) : (
          <span className="pointer-events-none block size-full"><DeckFrame deck={deck} mode="thumb" fontCss={fontCss} preset={theme.preset} title={deck.title} /></span>
        )}
        <button type="button" aria-label={t("chatTools.deck.open")} className="absolute inset-0 cursor-zoom-in" onClick={() => setOpen(true)} />
      </span>
      {open && fontCss !== null && <DeckViewer assetId={assetId} deck={deck} fontCss={fontCss} initialPreset={theme.preset} onClose={() => setOpen(false)} />}
    </span>
  )
}

/** The card of `[title](gora-asset://id)` when the asset is a deck snapshot; the plain file row while loading fails or it is not one. */
export const DeckCard = memo(function DeckCard({ assetId, label, fallback }: { assetId: string; label?: ReactNode; fallback?: ReactNode }) {
  const { deck, error } = useDeck(assetId)
  if (error) return <>{fallback ?? null}</>
  if (!deck) return <span className="my-1 flex h-24 w-[min(100%,36rem)] items-center justify-center rounded-lg border border-hairline"><IconSpinner className="size-4 text-muted-foreground" /></span>
  return <DeckCardView assetId={assetId} deck={deck} label={label} />
})
