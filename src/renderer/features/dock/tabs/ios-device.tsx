"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { Button } from "../../../components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu"
import { AlertTriangle, Bot, Camera, Check, ChevronDown, CircleStop, Console, Copy, DeviceIphone, DeviceTablet, Download, Globe, Home, Keyboard, Link, Loader2, MoreHorizontal, Play, RotateDevice, Settings2, Trash2, X } from "../../../icons/gora"
import { useLocale, useT } from "../../../lib/i18n"
import { cn } from "../../../lib/utils"
import { trpc, trpcClient } from "../../../lib/trpc"
import type { IosDeviceInfo, IosErrorCode, IosExecArgs, IosExecOutcome, IosInputPath, IosKey } from "../../../../shared/executor-protocol"
import type { IosSimulatorBridge } from "../../../../shared/ios-simulator-bridge"
import { agoLabel, fitFrame, MobileInputRow } from "./mobile-device"
import { openIphoneSettings } from "../../status-bar/status-bar-actions"

declare global { interface Window { iosSimulator?: IosSimulatorBridge } }

export type PhonePlatform = "android" | "ios"
const PLATFORM_KEY = "gora.mobile.platform"
const DEVICE_KEY = "gora.ios.device"

export function loadPlatform(): PhonePlatform {
  try { return window.localStorage.getItem(PLATFORM_KEY) === "ios" ? "ios" : "android" } catch { return "android" }
}
export function savePlatform(platform: PhonePlatform): void {
  try { window.localStorage.setItem(PLATFORM_KEY, platform) } catch { /* storage may be blocked */ }
}
const loadDevice = (): string | null => { try { return window.localStorage.getItem(DEVICE_KEY) } catch { return null } }
const saveDevice = (id: string): void => { try { window.localStorage.setItem(DEVICE_KEY, id) } catch { /* storage may be blocked */ } }

/** The owner's door to the Simulator exists only in Gora on a Mac. */
export const iosBridge = (): IosSimulatorBridge | null => (typeof window !== "undefined" && window.iosSimulator ? window.iosSimulator : null)

export interface IosFailure { code: IosErrorCode | string; message: string }
export type IosPhase = "unavailable" | "loading" | "off" | "booting" | "ready" | "failed"

export interface IosController {
  chatId: string
  hasBridge: boolean
  phase: IosPhase
  devices: IosDeviceInfo[]
  device: IosDeviceInfo | null
  setDeviceId: (udid: string) => void
  inputPath: IosInputPath | null
  failure: IosFailure | null
  frame: { url: string; width: number; height: number } | null
  busy: boolean
  bundleId: string | null
  refresh: () => void
  start: () => void
  stop: () => void
  key: (key: IosKey) => void
  rotate: () => void
  openUrl: (url: string) => void
  typeText: (text: string) => void
  tap: (x: number, y: number) => void
  swipe: (from: { x: number; y: number }, to: { x: number; y: number }, durationMs: number) => void
  install: (path?: string) => void
  screenshot: () => void
  exec: (args: IosExecArgs) => Promise<IosExecOutcome>
}

const errorKey = (code: string) => `chat.mobile.ios.error.${["NO_XCODE", "NO_RUNTIME", "NO_DEVICE", "NOT_BOOTED", "BUILD_INVALID", "BUILD_NOT_FOUND", "NO_INPUT_PATH", "UNSUPPORTED_ACTION", "SIMCTL_FAILED", "IOS_TIMEOUT", "BAD_INPUT", "IOS_UNSUPPORTED"].includes(code) ? code : "IOS_FAILED"}`

/**
 * iPhone mode: the Simulator of this Mac, driven through `window.iosSimulator` (the owner at their own Mac: no grant, the same service
 * the agent reaches through the executor). Status and the device list are read on open and every few seconds while on screen; the live
 * picture is pushed by the Mac only while a device is ready and the panel is looking.
 */
export function useIosController(chatId: string, options: { enabled: boolean; viewing: boolean }): IosController {
  const t = useT()
  const bridge = options.enabled ? iosBridge() : null
  const [phase, setPhase] = useState<IosPhase>(bridge ? "loading" : "unavailable")
  const [devices, setDevices] = useState<IosDeviceInfo[]>([])
  const [deviceId, setDeviceIdState] = useState<string | null>(loadDevice)
  const [inputPath, setInputPath] = useState<IosInputPath | null>(null)
  const [failure, setFailure] = useState<IosFailure | null>(null)
  const [frame, setFrame] = useState<IosController["frame"]>(null)
  const [pending, setPending] = useState(0)
  const [bundleId, setBundleId] = useState<string | null>(null)
  const booting = useRef(false)

  const device = useMemo(() => devices.find((d) => d.udid === deviceId && d.available) ?? devices.find((d) => d.state === "Booted" && d.isIphone) ?? devices.find((d) => d.available && d.isIphone) ?? devices.find((d) => d.available) ?? null, [devices, deviceId])
  const deviceRef = useRef(device)
  deviceRef.current = device

  const exec = useCallback(async (args: IosExecArgs): Promise<IosExecOutcome> => {
    const b = iosBridge()
    if (!b) return { ok: false, code: "NO_MAC" }
    try { return await b.exec(args) } catch (error) { return { ok: false, code: "IOS_FAILED", message: error instanceof Error ? error.message : String(error) } }
  }, [])

  const refresh = useCallback(async () => {
    if (!iosBridge()) return
    const status = await exec({ action: "status" })
    if (!status.ok) { setFailure({ code: status.code, message: status.message ?? "" }); setPhase("failed"); return }
    const problem = status.data.problem as IosErrorCode | undefined
    setInputPath((status.data.inputPath as IosInputPath) ?? null)
    if (problem) { setFailure({ code: problem, message: "" }); setPhase("failed"); setDevices([]); return }
    const listed = await exec({ action: "list" })
    if (!listed.ok) { setFailure({ code: listed.code, message: listed.message ?? "" }); setPhase("failed"); return }
    const all = (listed.data.devices as IosDeviceInfo[]) ?? []
    setDevices(all)
    setFailure((previous) => (previous && ["NO_XCODE", "NO_RUNTIME"].includes(String(previous.code)) ? null : previous))
    const current = all.find((d) => d.udid === deviceRef.current?.udid) ?? all.find((d) => d.state === "Booted" && d.isIphone)
    if (booting.current) return
    setPhase(current?.state === "Booted" ? "ready" : current?.state === "Booting" ? "booting" : "off")
  }, [exec])

  useEffect(() => {
    if (!options.enabled || !bridge) { setPhase(bridge ? "off" : "unavailable"); return }
    void refresh()
    if (!options.viewing) return
    const timer = setInterval(() => void refresh(), 10_000)
    return () => clearInterval(timer)
  }, [options.enabled, options.viewing, bridge, refresh])

  // The live picture: asked for while a device is ready and the panel is on screen.
  const frameDevice = phase === "ready" && options.viewing ? device?.udid : undefined
  useEffect(() => {
    const b = iosBridge()
    if (!b || !frameDevice) { setFrame(null); return }
    let streamId: string | null = null
    let stopped = false
    const off = b.onFrame((event) => {
      if (event.streamId !== streamId) return
      if (event.ended) { toast(t("chat.mobile.ios.ended")); void refresh(); return }
      if (event.png && event.width && event.height) setFrame({ url: `data:image/png;base64,${event.png}`, width: event.width, height: event.height })
    })
    void b.startFrames(frameDevice, 2).then((started) => {
      if (stopped) { if (started.ok) void b.stopFrames(started.streamId); return }
      if (started.ok) streamId = started.streamId
    })
    return () => { stopped = true; off(); if (streamId) void b.stopFrames(streamId) }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one stream per device
  }, [frameDevice])

  const run = useCallback(async (args: IosExecArgs, done?: (data: Record<string, unknown>) => void, mode: "toast" | "card" = "toast") => {
    setPending((n) => n + 1)
    try {
      const result = await exec(args)
      if (result.ok) { setFailure(null); done?.(result.data) }
      else if (mode === "card") { setFailure({ code: result.code, message: result.message ?? "" }); setPhase("failed") }
      else toast.error(t(errorKey(result.code) as never))
    } finally { setPending((n) => n - 1) }
  }, [exec, t])

  const udid = () => deviceRef.current?.udid
  const withDevice = (make: (udid: string) => IosExecArgs, done?: (data: Record<string, unknown>) => void) => { const id = udid(); if (id) void run(make(id), done) }

  const install = useCallback(async (path?: string) => {
    const id = udid()
    if (!id) return
    setPending((n) => n + 1)
    const loading = toast.loading(t("chat.mobile.ios.installing"))
    try {
      const packed = await trpcClient.mobilePreview.iosPack.mutate({ chatId, ...(path ? { path } : {}) })
      if (!packed.ok) { toast.error(t(errorKey(packed.code) as never), { id: loading }); return }
      for (let index = 0; index < packed.pieces; index++) {
        const piece = await trpcClient.mobilePreview.iosPiece.mutate({ chatId, token: packed.token, index })
        if (!piece.ok) { toast.error(t(errorKey(piece.code) as never), { id: loading }); return }
        const sent = await exec({ action: "upload", name: packed.name, offset: piece.offset, content: piece.content, done: piece.done })
        if (!sent.ok) { toast.error(t(errorKey(sent.code) as never), { id: loading }); return }
      }
      const installed = await exec({ action: "install", udid: id, name: packed.name })
      if (!installed.ok) { toast.error(t(errorKey(installed.code) as never), { id: loading }); return }
      setBundleId(String(installed.data.bundleId ?? "") || null)
      toast.success(t("chat.mobile.ios.installed", { app: String(installed.data.name ?? installed.data.bundleId ?? "") }), { id: loading })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error), { id: loading })
    } finally { setPending((n) => n - 1) }
  }, [chatId, exec, t])

  return {
    chatId, hasBridge: bridge !== null, phase, devices, device, inputPath, failure, frame, busy: pending > 0, bundleId,
    setDeviceId: (id) => { setDeviceIdState(id); saveDevice(id); setFrame(null); setTimeout(() => void refresh(), 0) },
    refresh: () => void refresh(),
    start: () => {
      const target = deviceRef.current
      if (!target) return
      booting.current = true
      setFailure(null)
      setPhase("booting")
      void run({ action: "boot", udid: target.udid }, undefined, "card").finally(() => { booting.current = false; void refresh() })
    },
    stop: () => withDevice((id) => ({ action: "shutdown", udid: id }), () => { setFrame(null); setPhase("off"); void refresh() }),
    key: (key) => withDevice((id) => ({ action: "key", udid: id, key })),
    rotate: () => withDevice((id) => ({ action: "rotate", udid: id, direction: "left" })),
    openUrl: (url) => withDevice((id) => ({ action: "openUrl", udid: id, url })),
    typeText: (text) => withDevice((id) => ({ action: "text", udid: id, text })),
    tap: (x, y) => withDevice((id) => ({ action: "tap", udid: id, x, y })),
    swipe: (from, to, durationMs) => withDevice((id) => ({ action: "swipe", udid: id, fromX: from.x, fromY: from.y, toX: to.x, toY: to.y, durationMs })),
    install: (path) => void install(path),
    screenshot: () => withDevice((id) => ({ action: "screenshot", udid: id }), (data) => {
      const bytes = Uint8Array.from(atob(String(data.png)), (char) => char.charCodeAt(0))
      const url = URL.createObjectURL(new Blob([bytes], { type: "image/png" }))
      const link = document.createElement("a")
      link.href = url
      link.download = `iphone-${Date.now()}.png`
      link.click()
      URL.revokeObjectURL(url)
    }),
    exec,
  }
}

/** Android | iPhone: which phone the Phone mode shows. */
export function PlatformSwitch({ platform, onPlatform }: { platform: PhonePlatform; onPlatform: (platform: PhonePlatform) => void }) {
  const t = useT()
  const item = (value: PhonePlatform, label: string, Icon: typeof Bot) => (
    <button
      type="button"
      key={value}
      onClick={() => onPlatform(value)}
      aria-pressed={platform === value}
      aria-label={label}
      title={label}
      data-testid={`phone-platform-${value}`}
      className={cn("flex h-6 items-center gap-1 rounded-sm px-1.5 text-meta transition-colors", platform === value ? "bg-background text-foreground shadow-soft" : "text-muted-foreground hover:text-foreground")}
    >
      <Icon className="h-3.5 w-3.5" />
      {platform === value ? <span>{label}</span> : null}
    </button>
  )
  return <div role="group" aria-label={t("chat.mobile.platformLabel")} className="flex flex-shrink-0 items-center gap-0.5 rounded-md bg-muted/60 p-0.5">{[item("android", t("chat.mobile.platformAndroid"), Bot), item("ios", t("chat.mobile.platformIphone"), DeviceIphone)]}</div>
}

const toolButton = "h-7 w-7 flex-shrink-0"

function DeviceMenu({ c, compact = false }: { c: IosController; compact?: boolean }) {
  const t = useT()
  const Icon = c.device && !c.device.isIphone ? DeviceTablet : DeviceIphone
  const usable = c.devices.filter((d) => d.available)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" data-testid="ios-device-menu" aria-label={t("chat.mobile.ios.device")} title={c.device?.name ?? t("chat.mobile.ios.device")} className="flex h-7 min-w-0 max-w-[160px] flex-shrink items-center gap-1 rounded-sm px-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
          <Icon className="h-4 w-4 flex-shrink-0" />
          {compact ? null : <span className="min-w-0 truncate text-meta">{c.device?.name ?? t("chat.mobile.ios.device")}</span>}
          <ChevronDown className="h-3 w-3 flex-shrink-0" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-[320px] min-w-[240px] overflow-auto">
        {usable.length === 0 ? <div className="px-2 py-1.5 text-meta text-muted-foreground">{t("chat.mobile.ios.noDevices")}</div> : null}
        {usable.map((d) => (
          <DropdownMenuItem key={d.udid} onSelect={() => c.setDeviceId(d.udid)} data-testid="ios-device-item">
            <span className="mr-2 flex h-4 w-4 items-center justify-center">{c.device?.udid === d.udid ? <Check className="h-3.5 w-3.5" /> : null}</span>
            <span className="min-w-0 flex-1 truncate">{d.name}</span>
            <span className="ml-3 flex-shrink-0 text-meta text-muted-foreground">{d.runtimeName}</span>
            {d.state === "Booted" ? <span className="ml-2 h-1.5 w-1.5 flex-shrink-0 rounded-full bg-positive" title={t("chat.mobile.ios.running")} /> : null}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={c.refresh}>{t("chat.mobile.ios.refresh")}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function IosInstallMenu({ c }: { c: IosController }) {
  const t = useT()
  const locale = useLocale()
  const [open, setOpen] = useState(false)
  const list = trpc.mobilePreview.iosBuilds.useQuery({ chatId: c.chatId }, { enabled: open, retry: false })
  const builds = list.data?.builds ?? []
  const now = Date.now()
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className={cn(toolButton, open && "bg-muted")} aria-label={t("chat.mobile.install")} title={t("chat.mobile.install")} data-testid="ios-install">
          <Download className="h-4 w-4 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-[240px] max-w-[360px]">
        <DropdownMenuItem disabled={builds.length === 0} onSelect={() => c.install()}>
          <Download className="mr-2 h-4 w-4 text-muted-foreground" />
          {t("chat.mobile.ios.installLatest")}
        </DropdownMenuItem>
        {builds.length > 0 ? <DropdownMenuSeparator /> : null}
        {builds.map((build) => {
          const cut = build.path.lastIndexOf("/")
          return (
            <DropdownMenuItem key={build.path} onSelect={() => c.install(build.path)} title={build.path} className="flex-col items-stretch gap-0">
              <span className="min-w-0 truncate font-mono text-meta">{build.path.slice(cut + 1)}</span>
              <span className="flex items-center text-[11px] text-muted-foreground">
                <span className="min-w-0 flex-1 truncate" style={{ direction: "rtl", textAlign: "left" }}>{cut >= 0 ? `‎${build.path.slice(0, cut)}` : ""}</span>
                {build.modifiedAt ? <span className="ml-2 flex-shrink-0">{agoLabel(build.modifiedAt, now, locale, t("chat.mobile.ago.justNow"))}</span> : null}
              </span>
            </DropdownMenuItem>
          )
        })}
        {!list.isLoading && builds.length === 0 ? <div className="px-2 py-1.5 text-meta text-muted-foreground">{t("chat.mobile.ios.installNone")}</div> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export type IosPanel = "none" | "link" | "text" | "logs"

/** Width the always-visible controls take (Home, «…», the simulator icon, Stop and the gaps); every extra control adds IOS_EXTRA_STEP. */
const IOS_TOOLBAR_BASE = 132
const IOS_EXTRA_STEP = 30
/** The order the optional controls leave the row in when the dock is narrow (the last ones go first into «…»). */
const IOS_INLINE_ORDER = ["rotate", "install", "logs"] as const
type IosInline = (typeof IOS_INLINE_ORDER)[number]
/** The simulator's name shows next to its icon from this width of the row. */
const IOS_NAME_FROM = 300
/** Below this width the simulator picker leaves the row (the start card and «…» still reach everything). */
const IOS_DEVICE_FROM = 110

/** How many optional controls fit in `width` px (an unmeasured toolbar shows all). */
export function iosInlineItems(width: number): Set<IosInline> {
  const count = width <= 0 ? IOS_INLINE_ORDER.length : Math.max(0, Math.min(IOS_INLINE_ORDER.length, Math.floor((width - IOS_TOOLBAR_BASE) / IOS_EXTRA_STEP)))
  return new Set(IOS_INLINE_ORDER.slice(0, count))
}

/**
 * The iPhone's own row. Always on it: Home, «…», the simulator and Stop (the last two pinned right). Rotate, Install and Logs join while
 * the dock is wide enough and move into «…» when it is not; Open link, Type text and Screenshot always live in «…».
 */
export function IosToolbar({ c, panel, onPanel }: { c: IosController; panel: IosPanel; onPanel: (panel: IosPanel) => void }) {
  const t = useT()
  const [ref, size] = useBox()
  const ready = c.phase === "ready"
  const on = c.phase === "ready" || c.phase === "booting"
  const inline = useMemo(() => iosInlineItems(size.width), [size.width])
  const icon = (label: string, Icon: typeof Home, onClick: () => void, extra?: { active?: boolean; testId?: string }) => (
    <Button variant="ghost" size="icon" className={cn(toolButton, extra?.active && "bg-muted")} onClick={onClick} aria-label={label} title={label} data-testid={extra?.testId}>
      <Icon className="h-4 w-4 text-muted-foreground" />
    </Button>
  )
  const toggle = (name: "link" | "text" | "logs") => onPanel(panel === name ? "none" : name)
  return (
    <div ref={ref} className="flex min-w-0 flex-1 items-center gap-0.5" data-testid="ios-toolbar">
      {ready ? (
        <>
          {icon(t("chat.mobile.home"), Home, () => c.key("home"), { testId: "ios-home" })}
          {inline.has("rotate") ? icon(t("chat.mobile.rotate"), RotateDevice, c.rotate, { testId: "ios-rotate" }) : null}
          {inline.has("install") || inline.has("logs") ? <span className="mx-0.5 h-4 w-px flex-shrink-0 bg-hairline" /> : null}
          {inline.has("install") ? <IosInstallMenu c={c} /> : null}
          {inline.has("logs") ? icon(t("chat.mobile.logcat"), Console, () => toggle("logs"), { active: panel === "logs", testId: "ios-logs" }) : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className={toolButton} aria-label={t("chat.mobile.more")} title={t("chat.mobile.more")} data-testid="ios-more"><MoreHorizontal className="h-4 w-4 text-muted-foreground" /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-[200px]">
              {!inline.has("rotate") ? <DropdownMenuItem onSelect={c.rotate} data-testid="ios-more-rotate"><RotateDevice className="mr-2 h-4 w-4 text-muted-foreground" />{t("chat.mobile.rotate")}</DropdownMenuItem> : null}
              {!inline.has("install") ? <DropdownMenuItem onSelect={() => c.install()} data-testid="ios-more-install"><Download className="mr-2 h-4 w-4 text-muted-foreground" />{t("chat.mobile.ios.installLatest")}</DropdownMenuItem> : null}
              {!inline.has("logs") ? <DropdownMenuItem onSelect={() => toggle("logs")} data-testid="ios-more-logs"><Console className="mr-2 h-4 w-4 text-muted-foreground" />{t("chat.mobile.logcat")}</DropdownMenuItem> : null}
              {!inline.has("rotate") || !inline.has("install") || !inline.has("logs") ? <DropdownMenuSeparator /> : null}
              <DropdownMenuItem onSelect={() => toggle("link")}><Link className="mr-2 h-4 w-4 text-muted-foreground" />{t("chat.mobile.openLink")}</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => toggle("text")}><Keyboard className="mr-2 h-4 w-4 text-muted-foreground" />{t("chat.mobile.typeText")}</DropdownMenuItem>
              <DropdownMenuItem onSelect={c.screenshot} data-testid="ios-screenshot"><Camera className="mr-2 h-4 w-4 text-muted-foreground" />{t("chat.mobile.screenshot")}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      ) : null}
      <span className="min-w-0 flex-1" />
      {c.devices.length > 0 && !(size.width > 0 && size.width < IOS_DEVICE_FROM) ? <DeviceMenu c={c} compact={size.width > 0 && size.width < IOS_NAME_FROM} /> : null}
      {on ? icon(t("chat.mobile.stop"), CircleStop, c.stop, { testId: "ios-stop" }) : null}
    </div>
  )
}

/** Compact log panel of the iPhone: the app's newest lines, filter, copy, clear; refreshed while open. */
export function IosLogs({ c, onClose }: { c: IosController; onClose: () => void }) {
  const t = useT()
  const [filter, setFilter] = useState("")
  const [lines, setLines] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [clearedAt, setClearedAt] = useState<string | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const udid = c.device?.udid
  useEffect(() => {
    if (!udid) return
    let live = true
    const load = async () => {
      const result = await c.exec({ action: "logs", udid, lines: 150, ...(filter.trim() ? { filter: filter.trim() } : {}), ...(c.bundleId ? { bundleId: c.bundleId } : {}) })
      if (!live) return
      if (result.ok) { setLines((result.data.lines as string[]) ?? []); setError(null) } else setError(t(errorKey(result.code) as never))
    }
    void load()
    const timer = setInterval(() => void load(), 4_000)
    return () => { live = false; clearInterval(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload when the device, filter or app changes
  }, [udid, filter, c.bundleId])
  const shown = useMemo(() => { const from = clearedAt === null ? -1 : lines.lastIndexOf(clearedAt); return lines.slice(from + 1) }, [lines, clearedAt])
  useEffect(() => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight }, [shown.length])
  const headerButton = (label: string, Icon: typeof Copy, onClick: () => void, testId?: string) => (
    <Button variant="ghost" size="icon" className="h-5 w-5" onClick={onClick} aria-label={label} title={label} data-testid={testId}><Icon className="h-3 w-3 text-muted-foreground" /></Button>
  )
  return (
    <div className="flex h-44 flex-shrink-0 flex-col border-t border-hairline bg-background" data-testid="ios-logs-panel">
      <div className="flex h-7 flex-shrink-0 items-center gap-1 border-b border-hairline px-2">
        <span className="text-meta text-muted-foreground">{t("chat.mobile.logcat")}</span>
        <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder={t("chat.mobile.logcatFilter")} spellCheck={false} className="h-5 min-w-0 flex-1 rounded-sm bg-muted/60 px-1.5 text-meta outline-none placeholder:text-muted-foreground focus:bg-background" />
        {headerButton(t("chat.mobile.copy"), Copy, () => void navigator.clipboard?.writeText(shown.join("\n")).then(() => toast.success(t("chat.mobile.copied")), () => undefined), "ios-logs-copy")}
        {headerButton(t("chat.mobile.clearLogs"), Trash2, () => setClearedAt(lines.at(-1) ?? null), "ios-logs-clear")}
        {headerButton(t("common.close"), X, onClose)}
      </div>
      <div ref={scroller} className="min-h-0 flex-1 overflow-auto px-2 py-1 font-mono text-[11px] leading-4">
        {error ? <div className="text-muted-foreground">{error}</div> : shown.length === 0 ? <div className="text-muted-foreground">{t("chat.mobile.ios.logsEmpty")}</div> : shown.map((line, index) => (
          <div key={index} className={cn("break-all", / E |error|fatal/i.test(line) ? "text-negative" : "text-muted-foreground")} title={line}>{line}</div>
        ))}
      </div>
    </div>
  )
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">{children}</div>
}

function CopyLine({ text, testId }: { text: string; testId?: string }) {
  const t = useT()
  return (
    <div className="flex w-full max-w-[340px] items-start gap-1 rounded-md bg-muted/60 py-1.5 pl-2 pr-1 text-left" data-testid={testId}>
      <code className="min-w-0 flex-1 break-all font-mono text-[11px] leading-4 text-foreground">{text}</code>
      <Button variant="ghost" size="icon" className="h-5 w-5 flex-shrink-0" onClick={() => void navigator.clipboard?.writeText(text).then(() => toast.success(t("chat.mobile.copied")), () => undefined)} aria-label={t("chat.mobile.copy")} title={t("chat.mobile.copy")}>
        <Copy className="h-3 w-3 text-muted-foreground" />
      </Button>
    </div>
  )
}

/** Pointer gestures on the picture: a short press is a tap, a longer move is a swipe, both in the screenshot's own pixels. */
export function gestureOf(down: { x: number; y: number; t: number }, up: { x: number; y: number; t: number }, frame: { width: number; height: number }): { kind: "tap"; x: number; y: number } | { kind: "swipe"; from: { x: number; y: number }; to: { x: number; y: number }; durationMs: number } {
  const moved = Math.hypot(up.x - down.x, up.y - down.y)
  // 14 screen points of slack (a finger is not exact): a third of a percent of the long side per point of 3x.
  const slack = Math.max(frame.width, frame.height) * 0.012
  const round = (n: number) => Math.round(Math.min(Math.max(n, 0), 5000))
  if (moved <= slack) return { kind: "tap", x: round(down.x), y: round(down.y) }
  return { kind: "swipe", from: { x: round(down.x), y: round(down.y) }, to: { x: round(up.x), y: round(up.y) }, durationMs: Math.min(1500, Math.max(120, Math.round(up.t - down.t))) }
}

function useBox(): [(element: HTMLDivElement | null) => void, { width: number; height: number }] {
  const [element, setElement] = useState<HTMLDivElement | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    if (!element || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(([entry]) => { const r = entry?.contentRect; if (r) setSize({ width: r.width, height: r.height }) })
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])
  return [setElement, size]
}

/** The iPhone screen: why it is not there yet (no Mac, no Xcode, no runtime, off, booting), or the live picture in a frame. */
export function IosScreen({ c, onWebFallback }: { c: IosController; onWebFallback: () => void }) {
  const t = useT()
  const [boxRef, box] = useBox()
  const down = useRef<{ x: number; y: number; t: number } | null>(null)
  const fallback = (
    <Button size="sm" variant="ghost" onClick={onWebFallback} className="gap-1.5" data-testid="ios-web-fallback"><Globe className="h-3.5 w-3.5" />{t("chat.mobile.ios.webFallback")}</Button>
  )
  if (!c.hasBridge) {
    return (
      <Centered>
        <DeviceIphone className="h-7 w-7 text-muted-foreground" />
        <p className="max-w-[300px] text-meta text-muted-foreground" data-testid="ios-no-mac">{t("chat.mobile.ios.noMac")}</p>
        {fallback}
      </Centered>
    )
  }
  if (c.phase === "loading") return <Centered><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></Centered>
  if (c.phase === "failed" && c.failure) {
    const setup = c.failure.code === "NO_XCODE" || c.failure.code === "NO_RUNTIME"
    return (
      <Centered>
        <AlertTriangle className="h-5 w-5 text-negative" />
        <p className="max-w-[300px] text-body text-foreground" data-testid="ios-error">{t(errorKey(c.failure.code) as never)}</p>
        {!setup && c.failure.message ? <CopyLine text={c.failure.message} testId="ios-error-raw" /> : null}
        <div className="flex items-center gap-1.5">
          {setup ? <Button size="sm" onClick={openIphoneSettings} className="gap-1.5" data-testid="ios-open-settings"><Settings2 className="h-3.5 w-3.5" />{t("chat.mobile.ios.openSettings")}</Button> : null}
          <Button size="sm" variant={setup ? "ghost" : "default"} onClick={() => { c.refresh() }} disabled={c.busy} data-testid="ios-retry">{t(setup ? "chat.mobile.checkAgain" : "chat.mobile.retry")}</Button>
          {setup ? fallback : null}
        </div>
      </Centered>
    )
  }
  if (c.phase === "booting") {
    return (
      <Centered>
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        <p className="text-body text-foreground" data-testid="ios-booting">{t("chat.mobile.ios.booting", { name: c.device?.name ?? "" })}</p>
        <p className="text-meta text-muted-foreground">{t("chat.mobile.ios.bootingHint")}</p>
      </Centered>
    )
  }
  if (c.phase !== "ready") {
    return (
      <Centered>
        <DeviceIphone className="h-7 w-7 text-muted-foreground" />
        <p className="max-w-[300px] text-meta text-muted-foreground">{t("chat.mobile.ios.intro")}</p>
        <div className="flex items-center gap-1.5">
          <Button size="sm" onClick={c.start} disabled={c.busy || !c.device} data-testid="ios-start" className="gap-1.5"><Play className="h-3.5 w-3.5" />{t("chat.mobile.start")}</Button>
          {c.devices.length > 0 ? <DeviceMenu c={c} /> : null}
        </div>
        {c.devices.length === 0 ? <><p className="text-meta text-muted-foreground">{t("chat.mobile.ios.noDevices")}</p><Button size="sm" variant="ghost" onClick={openIphoneSettings} className="gap-1.5" data-testid="ios-open-settings"><Settings2 className="h-3.5 w-3.5" />{t("chat.mobile.ios.openSettings")}</Button></> : null}
      </Centered>
    )
  }
  const frame = c.frame
  const size = frame ? { width: frame.width, height: frame.height } : { width: 1206, height: 2622 }
  const tablet = c.device ? !c.device.isIphone : false
  const fit = fitFrame(size, { width: box.width - 10, height: box.height - 10 })
  const outer = typeof fit.height === "number" && fit.width !== undefined ? { width: fit.width + 10, height: fit.height + 10 } : { height: "100%" }
  const point = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    return { x: ((event.clientX - rect.left) / rect.width) * size.width, y: ((event.clientY - rect.top) / rect.height) * size.height, t: event.timeStamp }
  }
  const inputNote = c.inputPath ? t(`chat.mobile.ios.input.${c.inputPath}` as never) : ""
  return (
    <div className="absolute inset-0 flex flex-col" data-testid="ios-device">
      <div ref={boxRef} className="relative flex min-h-0 flex-1 items-center justify-center p-3">
        <div data-testid="ios-frame" className={cn("relative bg-neutral-950 p-[5px] shadow-soft ring-1 ring-black/10 dark:ring-white/10", tablet ? "rounded-[14px]" : "rounded-[30px]")} style={{ aspectRatio: `${size.width} / ${size.height}`, ...outer }}>
          <div
            className={cn("relative h-full w-full touch-none select-none overflow-hidden bg-black", tablet ? "rounded-[9px]" : "rounded-[25px]")}
            data-testid="ios-screen"
            onPointerDown={(event) => { if (!frame) return; event.currentTarget.setPointerCapture?.(event.pointerId); down.current = point(event) }}
            onPointerUp={(event) => {
              const start = down.current
              down.current = null
              if (!start || !frame) return
              const g = gestureOf(start, point(event), size)
              if (g.kind === "tap") c.tap(g.x, g.y)
              else c.swipe(g.from, g.to, g.durationMs)
            }}
            onPointerCancel={() => { down.current = null }}
          >
            {frame ? <img src={frame.url} alt="" draggable={false} className="absolute inset-0 h-full w-full object-fill" data-testid="ios-image" /> : <Centered><Loader2 className="h-5 w-5 animate-spin text-white/70" /></Centered>}
          </div>
        </div>
      </div>
      <div className="flex h-5 flex-shrink-0 items-center justify-center gap-1.5 px-3 text-[11px] text-muted-foreground" data-testid="ios-status-line">
        <span className="min-w-0 max-w-[45%] truncate font-mono">{c.bundleId ?? c.device?.name}</span>
        <span aria-hidden>·</span>
        <span className="flex-shrink-0">{c.device?.runtimeName}</span>
        {inputNote ? <><span aria-hidden>·</span><span className={cn("min-w-0 truncate", (c.inputPath === "none" || c.inputPath === "applescript") && "text-warning")} data-testid="ios-input-note">{inputNote}</span>{c.inputPath === "none" || c.inputPath === "applescript" || c.inputPath === "cgevent" ? <button type="button" className="flex-shrink-0 text-ring hover:underline" onClick={openIphoneSettings} data-testid="ios-input-settings">{t("chat.mobile.ios.openSettings")}</button> : null}</> : null}
      </div>
    </div>
  )
}

/** Under the web preview once «Веб в рамке iPhone» was chosen: what that is and is not. */
export function IosWebNote({ onClose }: { onClose: () => void }) {
  const t = useT()
  return (
    <div className="flex min-h-7 flex-shrink-0 items-center gap-1 border-b border-hairline bg-muted/40 px-2 py-1" data-testid="ios-web-note">
      <DeviceIphone className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 text-meta text-muted-foreground">{t("chat.mobile.ios.webNote")}</span>
      <Button variant="ghost" size="icon" className="h-5 w-5" onClick={onClose} aria-label={t("common.close")}><X className="h-3 w-3 text-muted-foreground" /></Button>
    </div>
  )
}

