/**
 * PreviewHost: the desktop main process's control of one preview <webview> through the Chrome DevTools Protocol
 * (`webContents.debugger`). It owns what the renderer must not parse out of a page: console and network
 * records (text only, redacted, in logical addresses), the device emulation, screenshots, hard reload,
 * DevTools. The renderer only ever receives plain values.
 *
 * Measured in the D0 gate (docs/preview-host-d0.md): the debugger and DevTools can be attached at the same time,
 * emulation survives reloads (it is re-sent on dom-ready anyway), and the raw Network events carry
 * `Authorization` and `Set-Cookie`, which is why entries are built from an allowlist.
 */
import { EventEmitter } from "node:events"
import { viewportCommands, type ViewportState, DEFAULT_VIEWPORT } from "../../../shared/preview-viewport"
import { Batcher, PREVIEW_MIRROR_SIZE, PreviewLog, type ConsoleEntry, type ConsoleLevel, type EntryKind, type NetworkEntry, type PreviewCounts } from "./buffers"
import { PreviewControl } from "./control"
import { redactSecrets } from "../../../shared/secret-patterns"
import { filterHeaders, redactText, redactUrl, UrlMapper } from "./urls"

export interface DebuggerLike {
  attach(protocolVersion?: string): void
  detach(): void
  isAttached(): boolean
  sendCommand(method: string, params?: object): Promise<any>
  on(event: "message" | "detach", listener: (...args: any[]) => void): unknown
  removeListener(event: "message" | "detach", listener: (...args: any[]) => void): unknown
}

export interface GuestWebContents {
  id: number
  isDestroyed(): boolean
  debugger: DebuggerLike
  reload(): void
  reloadIgnoringCache(): void
  openDevTools(options?: { mode: "detach" }): void
  session: { clearStorageData(): Promise<void>; clearCache(): Promise<void> }
  on(event: string, listener: (...args: any[]) => void): unknown
  once(event: string, listener: (...args: any[]) => void): unknown
  removeListener(event: string, listener: (...args: any[]) => void): unknown
}

export type PreviewHotkeyAction = "toggle-panel" | "pick" | "escape" | "zoom-in" | "zoom-out" | "zoom-reset"

export interface KeyInput {
  type: string
  key: string
  /** Physical key (`KeyP`): on macOS Option+P reports key "π". */
  code?: string
  meta?: boolean
  control?: boolean
  alt?: boolean
  shift?: boolean
}

/**
 * Keys pressed while the page has focus never reach the app's own handlers, so the guest forwards the few the
 * preview needs. `consume` keys are not given to the page. ⌘⌥P and ⌘⇧E are free in the app's registry
 * (⌘⇧C is Open-in's "copy path"); Esc is forwarded but still reaches the page.
 */
export function hotkeyAction(input: KeyInput, isMac: boolean): { action: PreviewHotkeyAction; consume: boolean } | null {
  if (input.type !== "keyDown") return null
  const mod = isMac ? !!input.meta && !input.control : !!input.control && !input.meta
  const key = input.key.toLowerCase()
  if (!mod && !input.alt && !input.shift && key === "escape") return { action: "escape", consume: false }
  if (!mod) return null
  const code = input.code ?? ""
  if (input.alt && !input.shift && (code === "KeyP" || (!code && key === "p"))) return { action: "toggle-panel", consume: true }
  if (input.shift && !input.alt && (code === "KeyE" || (!code && key === "e"))) return { action: "pick", consume: true }
  if (input.alt) return null
  if (code === "Equal" || code === "NumpadAdd" || (!code && (key === "=" || key === "+"))) return { action: "zoom-in", consume: true }
  if (input.shift) return null
  if (code === "Minus" || code === "NumpadSubtract" || (!code && key === "-")) return { action: "zoom-out", consume: true }
  if (code === "Digit0" || code === "Numpad0" || (!code && key === "0")) return { action: "zoom-reset", consume: true }
  return null
}

export interface PreviewHostEvents {
  counts: [PreviewCounts]
  "console-batch": [ConsoleEntry[]]
  "network-batch": [NetworkEntry[]]
  crash: [string]
  detached: [string]
  hotkey: [PreviewHotkeyAction]
}

const COUNTS_THROTTLE_MS = 150
const FEED_BATCH_MS = 200

function formatRemote(value: any): string {
  if (value === null || value === undefined) return ""
  if ("value" in value) return typeof value.value === "string" ? value.value : JSON.stringify(value.value)
  if (value.unserializableValue) return String(value.unserializableValue)
  if (value.description) return String(value.description)
  return String(value.type ?? "")
}

const CONSOLE_LEVELS: Record<string, ConsoleLevel> = { log: "log", info: "info", debug: "debug", warning: "warn", error: "error", assert: "error" }
const LOG_LEVELS: Record<string, ConsoleLevel> = { verbose: "debug", info: "info", warning: "warn", error: "error" }

export class PreviewHost extends EventEmitter {
  readonly log = new PreviewLog()
  readonly urls = new UrlMapper()
  /** What an agent may do to the page (src/main/lib/preview-tools): read, click, type, highlight. */
  readonly control = new PreviewControl((method, params) => this.cdp(method, params), (raw) => this.text(raw))
  private viewport: ViewportState = DEFAULT_VIEWPORT
  private feed = false
  private disposed = false
  private ready = false
  private countsTimer: ReturnType<typeof setTimeout> | null = null
  private lastCounts = ""
  private readonly consoleBatch: Batcher<ConsoleEntry>
  private readonly networkBatch: Batcher<NetworkEntry>
  private readonly onMessage = (_event: unknown, method: string, params: any) => this.handleCdp(method, params)
  private readonly onDetach = (_event: unknown, reason: string) => {
    this.ready = false
    if (!this.disposed) this.emit("detached", String(reason))
  }
  private readonly onGone = (_event: unknown, details: { reason?: string }) => this.emit("crash", details?.reason ?? "crashed")
  private readonly onDomReady = () => void this.applyViewport().catch(() => {})
  private readonly onNavigate = (_event: unknown, _url: string, isInPlace?: boolean, isMainFrame?: boolean) => {
    // Like DevTools without "preserve log": a new page starts with a clean console and network
    if (isMainFrame !== false && !isInPlace) {
      this.clearAll()
      this.control.resetRefs()
    }
  }
  private readonly onInput = (event: { preventDefault(): void }, input: KeyInput) => {
    const hit = hotkeyAction(input, this.isMac)
    if (!hit) return
    if (hit.consume) event.preventDefault()
    this.emit("hotkey", hit.action)
  }

  constructor(
    readonly previewId: string,
    private readonly wc: GuestWebContents,
    private readonly isMac: boolean,
  ) {
    super()
    this.consoleBatch = new Batcher(FEED_BATCH_MS, PREVIEW_MIRROR_SIZE, (items) => this.emit("console-batch", items))
    this.networkBatch = new Batcher(FEED_BATCH_MS, PREVIEW_MIRROR_SIZE, (items) => this.emit("network-batch", items))
  }

  get webContentsId(): number {
    return this.wc.id
  }

  /** Attach the debugger and start listening. Resolves false when the debugger cannot be attached (the page still works). */
  async start(): Promise<boolean> {
    const dbg = this.wc.debugger
    dbg.on("message", this.onMessage)
    dbg.on("detach", this.onDetach)
    this.wc.on("render-process-gone", this.onGone)
    this.wc.on("dom-ready", this.onDomReady)
    this.wc.on("did-start-navigation", this.onNavigate)
    this.wc.on("before-input-event", this.onInput)
    try {
      if (!dbg.isAttached()) dbg.attach("1.3")
      await dbg.sendCommand("Runtime.enable")
      await dbg.sendCommand("Log.enable")
      await dbg.sendCommand("Network.enable", { maxPostDataSize: 0 })
      this.ready = true
    } catch (error) {
      this.ready = false
      this.emit("detached", error instanceof Error ? error.message : String(error))
      return false
    }
    await this.applyViewport().catch(() => {})
    return true
  }

  private async cdp(method: string, params: object = {}): Promise<any> {
    if (this.disposed || this.wc.isDestroyed() || !this.wc.debugger.isAttached()) throw new Error("preview debugger is not attached")
    return this.wc.debugger.sendCommand(method, params)
  }

  private async applyViewport(): Promise<void> {
    if (!this.ready) return
    for (const command of viewportCommands(this.viewport)) await this.cdp(command.method, command.params)
  }

  async setViewport(viewport: ViewportState): Promise<void> {
    this.viewport = viewport
    await this.applyViewport()
  }

  setProxy(proxyOrigin: string | null, port: number | null): void {
    this.urls.set(proxyOrigin, port)
  }

  async reload(hard: boolean): Promise<void> {
    if (!hard) {
      this.wc.reload()
      return
    }
    try {
      await this.cdp("Network.setCacheDisabled", { cacheDisabled: true })
      this.wc.once("did-stop-loading", () => void this.cdp("Network.setCacheDisabled", { cacheDisabled: false }).catch(() => {}))
    } catch {
      /* the debugger is not there: ignoring the cache below still works */
    }
    this.wc.reloadIgnoringCache()
  }

  openDevTools(): void {
    this.wc.openDevTools({ mode: "detach" })
  }

  /** PNG of what the page shows (`full`: the whole page), base64. */
  async screenshot(full: boolean): Promise<string> {
    const result = await this.cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: full, fromSurface: true })
    return String(result.data)
  }

  /** A capture for an agent: the whole page, or one element's box, as PNG or (to keep a big page small) JPEG. */
  async capture(options: { full?: boolean; clip?: { x: number; y: number; width: number; height: number }; format?: "png" | "jpeg" }): Promise<{ data: string; format: "png" | "jpeg" }> {
    const format = options.format ?? "png"
    const result = await this.cdp("Page.captureScreenshot", {
      format,
      ...(format === "jpeg" ? { quality: 70 } : {}),
      captureBeyondViewport: options.full === true || options.clip !== undefined,
      fromSurface: true,
      ...(options.clip ? { clip: { ...options.clip, scale: 1 } } : {}),
    })
    return { data: String(result.data), format }
  }

  currentViewport(): ViewportState {
    return this.viewport
  }

  /** Where the page is now (logical address), its title and whether it finished loading. */
  async pageInfo(): Promise<{ url: string; title: string; ready: boolean }> {
    const info = await this.control.pageInfo()
    return { url: this.address(info.href), title: this.text(info.title).slice(0, 200), ready: info.readyState === "complete" }
  }

  async clearData(): Promise<void> {
    await this.wc.session.clearStorageData()
    await this.wc.session.clearCache()
  }

  /** The renderer's drawer is open: stream entries in 200 ms batches. Closed: only the counters move. */
  setFeed(on: boolean): void {
    this.feed = on
    if (!on) {
      this.consoleBatch.cancel()
      this.networkBatch.cancel()
    }
  }

  counts(): PreviewCounts {
    return this.log.counts()
  }

  entries(kind: EntryKind, errorsOnly: boolean): ConsoleEntry[] | NetworkEntry[] {
    return kind === "console" ? this.log.consoleEntries({ errorsOnly }) : this.log.networkEntries({ errorsOnly })
  }

  clear(kind: EntryKind): void {
    this.log.clear(kind)
    this.scheduleCounts()
  }

  private clearAll(): void {
    this.log.clear("console")
    this.log.clear("network")
    this.scheduleCounts()
  }

  private scheduleCounts(): void {
    if (this.countsTimer || this.disposed) return
    this.countsTimer = setTimeout(() => {
      this.countsTimer = null
      const counts = this.log.counts()
      const key = JSON.stringify(counts)
      if (key === this.lastCounts) return
      this.lastCounts = key
      this.emit("counts", counts)
    }, COUNTS_THROTTLE_MS)
  }

  private text(raw: string): string {
    return redactSecrets(redactText(this.urls.textToLogical(raw)))
  }

  private address(raw: string): string {
    if (raw.startsWith("data:")) return `${raw.slice(0, 60)}…`
    return redactUrl(this.urls.toLogical(raw))
  }

  private addConsole(level: ConsoleLevel, text: string, url?: string, line?: number): void {
    const source = url ? `${this.address(url)}${line !== undefined ? `:${line + 1}` : ""}` : undefined
    const entry = this.log.addConsole({ level, text: this.text(text), source })
    if (this.feed) this.consoleBatch.push(entry)
    this.scheduleCounts()
  }

  private networkChanged(entry: NetworkEntry | null): void {
    if (entry && this.feed) this.networkBatch.push({ ...entry })
    this.scheduleCounts()
  }

  private handleCdp(method: string, p: any): void {
    switch (method) {
      case "Runtime.consoleAPICalled": {
        const frame = p.stackTrace?.callFrames?.[0]
        this.addConsole(CONSOLE_LEVELS[p.type] ?? "log", (p.args ?? []).map(formatRemote).join(" "), frame?.url, frame?.lineNumber)
        return
      }
      case "Runtime.exceptionThrown": {
        const d = p.exceptionDetails ?? {}
        this.addConsole("exception", d.exception?.description ?? d.text ?? "Uncaught", d.url, d.lineNumber)
        return
      }
      case "Log.entryAdded": {
        const e = p.entry ?? {}
        // Failed loads are in the network pane already
        if (e.source === "network") return
        this.addConsole(LOG_LEVELS[e.level] ?? "log", String(e.text ?? ""), e.url, e.lineNumber)
        return
      }
      case "Network.requestWillBeSent": {
        const entry = this.log.requestStarted({ requestId: p.requestId, method: p.request?.method ?? "GET", url: this.address(String(p.request?.url ?? "")), type: p.type })
        this.networkChanged(entry)
        return
      }
      case "Network.responseReceived": {
        const r = p.response ?? {}
        this.networkChanged(this.log.responseReceived(p.requestId, { status: Number(r.status ?? 0), statusText: r.statusText, headers: filterHeaders(r.headers), type: p.type }))
        return
      }
      case "Network.loadingFinished":
        this.networkChanged(this.log.requestFinished(p.requestId, typeof p.encodedDataLength === "number" ? p.encodedDataLength : undefined))
        return
      case "Network.loadingFailed":
        this.networkChanged(this.log.requestFailed(p.requestId, String(p.errorText ?? "failed"), p.canceled === true))
        return
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.consoleBatch.cancel()
    this.networkBatch.cancel()
    if (this.countsTimer) clearTimeout(this.countsTimer)
    this.control.dispose()
    this.removeAllListeners()
    if (this.wc.isDestroyed()) return
    const dbg = this.wc.debugger
    dbg.removeListener("message", this.onMessage)
    dbg.removeListener("detach", this.onDetach)
    this.wc.removeListener("render-process-gone", this.onGone)
    this.wc.removeListener("dom-ready", this.onDomReady)
    this.wc.removeListener("did-start-navigation", this.onNavigate)
    this.wc.removeListener("before-input-event", this.onInput)
    try {
      if (dbg.isAttached()) dbg.detach()
    } catch {
      /* already gone */
    }
  }
}
