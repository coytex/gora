"use client"

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { Button } from "../../../components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu"
import { DeviceLaptop, DevicePhone, DeviceTablet, Monitor } from "../../../icons/gora"
import { AlertTriangle, ArrowLeft, ArrowRight, Camera, Check, ChevronDown, Console, DevTools, ExternalLink, RotateCcw, RotateCw, Trash2 } from "../../../icons/gora"
import { useT } from "../../../lib/i18n"
import { cn } from "../../../lib/utils"
import { isWebBuild } from "../../../lib/utils/platform"
import { usePhoneShell } from "../../mobile-shell/viewport"
import { rotated, viewportSize, withPreset, type ViewportPresetId, type ViewportState } from "../../../../shared/preview-viewport"
import { fitMiddle, prettyAddress } from "./preview-address"
import { useRegisterDockTabMenu, type DockMenuItem } from "../../dock/dock-tab-menu"

/** Below this width back and forward move into «Ещё»; the rest of the toolbar stays on its one row. */
export const TOOLBAR_NARROW = 368

export interface AddressSuggestion {
  url: string
  hint?: string
}

interface AddressBarProps {
  /** The page the webview is on, as the logical address. */
  url: string
  onSubmit: (raw: string) => void
  suggestions: AddressSuggestion[]
  proxyTitle?: string
  /** The runner's status dot, at the left inside the field */
  leading?: ReactNode
  loading: boolean
  shortPlaceholder?: boolean
}

function AddressBar({ url, onSubmit, suggestions, proxyTitle, leading, loading, shortPlaceholder }: AddressBarProps) {
  const t = useT()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(url)
  const [open, setOpen] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const [fieldWidth, setFieldWidth] = useState(0)
  const editingRef = useRef(editing)
  const draftRef = useRef(draft)
  editingRef.current = editing
  draftRef.current = draft
  useEffect(() => {
    if (!editing) setDraft(url)
  }, [url, editing])

  // Not editing, an address that does not fit is shortened from the middle (the port and the page stay readable)
  useEffect(() => {
    const input = inputRef.current
    if (!input || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(() => setFieldWidth(input.clientWidth))
    observer.observe(input)
    setFieldWidth(input.clientWidth)
    return () => observer.disconnect()
  }, [])
  const shown = useMemo(() => {
    const full = prettyAddress(url)
    const input = inputRef.current
    const context = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d")
    if (!input || !context || fieldWidth <= 0) return full
    const style = getComputedStyle(input)
    context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
    const room = fieldWidth - parseFloat(style.paddingLeft || "0") - parseFloat(style.paddingRight || "0") - 2
    return fitMiddle(full, room, (text) => context.measureText(text).width)
  }, [url, fieldWidth])

  const commit = (raw: string) => {
    setEditing(false)
    setOpen(false)
    if (raw.trim() && raw.trim() !== url) onSubmit(raw)
  }
  const listed = useMemo(() => suggestions.filter((entry) => entry.url !== url).slice(0, 12), [suggestions, url])

  return (
    <div className="relative min-w-0 flex-1">
      <div className="flex h-7 items-center rounded-sm bg-muted/60 transition-colors focus-within:bg-background focus-within:shadow-[inset_0_0_0_1px_hsl(var(--border))]">
        {leading}
        <input
          ref={inputRef}
          value={editing ? draft : shown}
          onChange={(event) => setDraft(event.target.value)}
          onFocus={(event) => {
            setEditing(true)
            setDraft(url)
            setOpen(true)
            requestAnimationFrame(() => event.target.select())
          }}
          onBlur={() => {
            // A suggestion click lands after blur: give it a tick. Enter and Esc have already ended the edit.
            setTimeout(() => {
              if (editingRef.current) commit(draftRef.current)
            }, 120)
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault()
              commit(draft)
              inputRef.current?.blur()
            } else if (event.key === "Escape") {
              event.preventDefault()
              setEditing(false)
              setOpen(false)
              setDraft(url)
              inputRef.current?.blur()
            }
          }}
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          placeholder={t(shortPlaceholder ? "chat.preview.addressPlaceholderShort" : "chat.preview.addressPlaceholder")}
          title={[url ? prettyAddress(url) : "", proxyTitle].filter(Boolean).join("\n") || undefined}
          aria-label={t("chat.preview.address")}
          className={cn("h-7 min-w-0 flex-1 bg-transparent pr-2 text-meta text-foreground outline-none placeholder:text-muted-foreground", (editing ? draft : shown) && "font-mono", leading ? "pl-0.5" : "pl-2")}
        />
      </div>
      {loading ? (
        <div className="absolute -bottom-0.5 left-0 right-0 h-[2px] overflow-hidden rounded-full">
          <div className="h-full w-1/3 bg-primary/70 animate-[preview-progress_1.1s_ease-in-out_infinite]" />
        </div>
      ) : null}
      {editing && open && listed.length > 0 ? (
        <ul className="absolute left-0 right-0 top-8 z-30 max-h-60 overflow-auto rounded-md border border-[hsl(var(--popover-border))] bg-popover py-1" role="listbox">
          {listed.map((entry) => (
            <li key={entry.url}>
              <button
                type="button"
                role="option"
                aria-selected={false}
                onMouseDown={(event) => {
                  event.preventDefault()
                  setDraft(entry.url)
                  commit(entry.url)
                }}
                className="flex w-full items-baseline justify-between gap-3 px-2 py-1 text-left text-meta hover:bg-muted"
              >
                <span className="truncate font-mono text-foreground">{prettyAddress(entry.url)}</span>
                {entry.hint ? <span className="flex-shrink-0 text-muted-foreground">{entry.hint}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

const iconButton = "h-7 w-7 p-0 rounded-md hover:bg-muted transition-colors duration-150"

interface ToolbarProps {
  width: number
  canGoBack: boolean
  canGoForward: boolean
  loading: boolean
  onBack: () => void
  onForward: () => void
  /** `hard`: a click with Shift (or the menu item) reloads without the cache. */
  onReload: (hard: boolean) => void
  address: Omit<AddressBarProps, "loading" | "leading" | "shortPlaceholder">
  /** The runner's status-dot button, drawn inside the address field */
  servers: ReactNode
  errorCount: number
  consoleOpen: boolean
  onToggleConsole: () => void
  onShowErrors: () => void
  viewport: ViewportState
  onViewport: (next: ViewportState) => void
  hostReady: boolean
  onScreenshot: (full: boolean) => void
  onDevTools: () => void
  onOpenExternal: () => void
  onClearData: () => void
  /** «Открыть другой порт»: only while the empty state of the runner is shown */
  onOtherPort?: () => void
}

/** One row of 36 px at every width: back, forward, reload, address (with the server dot), device, errors; the «Ещё» menu is the dock's «⋯». */
export function PreviewToolbar(props: ToolbarProps) {
  const t = useT()
  const phone = usePhoneShell()
  // On a phone back and forward live in the menu too: the row is reload, one address pill and the device button
  const narrow = phone || (props.width > 0 && props.width < TOOLBAR_NARROW)
  usePreviewMenu(props, narrow)
  return (
    <div data-preview-toolbar="" data-phone-toolbar={phone || undefined} className="flex h-9 flex-shrink-0 items-center gap-1 border-b border-hairline px-2">
      {!narrow ? (
        <>
          <Button variant="ghost" size="icon" onClick={props.onBack} disabled={!props.canGoBack} className={cn(iconButton, "disabled:opacity-30")} aria-label={t("common.back")}>
            <ArrowLeft className="h-4 w-4 text-muted-foreground" />
          </Button>
          <Button variant="ghost" size="icon" onClick={props.onForward} disabled={!props.canGoForward} className={cn(iconButton, "disabled:opacity-30")} aria-label={t("chat.preview.forward")}>
            <ArrowRight className="h-4 w-4 text-muted-foreground" />
          </Button>
        </>
      ) : null}
      <Button
        variant="ghost"
        size="icon"
        onClick={(event) => props.onReload(event.shiftKey)}
        className={iconButton}
        aria-label={t("chat.preview.reload")}
        title={t("chat.preview.reloadHint")}
      >
        <RotateCw className={cn("h-4 w-4 text-muted-foreground", props.loading && "animate-spin")} />
      </Button>
      <div className="flex min-w-0 flex-1">
        <AddressBar {...props.address} leading={props.servers} loading={props.loading} shortPlaceholder={phone} />
      </div>
      <DeviceMenu viewport={props.viewport} onViewport={props.onViewport} />
      {props.errorCount > 0 ? (
        <button
          type="button"
          onClick={props.onShowErrors}
          title={t("chat.preview.errorsBadge", { count: props.errorCount })}
          aria-label={t("chat.preview.errorsBadge", { count: props.errorCount })}
          data-testid="preview-error-badge"
          className="flex h-7 flex-shrink-0 items-center gap-1 rounded-sm px-1.5 text-meta text-negative transition-colors hover:bg-muted"
        >
          <AlertTriangle className="h-3.5 w-3.5" />
          {props.errorCount > 99 ? "99+" : props.errorCount}
        </button>
      ) : null}
    </div>
  )
}

const MENU_PRESETS: ViewportPresetId[] = ["auto", "phone", "phone-small", "tablet", "laptop"]

function usePresetName() {
  const t = useT()
  return (preset: ViewportPresetId) =>
    ({
      auto: t("chat.preview.viewportAuto"),
      phone: t("chat.preview.viewportPhone"),
      "phone-small": t("chat.preview.viewportPhoneSmall"),
      tablet: t("chat.preview.viewportTablet"),
      laptop: t("chat.preview.viewportLaptop"),
      custom: t("chat.preview.viewportCustom"),
    })[preset]
}

/** Monitor for Авто and a laptop, a phone, a tablet; a custom size reads as a monitor. */
export function PresetIcon({ preset, className }: { preset: ViewportPresetId; className?: string }) {
  const Icon = preset === "phone" || preset === "phone-small" ? DevicePhone : preset === "tablet" ? DeviceTablet : preset === "laptop" ? DeviceLaptop : Monitor
  return <Icon className={className} />
}

/** The device button: always in the toolbar, shows the current preset, opens the presets and «Повернуть». */
function DeviceMenu({ viewport, onViewport }: { viewport: ViewportState; onViewport: (next: ViewportState) => void }) {
  const t = useT()
  const label = usePresetName()
  const presets = viewport.preset === "custom" ? [...MENU_PRESETS, "custom" as const] : MENU_PRESETS
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-testid="preview-device"
          aria-label={t("chat.preview.viewportLabel")}
          title={label(viewport.preset)}
          className="flex h-7 flex-shrink-0 items-center gap-0.5 rounded-sm px-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <PresetIcon preset={viewport.preset} className="h-4 w-4" />
          <ChevronDown className="h-3 w-3 flex-shrink-0" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[180px]">
        {presets.map((preset) => (
          <DropdownMenuItem key={preset} onSelect={() => onViewport(withPreset(viewport, preset))}>
            <span className="mr-2 flex h-4 w-4 items-center justify-center">{viewport.preset === preset ? <Check className="h-3.5 w-3.5" /> : null}</span>
            {label(preset)}
          </DropdownMenuItem>
        ))}
        {viewportSize(viewport) ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onViewport(rotated(viewport))}>
              <RotateCcw className="mr-2 h-4 w-4" />
              {t("chat.preview.rotate")}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * The preview's own actions live in the dock's one «⋯» (next to the tab strip): there is no second «⋯» here.
 * The items are handed to the dock while the toolbar is mounted.
 */
/** Menu items that need Electron's preview host (the web build's preview is a sandboxed iframe). */
const WEB_HIDDEN_ITEMS: ReadonlySet<string> = new Set(["console", "screenshot", "screenshot-full", "devtools", "clear-data"])

function usePreviewMenu(props: ToolbarProps, narrow: boolean) {
  const t = useT()
  useRegisterDockTabMenu("preview", () => {
    const items: DockMenuItem[] = []
    if (narrow) {
      items.push(
        { id: "back", label: t("common.back"), icon: ArrowLeft, disabled: !props.canGoBack, onSelect: props.onBack },
        { id: "forward", label: t("chat.preview.forward"), icon: ArrowRight, disabled: !props.canGoForward, onSelect: props.onForward },
      )
    }
    if (props.onOtherPort) {
      items.push({ id: "other-port", label: t("chat.preview.runner.otherPort"), icon: ExternalLink, separatorBefore: narrow, onSelect: props.onOtherPort })
    }
    items.push(
      { id: "console", label: t("chat.preview.console"), icon: Console, disabled: !props.hostReady, checked: props.consoleOpen, separatorBefore: narrow || !!props.onOtherPort, onSelect: props.onToggleConsole },
      { id: "hard-reload", label: t("chat.preview.hardReload"), icon: RotateCw, onSelect: () => props.onReload(true) },
      { id: "screenshot", label: t("chat.preview.screenshot"), icon: Camera, disabled: !props.hostReady, onSelect: () => props.onScreenshot(false) },
      { id: "screenshot-full", label: t("chat.preview.screenshotFull"), icon: Camera, disabled: !props.hostReady, onSelect: () => props.onScreenshot(true) },
      { id: "devtools", label: t("chat.preview.devtools"), icon: DevTools, disabled: !props.hostReady, onSelect: props.onDevTools },
      { id: "open-external", label: t("chat.preview.openInBrowser"), icon: ExternalLink, onSelect: props.onOpenExternal },
      { id: "clear-data", label: t("chat.preview.clearData"), icon: Trash2, disabled: !props.hostReady, separatorBefore: true, onSelect: props.onClearData },
    )
    // The console, screenshots, DevTools and site data belong to Electron's preview host; a browser's iframe has none of it.
    return isWebBuild() ? items.filter((item) => !WEB_HIDDEN_ITEMS.has(item.id)) : items
  })
}
