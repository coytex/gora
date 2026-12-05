"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu"
import { ChevronDown, Monitor, Moon, Sun } from "../../../icons/gora"
import { useT } from "../../../lib/i18n"
import { cn } from "../../../lib/utils"
import {
  effectiveScale,
  viewportSize,
  withCustomSize,
  ZOOM_STEPS,
  type PreviewColorScheme,
  type PreviewDpr,
  type PreviewZoom,
  type ViewportState,
} from "../../../../shared/preview-viewport"

/** The width of an element, kept up to date (container queries by hand: the dropdown content is portalled out of any CSS container). */
export function useElementSize<T extends HTMLElement>(): [React.RefObject<T | null>, { width: number; height: number }] {
  const ref = useRef<T | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const element = ref.current
    if (!element || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(([entry]) => {
      const box = entry?.contentRect
      if (box) setSize((previous) => (Math.round(previous.width) === Math.round(box.width) && Math.round(previous.height) === Math.round(box.height) ? previous : { width: box.width, height: box.height }))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return [ref, size]
}

interface ViewportBarProps {
  viewport: ViewportState
  onChange: (next: ViewportState) => void
  /** The scale the frame is drawn at now (for the zoom label when it is "fit"). */
  scale: number
  className?: string
}

/**
 * The row under the toolbar, only while a device is chosen (not «Авто»): the size, the zoom, the pixel density of a custom
 * size and the page's colour scheme. The preset and «Повернуть» are in the toolbar's device button. 32 px, one line.
 */
export function ViewportBar({ viewport, onChange, scale, className }: ViewportBarProps) {
  const t = useT()
  const size = viewportSize(viewport)
  if (!size) return null
  const zoomLabel = viewport.zoom === "fit" ? `${Math.round(scale * 100)}%` : `${Math.round(viewport.zoom * 100)}%`
  return (
    <div data-viewport-bar="" className={cn("flex h-8 min-w-0 flex-shrink-0 items-center gap-x-2 overflow-hidden", className)}>
      <span className="flex items-center gap-1 text-meta font-mono text-muted-foreground">
        <SizeInput value={size.width} aria-label={t("chat.preview.width")} onCommit={(width) => onChange(withCustomSize(viewport, width, size.height))} />
        ×
        <SizeInput value={size.height} aria-label={t("chat.preview.height")} onCommit={(height) => onChange(withCustomSize(viewport, size.width, height))} />
      </span>
      <ZoomMenu zoom={viewport.zoom} label={zoomLabel} onChange={(zoom) => onChange({ ...viewport, zoom })} />
      {viewport.preset === "custom" && <DprMenu dpr={viewport.dpr} onChange={(dpr) => onChange({ ...viewport, dpr })} />}
      <span className="ml-auto" />
      <SchemeToggle scheme={viewport.scheme} onChange={(scheme) => onChange({ ...viewport, scheme })} />
    </div>
  )
}

function SizeInput({ value, onCommit, ...rest }: { value: number; onCommit: (value: number) => void; "aria-label": string }) {
  const [draft, setDraft] = useState(String(value))
  useEffect(() => setDraft(String(value)), [value])
  const commit = () => {
    const parsed = Number(draft)
    if (Number.isFinite(parsed) && parsed > 0 && parsed !== value) onCommit(parsed)
    else setDraft(String(value))
  }
  return (
    <input
      {...rest}
      value={draft}
      inputMode="numeric"
      onChange={(event) => setDraft(event.target.value.replace(/\D/g, "").slice(0, 4))}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur()
        if (event.key === "Escape") setDraft(String(value))
      }}
      className="h-6 w-11 rounded-sm bg-muted/60 px-1 text-center text-meta font-mono text-foreground outline-none focus:bg-background focus:shadow-[inset_0_0_0_1px_hsl(var(--border))]"
    />
  )
}

function ZoomMenu({ zoom, label, onChange }: { zoom: PreviewZoom; label: string; onChange: (zoom: PreviewZoom) => void }) {
  const t = useT()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" title={t("chat.preview.zoom")} className="flex h-6 items-center gap-0.5 rounded-sm px-1 text-meta text-muted-foreground transition-colors hover:text-foreground">
          {label}
          <ChevronDown className="h-3 w-3" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem onSelect={() => onChange("fit")} className={cn(zoom === "fit" && "text-foreground")}>
          {t("chat.preview.zoomFit")}
        </DropdownMenuItem>
        {ZOOM_STEPS.map((step) => (
          <DropdownMenuItem key={step} onSelect={() => onChange(step)}>
            {Math.round(step * 100)}%
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function DprMenu({ dpr, onChange }: { dpr: PreviewDpr; onChange: (dpr: PreviewDpr) => void }) {
  const t = useT()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" title={t("chat.preview.density")} className="flex h-6 items-center gap-0.5 rounded-sm px-1 text-meta text-muted-foreground transition-colors hover:text-foreground">
          {dpr}×<ChevronDown className="h-3 w-3" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {([1, 2, 3] as const).map((value) => (
          <DropdownMenuItem key={value} onSelect={() => onChange(value)}>
            {value}×
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function SchemeToggle({ scheme, onChange }: { scheme: PreviewColorScheme; onChange: (scheme: PreviewColorScheme) => void }) {
  const t = useT()
  const next: PreviewColorScheme = scheme === "system" ? "dark" : scheme === "dark" ? "light" : "system"
  const title = `${t("chat.preview.scheme")}: ${scheme === "system" ? t("chat.preview.schemeSystem") : scheme === "dark" ? t("chat.preview.schemeDark") : t("chat.preview.schemeLight")}`
  return (
    <button
      type="button"
      onClick={() => onChange(next)}
      title={title}
      aria-label={title}
      className={cn("flex h-6 w-6 items-center justify-center rounded-sm transition-colors hover:text-foreground", scheme === "system" ? "text-muted-foreground" : "text-foreground")}
    >
      {scheme === "dark" ? <Moon className="h-4 w-4" /> : scheme === "light" ? <Sun className="h-4 w-4" /> : <Monitor className="h-4 w-4" />}
    </button>
  )
}

interface ViewportFrameProps {
  viewport: ViewportState
  children: ReactNode
  /** Reports the drawn scale so the bar can label "fit". */
  onScale?: (scale: number) => void
}

/**
 * The page in its device frame. One element tree for every mode, so switching the viewport never remounts the
 * <webview> (a remount reloads the page): "Авто" fills the panel; a device is a w×h box scaled with a CSS
 * transform (the D0 measurement: hit-testing stays exact, `setZoomFactor` does nothing under emulation).
 */
export function ViewportFrame({ viewport, children, onScale }: ViewportFrameProps) {
  const [ref, avail] = useElementSize<HTMLDivElement>()
  const size = viewportSize(viewport)
  const padding = size ? 16 : 0
  const scale = effectiveScale(viewport, { width: avail.width - padding * 2, height: avail.height - padding * 2 })
  useEffect(() => onScale?.(scale), [scale, onScale])
  return (
    <div ref={ref} className={cn("absolute inset-0", size ? "overflow-auto bg-muted/40" : "overflow-hidden")}>
      <div
        className={size ? undefined : "h-full w-full"}
        style={size ? { width: size.width * scale, height: size.height * scale, margin: `${padding}px auto` } : undefined}
        data-testid="preview-frame"
      >
        <div
          className={cn("relative origin-top-left", size ? "overflow-hidden rounded-md bg-white ring-1 ring-hairline-strong" : "h-full w-full")}
          style={size ? { width: size.width, height: size.height, transform: scale === 1 ? undefined : `scale(${scale})` } : undefined}
        >
          {children}
        </div>
      </div>
    </div>
  )
}
