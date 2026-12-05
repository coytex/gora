"use client"

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { Button } from "../../../components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu"
import { AlertCircle, AlertTriangle, ArrowLeft, Camera, Check, ChevronDown, CircleStop, Console, Copy, CornerDownLeft, DevicePhone, DeviceTablet, Download, Home, Keyboard, Link, Loader2, Monitor, MoreHorizontal, Overview, Play, RotateDevice, Settings2, Trash2, X } from "../../../icons/gora"
import { openPhoneEmulatorSettings } from "../../status-bar/status-bar-actions"
import { useLocale, useT } from "../../../lib/i18n"
import { cn } from "../../../lib/utils"
import { trpc, trpcClient } from "../../../lib/trpc"
import { previewPartition } from "../../../../shared/preview-host"
import { MOBILE_PROFILES, MOBILE_PROFILE_IDS, MOBILE_SETUP_CODES, type MobileDeviceStatus, type MobileErrorCode, type MobileKey, type MobileProfileId } from "../../../../shared/mobile-preview"
import { useServerPreviewProxy } from "../../agents/ui/server-preview"

export type PreviewMode = "web" | "phone"
export type PhonePanel = "none" | "link" | "text" | "logcat"

// Electron's <webview> tag, typed loosely like the web preview does (the main process guards what it may load).
const Webview = "webview" as unknown as React.FC<React.HTMLAttributes<HTMLElement> & { src?: string; partition?: string }>

interface Failure {
  code: MobileErrorCode
  message: string
}

export interface MobileController {
  chatId: string
  available: boolean
  /** false: the emulator is not installed on the server (Settings installs it); null: not known yet. */
  installed: boolean | null
  status: MobileDeviceStatus | null
  profile: MobileProfileId
  setProfile: (profile: MobileProfileId) => void
  failure: Failure | null
  busy: boolean
  /** The installed app wrote a fatal exception the owner has not looked at yet. */
  crashed: boolean
  markLogsSeen: () => void
  start: () => void
  stop: () => void
  key: (key: MobileKey) => void
  rotate: () => void
  openUrl: (url: string) => void
  typeText: (text: string) => void
  install: (path?: string) => void
  screenshot: () => void
}

type Result = { ok: true } | { ok: false; code: MobileErrorCode; message: string }

/**
 * The chat project's phone emulator: status polling (fast while it boots) and the actions. `viewing` is true while the
 * «Телефон» mode is on screen, which keeps the server's idle timer from stopping a device somebody watches.
 */
export function useMobileController(chatId: string, options: { enabled: boolean; viewing: boolean }): MobileController {
  const t = useT()
  const utils = trpc.useUtils()
  const [profile, setProfile] = useState<MobileProfileId>("phone")
  const [failure, setFailure] = useState<Failure | null>(null)
  const [pending, setPending] = useState(0)
  const [seenCrash, setSeenCrash] = useState<string | null>(null)
  const query = trpc.mobilePreview.status.useQuery(
    { chatId, viewing: options.viewing },
    {
      enabled: options.enabled,
      retry: false,
      refetchInterval: (q) => {
        const phase = q.state.data?.status.phase
        return phase === "starting" || phase === "booting" || phase === "queued" ? 2_000 : options.viewing && phase === "ready" ? 8_000 : 20_000
      },
    },
  )
  const status = query.data?.status ?? null
  useEffect(() => {
    // Follow the device's own profile when one is running.
    if (status && status.phase !== "off" && status.profile !== profile) setProfile(status.profile)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the server's profile changes
  }, [status?.profile, status?.phase])

  // A crash of the installed app is shown as a dot on «Логи» even while the log pane is closed.
  const watchCrash = options.enabled && options.viewing && status?.phase === "ready" && Boolean(status.packageId)
  const crashQuery = trpc.mobilePreview.logcat.useQuery({ chatId, lines: 40, filter: "FATAL EXCEPTION" }, { enabled: watchCrash, retry: false, refetchInterval: 20_000 })
  const crashLines = crashQuery.data && crashQuery.data.ok ? crashQuery.data.lines : []
  const lastCrash = watchCrash ? (crashLines.at(-1) ?? null) : null

  const refresh = useCallback(() => void utils.mobilePreview.status.invalidate(), [utils])
  const run = useCallback(
    async (action: () => Promise<Result & Record<string, unknown>>, done?: (result: Record<string, unknown>) => void) => {
      setPending((n) => n + 1)
      try {
        const result = await action()
        if (result.ok) {
          setFailure(null)
          done?.(result)
        } else {
          setFailure({ code: result.code, message: result.message })
        }
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error))
      } finally {
        setPending((n) => n - 1)
        refresh()
      }
    },
    [refresh],
  )
  const api = trpcClient.mobilePreview

  return {
    chatId,
    available: query.data?.available ?? false,
    installed: query.data?.installed ?? null,
    status,
    profile,
    setProfile,
    failure,
    busy: pending > 0,
    crashed: lastCrash !== null && lastCrash !== seenCrash,
    markLogsSeen: () => setSeenCrash(lastCrash),
    start: () => void run(() => api.start.mutate({ chatId, profile }) as never),
    stop: () => void run(() => api.stop.mutate({ chatId }) as never),
    key: (key) => void run(() => api.key.mutate({ chatId, key }) as never),
    rotate: () => void run(() => api.rotate.mutate({ chatId }) as never),
    openUrl: (url) => void run(() => api.openUrl.mutate({ chatId, url }) as never),
    typeText: (text) => void run(() => api.text.mutate({ chatId, text }) as never),
    install: (path) =>
      void run(
        () => api.install.mutate({ chatId, ...(path ? { path } : {}) }) as never,
        (result) => {
          const info = result.result as { apk: string; packageId: string | null } | undefined
          toast.success(t("chat.mobile.installed", { app: info?.packageId ?? info?.apk ?? "APK" }))
        },
      ),
    screenshot: () =>
      void run(
        () => api.screenshot.mutate({ chatId }) as never,
        (result) => {
          const bytes = Uint8Array.from(atob(String(result.base64)), (char) => char.charCodeAt(0))
          const url = URL.createObjectURL(new Blob([bytes], { type: "image/png" }))
          const link = document.createElement("a")
          link.href = url
          link.download = `phone-${Date.now()}.png`
          link.click()
          URL.revokeObjectURL(url)
        },
      ),
  }
}

const toolButton = "h-7 w-7 flex-shrink-0"

/** Web | Phone: the two ways to look at the project's preview. */
export function PreviewModeSwitch({ mode, onMode }: { mode: PreviewMode; onMode: (mode: PreviewMode) => void }) {
  const t = useT()
  const item = (value: PreviewMode, label: string, Icon: typeof Monitor) => (
    <button
      type="button"
      key={value}
      onClick={() => onMode(value)}
      aria-pressed={mode === value}
      aria-label={label}
      title={label}
      data-testid={`preview-mode-${value}`}
      className={cn("flex h-6 items-center gap-1 rounded-sm px-1.5 text-meta transition-colors", mode === value ? "bg-background text-foreground shadow-soft" : "text-muted-foreground hover:text-foreground")}
    >
      <Icon className="h-3.5 w-3.5" />
      {mode === value ? <span>{label}</span> : null}
    </button>
  )
  return <div className="flex flex-shrink-0 items-center gap-0.5 rounded-md bg-muted/60 p-0.5">{[item("web", t("chat.mobile.modeWeb"), Monitor), item("phone", t("chat.mobile.modePhone"), DevicePhone)]}</div>
}

function profileLabel(t: ReturnType<typeof useT>, id: MobileProfileId): string {
  return t(`chat.mobile.profile.${id}` as never)
}

/** The size of an element (a callback ref: the observer starts when the element exists). 0×0 until measured (and where there is no ResizeObserver). */
function useElementSize(): [(element: HTMLDivElement | null) => void, { width: number; height: number }] {
  const [element, setElement] = useState<HTMLDivElement | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    if (!element || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(([entry]) => {
      const rect = entry?.contentRect
      if (rect) setSize((previous) => (Math.round(previous.width) === Math.round(rect.width) && Math.round(previous.height) === Math.round(rect.height) ? previous : { width: rect.width, height: rect.height }))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])
  return [setElement, size]
}

/** Width the always-visible controls take (Back, Home, More, Size, Stop and the gaps); every extra control adds EXTRA_STEP. */
const TOOLBAR_BASE = 172
const EXTRA_STEP = 30
/** The order the optional controls leave the row in when the dock is narrow (the last ones go first into «…»). */
const INLINE_ORDER = ["rotate", "install", "logcat", "recents"] as const
type InlineItem = (typeof INLINE_ORDER)[number]

/** How many optional controls fit in `width` px (an unmeasured toolbar shows all). */
export function inlineItems(width: number): Set<InlineItem> {
  const count = width <= 0 ? INLINE_ORDER.length : Math.max(0, Math.min(INLINE_ORDER.length, Math.floor((width - TOOLBAR_BASE) / EXTRA_STEP)))
  return new Set(INLINE_ORDER.slice(0, count))
}

/**
 * The phone's own row. Always on the row: Back, Home, «…», Size, Stop (Size and Stop pinned right, never clipped). Rotate,
 * Install, Logs and Recents join them while the dock is wide enough and move into «…» when it is not; Open link, Type text and
 * Screenshot live in «…». Before the device is up the row holds only what applies (Size and Stop while it boots).
 */
export function MobileToolbar({ c, panel, onPanel }: { c: MobileController; panel: PhonePanel; onPanel: (panel: PhonePanel) => void }) {
  const t = useT()
  const [ref, size] = useElementSize()
  const phase = c.status?.phase ?? "off"
  const ready = phase === "ready"
  const on = c.status !== null && phase !== "off" && phase !== "failed"
  const inline = useMemo(() => inlineItems(size.width), [size.width])
  const toggle = (name: "link" | "text" | "logcat") => {
    if (name === "logcat" && panel !== "logcat") c.markLogsSeen()
    onPanel(panel === name ? "none" : name)
  }
  const icon = (label: string, Icon: typeof Home, onClick: () => void, extra?: { active?: boolean; testId?: string; dot?: boolean }) => (
    <Button variant="ghost" size="icon" className={cn(toolButton, "relative", extra?.active && "bg-muted")} onClick={onClick} aria-label={label} title={label} data-testid={extra?.testId}>
      <Icon className="h-4 w-4 text-muted-foreground" />
      {extra?.dot ? <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-negative" data-testid="mobile-crash-dot" /> : null}
    </Button>
  )
  return (
    <div ref={ref} className="flex min-w-0 flex-1 items-center gap-0.5" data-testid="mobile-toolbar">
      {ready ? (
        <>
          {icon(t("chat.mobile.back"), ArrowLeft, () => c.key("back"), { testId: "mobile-back" })}
          {icon(t("chat.mobile.home"), Home, () => c.key("home"), { testId: "mobile-home" })}
          {inline.has("recents") ? icon(t("chat.mobile.recents"), Overview, () => c.key("recents"), { testId: "mobile-recents" }) : null}
          {inline.has("rotate") ? icon(t("chat.mobile.rotate"), RotateDevice, c.rotate, { testId: "mobile-rotate" }) : null}
          {inline.has("install") || inline.has("logcat") ? <span className="mx-0.5 h-4 w-px flex-shrink-0 bg-hairline" /> : null}
          {inline.has("install") ? <InstallMenu c={c} /> : null}
          {inline.has("logcat") ? icon(t("chat.mobile.logcat"), Console, () => toggle("logcat"), { active: panel === "logcat", testId: "mobile-logcat", dot: c.crashed && panel !== "logcat" }) : null}
          <MoreMenu c={c} inline={inline} panel={panel} toggle={toggle} />
        </>
      ) : null}
      <span className="min-w-0 flex-1" />
      {on ? <ProfileMenu c={c} variant="icon" /> : null}
      {on ? icon(t("chat.mobile.stop"), CircleStop, c.stop, { testId: "mobile-stop" }) : null}
    </div>
  )
}

/** «…»: what does not fit on the row, plus Open link, Type text and Screenshot. */
function MoreMenu({ c, inline, panel, toggle }: { c: MobileController; inline: Set<InlineItem>; panel: PhonePanel; toggle: (name: "link" | "text" | "logcat") => void }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const installHere = !inline.has("install")
  const apks = useApks(c.chatId, open && installHere)
  const hiddenCrash = c.crashed && !inline.has("logcat") && panel !== "logcat"
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className={cn(toolButton, "relative", open && "bg-muted")} aria-label={t("chat.mobile.more")} title={t("chat.mobile.more")} data-testid="mobile-more">
          <MoreHorizontal className="h-4 w-4 text-muted-foreground" />
          {hiddenCrash ? <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-negative" /> : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-[200px] max-w-[360px]">
        {!inline.has("recents") ? (
          <DropdownMenuItem onSelect={() => c.key("recents")}><Overview className="mr-2 h-4 w-4 text-muted-foreground" />{t("chat.mobile.recents")}</DropdownMenuItem>
        ) : null}
        {!inline.has("rotate") ? (
          <DropdownMenuItem onSelect={c.rotate}><RotateDevice className="mr-2 h-4 w-4 text-muted-foreground" />{t("chat.mobile.rotate")}</DropdownMenuItem>
        ) : null}
        {!inline.has("logcat") ? (
          <DropdownMenuItem onSelect={() => toggle("logcat")}>
            <Console className="mr-2 h-4 w-4 text-muted-foreground" />
            <span className="flex-1">{t("chat.mobile.logcat")}</span>
            {c.crashed ? <span className="ml-2 h-1.5 w-1.5 rounded-full bg-negative" /> : null}
          </DropdownMenuItem>
        ) : null}
        {installHere ? (
          <>
            <DropdownMenuSeparator />
            <ApkItems c={c} apks={apks.apks} loading={apks.loading} />
            <DropdownMenuSeparator />
          </>
        ) : !inline.has("recents") || !inline.has("rotate") || !inline.has("logcat") ? (
          <DropdownMenuSeparator />
        ) : null}
        <DropdownMenuItem onSelect={() => toggle("link")}><Link className="mr-2 h-4 w-4 text-muted-foreground" />{t("chat.mobile.openLink")}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => toggle("text")}><Keyboard className="mr-2 h-4 w-4 text-muted-foreground" />{t("chat.mobile.typeText")}</DropdownMenuItem>
        <DropdownMenuItem onSelect={c.screenshot} data-testid="mobile-screenshot"><Camera className="mr-2 h-4 w-4 text-muted-foreground" />{t("chat.mobile.screenshot")}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Size: an icon trigger in the toolbar, or a chip with the pixels next to the start button. */
function ProfileMenu({ c, variant }: { c: MobileController; variant: "icon" | "chip" }) {
  const t = useT()
  const Icon = c.profile === "tablet" ? DeviceTablet : DevicePhone
  const running = c.status !== null && c.status.phase !== "off" && c.status.phase !== "failed"
  const dims = MOBILE_PROFILES[c.profile]
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-testid="mobile-profile"
          aria-label={t("chat.mobile.profileLabel")}
          title={profileLabel(t, c.profile)}
          className={cn("flex h-7 flex-shrink-0 items-center gap-1 rounded-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground", variant === "chip" ? "border border-hairline px-2 text-meta" : "px-1.5")}
        >
          <Icon className="h-4 w-4" />
          {variant === "chip" ? <span className="tabular-nums">{dims.width}×{dims.height}</span> : null}
          <ChevronDown className="h-3 w-3" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[200px]">
        {MOBILE_PROFILE_IDS.map((id) => (
          <DropdownMenuItem
            key={id}
            onSelect={() => {
              c.setProfile(id)
              // A running device is recreated at the new size.
              if (running && id !== c.status?.profile) c.start()
            }}
          >
            <span className="mr-2 flex h-4 w-4 items-center justify-center">{c.profile === id ? <Check className="h-3.5 w-3.5" /> : null}</span>
            <span className="flex-1">{profileLabel(t, id)}</span>
            <span className="ml-3 text-meta tabular-nums text-muted-foreground">{MOBILE_PROFILES[id].width}×{MOBILE_PROFILES[id].height}</span>
          </DropdownMenuItem>
        ))}
        {running ? (
          <>
            <DropdownMenuSeparator />
            <div className="px-2 py-1.5 text-meta text-muted-foreground">{t("chat.mobile.profileRestart")}</div>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function useApks(chatId: string, enabled: boolean) {
  const list = trpc.mobilePreview.apks.useQuery({ chatId }, { enabled, retry: false })
  return { apks: list.data?.apks ?? [], loading: list.isLoading }
}

/** «5 min ago» for a build time (Intl, in the app language). */
export function agoLabel(ms: number, now: number, locale: string, justNow: string): string {
  const seconds = Math.max(0, Math.round((now - ms) / 1000))
  if (seconds < 60) return justNow
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "always", style: "short" })
  if (seconds < 3600) return format.format(-Math.round(seconds / 60), "minute")
  if (seconds < 86_400) return format.format(-Math.round(seconds / 3600), "hour")
  return format.format(-Math.round(seconds / 86_400), "day")
}

/** The file name first, its folder muted after it (a long path loses the middle of the folder, never the name). */
function ApkItems({ c, apks, loading }: { c: MobileController; apks: Array<{ path: string; size: number; modifiedAt: number }>; loading: boolean }) {
  const t = useT()
  const locale = useLocale()
  const now = Date.now()
  return (
    <>
      <DropdownMenuItem disabled={apks.length === 0} onSelect={() => c.install()}>
        <Download className="mr-2 h-4 w-4 text-muted-foreground" />
        {t("chat.mobile.installLatest")}
      </DropdownMenuItem>
      {apks.length > 0 ? <DropdownMenuSeparator /> : null}
      {apks.slice(0, 8).map((apk) => {
        const cut = apk.path.lastIndexOf("/")
        const name = apk.path.slice(cut + 1)
        const folder = cut >= 0 ? apk.path.slice(0, cut) : ""
        return (
          <DropdownMenuItem key={apk.path} onSelect={() => c.install(apk.path)} title={apk.path} className="flex-col items-stretch gap-0">
            <span className="flex items-center">
              <span className="min-w-0 flex-1 truncate font-mono text-meta">{name}</span>
              <span className="ml-2 flex-shrink-0 text-meta tabular-nums text-muted-foreground">{(apk.size / 1048576).toFixed(1)} MB</span>
            </span>
            <span className="flex items-center text-[11px] text-muted-foreground">
              <span className="min-w-0 flex-1 truncate" style={{ direction: "rtl", textAlign: "left" }}>{folder ? `\u200e${folder}` : ""}</span>
              {apk.modifiedAt ? <span className="ml-2 flex-shrink-0">{agoLabel(apk.modifiedAt, now, locale, t("chat.mobile.ago.justNow"))}</span> : null}
            </span>
          </DropdownMenuItem>
        )
      })}
      {!loading && apks.length === 0 ? <div className="px-2 py-1.5 text-meta text-muted-foreground">{t("chat.mobile.installNone")}</div> : null}
    </>
  )
}

function InstallMenu({ c }: { c: MobileController }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const list = useApks(c.chatId, open)
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className={cn(toolButton, open && "bg-muted")} aria-label={t("chat.mobile.install")} title={t("chat.mobile.install")} data-testid="mobile-install">
          <Download className="h-4 w-4 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-[240px] max-w-[360px]">
        <ApkItems c={c} apks={list.apks} loading={list.loading} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Text fields under the toolbar: a link to open, or text to type. */
export function MobileInputRow({ kind, c, onClose }: { kind: "link" | "text"; c: Pick<MobileController, "openUrl" | "typeText">; onClose: () => void }) {
  const t = useT()
  const [value, setValue] = useState("")
  const submit = () => {
    const text = value.trim()
    if (!text) return
    if (kind === "link") c.openUrl(text)
    else c.typeText(text)
    setValue("")
  }
  return (
    <div className="flex h-8 flex-shrink-0 items-center gap-1 border-b border-hairline px-2">
      <input
        autoFocus
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") submit()
          else if (event.key === "Escape") onClose()
        }}
        spellCheck={false}
        autoComplete="off"
        placeholder={kind === "link" ? t("chat.mobile.linkPlaceholder") : t("chat.mobile.textPlaceholder")}
        aria-label={kind === "link" ? t("chat.mobile.openLink") : t("chat.mobile.typeText")}
        data-testid={`mobile-input-${kind}`}
        className="h-6 min-w-0 flex-1 rounded-sm bg-muted/60 px-2 font-mono text-meta text-foreground outline-none placeholder:font-sans placeholder:text-muted-foreground focus:bg-background"
      />
      <Button variant="ghost" size="icon" className="h-6 w-6" onClick={submit} disabled={!value.trim()} aria-label={t("chat.mobile.submit")} title={t("chat.mobile.submit")} data-testid="mobile-input-submit">
        <CornerDownLeft className="h-3.5 w-3.5 text-muted-foreground" />
      </Button>
      <Button variant="ghost" size="icon" className="h-6 w-6" onClick={onClose} aria-label={t("common.close")}>
        <X className="h-3.5 w-3.5 text-muted-foreground" />
      </Button>
    </div>
  )
}

export interface LogLine {
  time: string
  level: string
  tag: string
  message: string
}

const LOG_LINE = /^\d{2}-\d{2}\s+(\d{2}:\d{2}:\d{2})\.\d+\s+\d+\s+\d+\s+([VDIWEFA])\s+(.+?)\s*:\s?(.*)$/

/** `12-03 03:10:03.123  4821  4821 E Tag: text` (logcat threadtime) → its short parts; null for a line in another shape. */
export function parseLogLine(line: string): LogLine | null {
  const match = LOG_LINE.exec(line)
  return match ? { time: match[1]!, level: match[2]!, tag: match[3]!, message: match[4]! } : null
}

const isErrorLevel = (level: string | undefined) => level === "E" || level === "F" || level === "A"
const LOGCAT_HEIGHT_KEY = "gora.mobile.logcatHeight"
const LOGCAT_MIN = 96

function loadLogcatHeight(): number | null {
  try {
    const value = Number(window.localStorage.getItem(LOGCAT_HEIGHT_KEY))
    return Number.isFinite(value) && value >= LOGCAT_MIN ? value : null
  } catch {
    return null
  }
}

/** logcat of the installed app: short lines, levels in colour, errors-only, copy, clear, a draggable height. Refreshed while open. */
export function MobileLogcat({ chatId, landscape = false, onClose }: { chatId: string; landscape?: boolean; onClose: () => void }) {
  const t = useT()
  const [filter, setFilter] = useState("")
  const [errorsOnly, setErrorsOnly] = useState(false)
  const [clearedAfter, setClearedAfter] = useState<string | null>(null)
  const [height, setHeight] = useState<number | null>(loadLogcatHeight)
  const rootRef = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const query = trpc.mobilePreview.logcat.useQuery({ chatId, lines: 150, ...(filter.trim() ? { filter: filter.trim() } : {}) }, { retry: false, refetchInterval: 3_000 })
  const data = query.data
  const raw = data && data.ok ? data.lines : []
  const shown = useMemo(() => {
    const from = clearedAfter === null ? -1 : raw.lastIndexOf(clearedAfter)
    return raw.slice(from + 1).map((line) => ({ line, parsed: parseLogLine(line) })).filter((entry) => !errorsOnly || isErrorLevel(entry.parsed?.level) || (entry.parsed === null && / E[ /]/.test(entry.line)))
  }, [raw, clearedAfter, errorsOnly])
  const lastShown = shown.at(-1)?.line

  // Follow the tail only while the reader is at the bottom: a new poll never moves a line somebody is reading.
  useLayoutEffect(() => {
    const element = scroller.current
    if (element && stick.current) element.scrollTop = element.scrollHeight
  }, [shown.length, lastShown])

  const copy = () => {
    void navigator.clipboard?.writeText(shown.map((entry) => entry.line).join("\n")).then(() => toast.success(t("chat.mobile.copied")), () => undefined)
  }
  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    const root = rootRef.current
    if (!root) return
    event.preventDefault()
    const startY = event.clientY
    const startHeight = root.getBoundingClientRect().height
    const max = Math.max(LOGCAT_MIN, (root.parentElement?.clientHeight ?? 600) * 0.7)
    let latest = startHeight
    const move = (e: PointerEvent) => {
      latest = Math.min(max, Math.max(LOGCAT_MIN, startHeight + (startY - e.clientY)))
      setHeight(Math.round(latest))
    }
    const up = () => {
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", up)
      try { window.localStorage.setItem(LOGCAT_HEIGHT_KEY, String(Math.round(latest))) } catch { /* storage may be blocked */ }
    }
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", up)
  }
  const headerButton = (label: string, Icon: typeof Copy, onClick: () => void, extra?: { active?: boolean; testId?: string }) => (
    <Button variant="ghost" size="icon" className={cn("h-5 w-5", extra?.active && "bg-muted")} onClick={onClick} aria-label={label} aria-pressed={extra?.active} title={label} data-testid={extra?.testId}>
      <Icon className={cn("h-3 w-3", extra?.active ? "text-foreground" : "text-muted-foreground")} />
    </Button>
  )
  return (
    <div ref={rootRef} className="relative flex flex-shrink-0 flex-col border-t border-hairline bg-background" style={{ height: height ?? (landscape ? "40%" : 176) }} data-testid="mobile-logcat-panel">
      <div className="absolute inset-x-0 -top-1 z-10 h-2 cursor-row-resize" onPointerDown={startResize} title={t("chat.mobile.resizeLogs")} data-testid="mobile-logcat-resize" />
      <div className="flex h-7 flex-shrink-0 items-center gap-1 border-b border-hairline px-2">
        <span className="text-meta text-muted-foreground">{t("chat.mobile.logcat")}</span>
        <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder={t("chat.mobile.logcatFilter")} spellCheck={false} className="h-5 min-w-0 flex-1 rounded-sm bg-muted/60 px-1.5 text-meta outline-none placeholder:text-muted-foreground focus:bg-background" />
        {headerButton(t("chat.mobile.errorsOnly"), AlertCircle, () => setErrorsOnly((v) => !v), { active: errorsOnly, testId: "mobile-logcat-errors" })}
        {headerButton(t("chat.mobile.copy"), Copy, copy, { testId: "mobile-logcat-copy" })}
        {headerButton(t("chat.mobile.clearLogs"), Trash2, () => setClearedAfter(raw.at(-1) ?? null), { testId: "mobile-logcat-clear" })}
        {headerButton(t("common.close"), X, onClose)}
      </div>
      <div
        ref={scroller}
        onScroll={(event) => {
          const el = event.currentTarget
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
        }}
        className="min-h-0 flex-1 overflow-auto px-2 py-1 font-mono text-[11px] leading-4"
      >
        {data && !data.ok ? (
          <div className="text-muted-foreground">{data.message}</div>
        ) : shown.length === 0 ? (
          <div className="text-muted-foreground">{t("chat.mobile.logcatEmpty")}</div>
        ) : (
          shown.map((entry, index) => {
            const p = entry.parsed
            const tone = isErrorLevel(p?.level) ? "text-negative" : p?.level === "W" ? "text-warning" : "text-muted-foreground"
            return (
              <div key={index} className={cn("break-all", tone)} title={entry.line}>
                {p ? `${p.time} ${p.level} ${p.tag}: ${p.message}` : entry.line}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}

/** The frame's pixel size: as big as the pane allows (minus its padding) at the device's own proportions. Unmeasured: the CSS fallback. */
export function fitFrame(device: { width: number; height: number }, box: { width: number; height: number }): { width?: number; height: number | string } {
  const room = { width: box.width - 24, height: box.height - 24 }
  if (room.width <= 0 || room.height <= 0) return { height: "100%" }
  const scale = Math.min(room.width / device.width, room.height / device.height)
  return { width: Math.floor(device.width * scale), height: Math.floor(device.height * scale) }
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">{children}</div>
}

function CopyLine({ text, testId }: { text: string; testId?: string }) {
  const t = useT()
  const copy = () => {
    void navigator.clipboard?.writeText(text).then(() => toast.success(t("chat.mobile.copied")), () => undefined)
  }
  return (
    <div className="flex w-full max-w-[340px] items-start gap-1 rounded-md bg-muted/60 py-1.5 pl-2 pr-1 text-left" data-testid={testId}>
      <code className="line-clamp-4 min-w-0 flex-1 break-all font-mono text-[11px] leading-4 text-foreground">{text}</code>
      <Button variant="ghost" size="icon" className="h-5 w-5 flex-shrink-0" onClick={copy} aria-label={t("chat.mobile.copy")} title={t("chat.mobile.copy")}>
        <Copy className="h-3 w-3 text-muted-foreground" />
      </Button>
    </div>
  )
}

/** No emulator on this server: the one-click install lives in Settings, this is the way there. */
function NotInstalledCard() {
  const t = useT()
  return (
    <Centered>
      <DevicePhone className="h-7 w-7 text-muted-foreground" />
      <p className="max-w-[300px] text-body text-foreground" data-testid="mobile-not-installed">{t("chat.mobile.notInstalled.title")}</p>
      <p className="max-w-[300px] text-meta text-muted-foreground">{t("chat.mobile.notInstalled.hint")}</p>
      <Button size="sm" onClick={openPhoneEmulatorSettings} data-testid="mobile-open-settings" className="gap-1.5">
        <Settings2 className="h-3.5 w-3.5" />
        {t("chat.mobile.notInstalled.open")}
      </Button>
    </Centered>
  )
}

/** A failure: setup codes show the one-time owner step to copy; the others the raw emulator text and a retry. Nothing runs, so no Stop. */
function ErrorCard({ c, error }: { c: MobileController; error: Failure }) {
  const t = useT()
  const setup = (MOBILE_SETUP_CODES as readonly string[]).includes(error.code)
  const raw = error.code === "FAILED" || error.code === "BOOT_FAILED" || error.code === "ADB_FAILED"
  return (
    <Centered>
      <AlertTriangle className="h-5 w-5 text-negative" />
      <p className="max-w-[300px] text-body text-foreground" data-testid="mobile-error">{t(`chat.mobile.error.${error.code}` as never)}</p>
      {setup ? <CopyLine text={t(`chat.mobile.setup.${error.code}` as never)} testId="mobile-setup-step" /> : null}
      {raw ? <CopyLine text={error.message} testId="mobile-error-raw" /> : null}
      {setup ? (
        <Button size="sm" variant="ghost" onClick={c.start} disabled={c.busy} data-testid="mobile-check-again">{t("chat.mobile.checkAgain")}</Button>
      ) : (
        <Button size="sm" onClick={c.start} disabled={c.busy} data-testid="mobile-retry">{t("chat.mobile.retry")}</Button>
      )}
    </Centered>
  )
}

/** The device's address in the proxy's local page: the stream secret rides in the query (the page and its WebSocket check it). */
export function streamUrl(base: string, token: string): string {
  try {
    const url = new URL(base)
    url.searchParams.set("token", token)
    return url.toString()
  } catch {
    return `${base}${base.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}`
  }
}

/** The line under the device: app, size, and when it stops (warning-coloured in the last two minutes). */
function DeviceStatusLine({ status, size }: { status: MobileDeviceStatus; size: { width: number; height: number } }) {
  const t = useT()
  const soon = status.idleMinutes !== null && status.idleMinutes <= 2
  return (
    <div className="flex h-5 flex-shrink-0 items-center justify-center gap-1.5 px-3 text-[11px] text-muted-foreground" data-testid="mobile-status-line">
      <span className="min-w-0 max-w-[55%] truncate font-mono">{status.packageId ?? t("chat.mobile.noApp")}</span>
      <span aria-hidden>·</span>
      <span className="flex-shrink-0 tabular-nums">{size.width}×{size.height}</span>
      {status.idleMinutes !== null ? (
        <>
          <span aria-hidden>·</span>
          <span className={cn("flex-shrink-0", soon && "text-warning")} data-testid="mobile-stops-in">{t("chat.mobile.stopsIn", { minutes: status.idleMinutes })}</span>
        </>
      ) : null}
    </div>
  )
}

/** The screen: the idle card, the boot progress, an error, or the live device in its frame. */
export function MobileScreen({ c, chatId }: { c: MobileController; chatId: string }) {
  const t = useT()
  const status = c.status
  const phase = status?.phase ?? "off"
  const projectQuery = trpc.preview.project.useQuery({ chatId }, { retry: false, staleTime: Infinity })
  const partition = previewPartition(projectQuery.data?.projectId ?? `chat-${chatId}`)
  const port = phase === "ready" ? (status?.port ?? null) : null
  const { state: proxy, retry } = useServerPreviewProxy(port)
  const [boxRef, box] = useElementSize()
  const size = useMemo(() => {
    const p = MOBILE_PROFILES[status && phase !== "off" ? status.profile : c.profile]
    return status?.rotated ? { width: p.height, height: p.width } : { width: p.width, height: p.height }
  }, [status, phase, c.profile])

  if (!c.available) {
    return (
      <Centered>
        <DevicePhone className="h-6 w-6 text-muted-foreground" />
        <p className="max-w-[280px] text-meta text-muted-foreground">{t("chat.mobile.unavailable")}</p>
      </Centered>
    )
  }
  const error = c.failure ?? (phase === "failed" ? status?.error ?? null : null)
  if (error?.code === "NOT_INSTALLED" && phase !== "ready" && phase !== "starting" && phase !== "booting") return <NotInstalledCard />
  if (phase === "off" && c.installed === false) return <NotInstalledCard />
  if (error && phase !== "ready" && phase !== "starting" && phase !== "booting") return <ErrorCard c={c} error={error} />
  if (phase === "starting" || phase === "booting" || phase === "queued") {
    const seconds = status?.uptimeSeconds ?? 0
    return (
      <Centered>
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        <p className="text-body text-foreground" data-testid="mobile-booting">
          {phase === "queued" ? t("chat.mobile.queued", { position: status?.queuePosition ?? "" }) : seconds > 0 ? t("chat.mobile.bootingFor", { seconds }) : t("chat.mobile.booting")}
        </p>
        {phase === "queued" ? null : <p className="text-meta text-muted-foreground">{t("chat.mobile.bootingHint")}</p>}
      </Centered>
    )
  }
  if (phase === "off") {
    return (
      <Centered>
        <DevicePhone className="h-7 w-7 text-muted-foreground" />
        <p className="max-w-[300px] text-meta text-muted-foreground">{t("chat.mobile.intro")}</p>
        {status?.stoppedBecause === "idle" ? <p className="text-meta text-muted-foreground">{t("chat.mobile.idleStopped")}</p> : null}
        {status?.stoppedBecause === "lifetime" ? <p className="text-meta text-muted-foreground">{t("chat.mobile.lifetimeStopped")}</p> : null}
        <div className="flex items-center gap-1.5">
          <Button size="sm" onClick={c.start} disabled={c.busy} data-testid="mobile-start" className="gap-1.5">
            <Play className="h-3.5 w-3.5" />
            {t("chat.mobile.start")}
          </Button>
          <ProfileMenu c={c} variant="chip" />
        </div>
      </Centered>
    )
  }
  // ready: the device in its bezel, scaled to the pane, with a status line under it
  const tablet = (status?.profile ?? c.profile) === "tablet"
  const fit = fitFrame(size, { width: box.width - 10, height: box.height - 10 })
  const frame = typeof fit.height === "number" && fit.width !== undefined ? { width: fit.width + 10, height: fit.height + 10 } : { height: "100%" }
  const token = status?.streamToken ?? null
  return (
    <div className="absolute inset-0 flex flex-col" data-testid="mobile-device">
      <div ref={boxRef} className="relative flex min-h-0 flex-1 items-center justify-center p-3">
        <div
          data-testid="mobile-frame"
          className={cn("relative bg-neutral-950 p-[5px] shadow-soft ring-1 ring-black/10 dark:ring-white/10", tablet ? "rounded-[14px]" : "rounded-[26px]")}
          style={{ aspectRatio: `${size.width} / ${size.height}`, ...frame }}
        >
          <div className={cn("relative h-full w-full overflow-hidden bg-black", tablet ? "rounded-[9px]" : "rounded-[21px]")} data-testid="mobile-screen">
            {proxy.status === "ready" && token ? (
              <Webview src={streamUrl(proxy.url, token)} partition={partition} className="absolute inset-0 h-full w-full bg-black" data-testid="mobile-webview" />
            ) : proxy.status === "error" ? (
              <Centered>
                <p className="text-meta text-white/80">{t("chat.preview.proxyFailed")}</p>
                <Button size="sm" variant="secondary" onClick={retry}>{t("chat.mobile.retry")}</Button>
              </Centered>
            ) : (
              <Centered>
                <Loader2 className="h-5 w-5 animate-spin text-white/70" />
              </Centered>
            )}
          </div>
        </div>
      </div>
      {status ? <DeviceStatusLine status={status} size={size} /> : null}
    </div>
  )
}
