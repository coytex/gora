/**
 * DesktopDriver: carries out one `preview.exec` on the owner's Mac, against the preview of that chat in the
 * app window (PreviewHost, CDP). This is the only driver in v1: there is no server-side headless browser, so
 * when the window has no preview the answer is an honest error, never a made-up page.
 *
 * What it asks of the renderer (open the tab, navigate, show a viewport, flash a label) goes out as agent
 * events on the registry; what it reads and does to the page goes straight through the host.
 */
import { normalizeViewport, withCustomSize, withPreset, type ViewportState } from "../../../shared/preview-viewport"
import {
  PREVIEW_OPEN_TIMEOUT_MS,
  PREVIEW_HIGHLIGHT_DEFAULT_MS,
  type PreviewErrorCode,
  type PreviewExecArgs,
  type PreviewExecOutcome,
} from "../../../shared/executor-protocol/preview"
import { PreviewControlError } from "../preview-host/control"
import { isLoopbackHost } from "../preview-host/urls"
import type { PreviewHost } from "../preview-host/host"

export type AgentPreviewEvent =
  | { previewId: string; kind: "open"; url?: string }
  | { previewId: string; kind: "viewport"; viewport: ViewportState }
  | { previewId: string; kind: "highlight"; label: string | null; ms: number }

export interface DriverRegistry {
  has(previewId: string): boolean
  get(previewId: string): PreviewHost
  emitAgent(event: AgentPreviewEvent): void
}

export interface PreviewDriver {
  exec(args: PreviewExecArgs, signal?: AbortSignal): Promise<PreviewExecOutcome>
}

export interface DesktopDriverOptions {
  /** How long `open` waits for the window to attach a preview it was asked to show (default 6 s). */
  attachWaitMs?: number
  loadTimeoutMs?: number
  /** Pause after a click or type before the result is read (default 300 ms). */
  settleMs?: number
  sleep?(ms: number, signal?: AbortSignal): Promise<void>
}

const MAX_INLINE_BASE64 = 5_500_000

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const timer = setTimeout(done, ms)
    function done() {
      clearTimeout(timer)
      signal?.removeEventListener("abort", done)
      resolve()
    }
    signal?.addEventListener("abort", done, { once: true })
  })
}

const fail = (code: PreviewErrorCode, message?: string): PreviewExecOutcome => ({ ok: false, code, ...(message ? { message } : {}) })

/** Only loopback pages with an explicit port; the server has already limited the port to the project's. */
export function checkAgentUrl(raw: string): { ok: true; url: URL } | { ok: false } {
  try {
    const url = new URL(raw)
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return { ok: false }
    if (!isLoopbackHost(url.hostname) || !url.port) return { ok: false }
    return { ok: true, url }
  } catch {
    return { ok: false }
  }
}

const LEFT_LOCALHOST = "The preview page is no longer on localhost, so the agent does not drive it. Call preview_open with this project's address."

/** The page the agent is about to read or drive must still be a loopback page (a link, redirect or window.open can leave it). */
async function onLoopback(host: PreviewHost): Promise<boolean> {
  const info = await host.pageInfo().catch(() => null)
  if (!info || info.url === "" || info.url === "about:blank") return true
  return checkAgentUrl(info.url).ok
}

const sameDocument = (a: string, b: string): boolean => {
  try {
    const x = new URL(a)
    const y = new URL(b)
    return x.origin === y.origin && x.pathname.replace(/\/$/, "") === y.pathname.replace(/\/$/, "") && x.search === y.search
  } catch {
    return false
  }
}

export class DesktopPreviewDriver implements PreviewDriver {
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>

  constructor(
    private readonly registry: DriverRegistry,
    private readonly options: DesktopDriverOptions = {},
  ) {
    this.sleep = options.sleep ?? defaultSleep
  }

  async exec(args: PreviewExecArgs, signal?: AbortSignal): Promise<PreviewExecOutcome> {
    try {
      return await this.run(args, signal)
    } catch (error) {
      if (error instanceof PreviewControlError) return fail(error.code, error.message)
      const message = error instanceof Error ? error.message : String(error)
      if (/debugger is not attached/i.test(message)) return fail("PREVIEW_NO_DEBUGGER")
      return fail("PREVIEW_FAILED", message.slice(0, 200))
    }
  }

  private async errors(host: PreviewHost): Promise<{ console: number; network: number }> {
    const counts = host.counts()
    return { console: counts.errors, network: counts.failedRequests }
  }

  private async attached(args: PreviewExecArgs, signal?: AbortSignal): Promise<PreviewHost | PreviewExecOutcome> {
    const id = args.chatId
    if (this.registry.has(id)) return this.registry.get(id)
    if (args.action !== "open") return fail("PREVIEW_NOT_OPEN")
    // Ask the window to show the Preview tab, then wait for its webview to attach.
    this.registry.emitAgent({ previewId: id, kind: "open", url: args.url })
    const deadline = Date.now() + (this.options.attachWaitMs ?? 6000)
    while (Date.now() < deadline && !signal?.aborted) {
      if (this.registry.has(id)) return this.registry.get(id)
      await this.sleep(100, signal)
    }
    return fail("PREVIEW_NOT_OPEN")
  }

  private async run(args: PreviewExecArgs, signal?: AbortSignal): Promise<PreviewExecOutcome> {
    if (args.action === "status" && !this.registry.has(args.chatId)) return { ok: true, data: { open: false } }
    if (args.action === "open" && !checkAgentUrl(args.url).ok) return fail("PREVIEW_URL_REFUSED")
    const got = await this.attached(args, signal)
    if ("ok" in got) return got
    const host = got
    const settle = () => this.sleep(this.options.settleMs ?? 300, signal)
    const GUARDED = ["snapshot", "screenshot", "click", "type", "highlight", "console"]
    if (GUARDED.includes(args.action) && !(await onLoopback(host))) return fail("PREVIEW_URL_REFUSED", LEFT_LOCALHOST)

    switch (args.action) {
      case "open": {
        const target = (checkAgentUrl(args.url) as { ok: true; url: URL }).url.toString()
        const before = await host.pageInfo().catch(() => ({ url: "", title: "", ready: false }))
        if (sameDocument(before.url, target)) await host.reload(true)
        else this.registry.emitAgent({ previewId: args.chatId, kind: "open", url: target })
        if (args.wait === false) return { ok: true, data: { requested: true, url: target } }
        await this.sleep(250, signal)
        const timeout = Date.now() + (this.options.loadTimeoutMs ?? PREVIEW_OPEN_TIMEOUT_MS)
        let info = before
        let loaded = false
        while (Date.now() < timeout && !signal?.aborted) {
          info = await host.pageInfo().catch(() => info)
          if (info.ready && (sameDocument(info.url, target) || (info.url !== before.url && info.url !== "about:blank"))) {
            loaded = true
            break
          }
          await this.sleep(150, signal)
        }
        const documents = (host.entries("network", false) as { type?: string; status?: number }[]).filter((entry) => entry.type === "Document")
        const status = documents[documents.length - 1]?.status
        return {
          ok: true,
          data: {
            loaded, url: info.url, title: info.title, ...(status ? { status } : {}), errors: await this.errors(host),
            ...(loaded ? {} : { note: "The page did not finish loading in time. The window may not be showing this chat's preview; call preview_status." }),
          },
        }
      }
      case "snapshot": {
        const [snapshot, info] = await Promise.all([host.control.snapshot(), host.pageInfo()])
        return { ok: true, data: { url: info.url, title: info.title, nodes: snapshot.nodes, truncated: snapshot.truncated, tree: snapshot.lines.join("\n") } }
      }
      case "screenshot": {
        const mode = args.mode ?? "viewport"
        const clip = mode === "element" ? await host.control.box({ ref: args.ref, selector: args.selector }) : undefined
        let shot = await host.capture({ full: mode === "full", clip })
        // A very tall page as PNG can pass the executor's message cap; JPEG keeps it small.
        if (shot.data.length > MAX_INLINE_BASE64) shot = await host.capture({ full: mode === "full", clip, format: "jpeg" })
        if (shot.data.length > MAX_INLINE_BASE64 * 2) return fail("PREVIEW_FAILED", "The capture is too large; use the viewport or one element")
        const info = await host.pageInfo().catch(() => ({ url: "", title: "", ready: false }))
        return { ok: true, data: { format: shot.format, imageBase64: shot.data, url: info.url, mode } }
      }
      case "console": {
        const kind = args.kind ?? "console"
        const limit = args.limit ?? 30
        const all = host.entries(kind, args.errorsOnly === true)
        const entries = all.slice(-limit)
        return { ok: true, data: { kind, total: all.length, shown: entries.length, entries, counts: host.counts() } }
      }
      case "click": {
        await host.control.click({ ref: args.ref, selector: args.selector })
        await settle()
        const info = await host.pageInfo().catch(() => ({ url: "", title: "", ready: false }))
        if (info.url && info.url !== "about:blank" && !checkAgentUrl(info.url).ok) return fail("PREVIEW_URL_REFUSED", LEFT_LOCALHOST)
        return { ok: true, data: { clicked: true, url: info.url, title: info.title, errors: await this.errors(host) } }
      }
      case "type": {
        await host.control.type({ ref: args.ref, selector: args.selector }, args.text, args.submit === true)
        if (args.submit) await settle()
        const info = await host.pageInfo().catch(() => ({ url: "", title: "", ready: false }))
        if (info.url && info.url !== "about:blank" && !checkAgentUrl(info.url).ok) return fail("PREVIEW_URL_REFUSED", LEFT_LOCALHOST)
        return { ok: true, data: { typed: args.text.length, ...(args.submit ? { submitted: true, url: info.url } : {}), errors: await this.errors(host) } }
      }
      case "resize": {
        let next = host.currentViewport()
        if (args.preset !== undefined) next = withPreset(next, args.preset)
        else if (args.width !== undefined && args.height !== undefined) next = { ...withCustomSize(next, args.width, args.height), dpr: args.dpr ?? 1 }
        if (args.dpr !== undefined && next.preset === "custom") next = { ...next, dpr: args.dpr }
        if (args.scheme !== undefined) next = { ...next, scheme: args.scheme }
        next = normalizeViewport(next)
        await host.setViewport(next)
        this.registry.emitAgent({ previewId: args.chatId, kind: "viewport", viewport: next })
        return { ok: true, data: { viewport: { preset: next.preset, width: next.width, height: next.height, landscape: next.landscape, dpr: next.dpr, scheme: next.scheme } } }
      }
      case "highlight": {
        const ms = args.ms ?? PREVIEW_HIGHLIGHT_DEFAULT_MS
        await host.control.highlight({ ref: args.ref, selector: args.selector }, ms)
        this.registry.emitAgent({ previewId: args.chatId, kind: "highlight", label: args.label ?? null, ms })
        return { ok: true, data: { highlighted: true, ms } }
      }
      case "status": {
        const info = await host.pageInfo().catch(() => ({ url: "", title: "", ready: false }))
        const viewport = host.currentViewport()
        return { ok: true, data: { open: true, url: info.url, title: info.title, ready: info.ready, counts: host.counts(), viewport: { preset: viewport.preset, width: viewport.width, height: viewport.height, scheme: viewport.scheme } } }
      }
    }
  }
}
