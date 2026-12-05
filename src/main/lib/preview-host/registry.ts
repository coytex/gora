/**
 * The previews attached in this main process, by preview id (one per chat). The renderer attaches a preview
 * once its <webview> is ready (`getWebContentsId()`), and only guests that passed the will-attach-webview
 * guard (./guard.ts) are accepted. All host events are forwarded on one emitter so a subscription can start
 * before or after the attach.
 */
import { EventEmitter } from "node:events"
import { isApprovedGuest } from "./guard"
import { PreviewHost, type GuestWebContents, type PreviewHostEvents } from "./host"
import type { AgentPreviewEvent } from "../preview-tools/desktop-driver"

export interface HostEvent {
  previewId: string
  type: keyof PreviewHostEvents
  payload: unknown
}

export interface AttachInput {
  previewId: string
  webContentsId: number
  proxyOrigin?: string | null
  port?: number | null
}

const FORWARDED: (keyof PreviewHostEvents)[] = ["counts", "console-batch", "network-batch", "crash", "detached", "hotkey"]

export class PreviewRegistry {
  private readonly hosts = new Map<string, PreviewHost>()
  readonly events = new EventEmitter()
  /** What an agent asks of the window (open the tab, navigate, show a viewport, flash a label): the renderer subscribes. */
  readonly agentEvents = new EventEmitter()

  constructor(
    private readonly resolve: (id: number) => GuestWebContents | null,
    private readonly isMac: boolean,
  ) {
    this.events.setMaxListeners(50)
    this.agentEvents.setMaxListeners(50)
  }

  emitAgent(event: AgentPreviewEvent): void {
    this.agentEvents.emit("event", event)
  }

  async attach(input: AttachInput): Promise<{ debugger: boolean }> {
    if (!isApprovedGuest(input.webContentsId)) throw new Error("not a preview webview")
    const wc = this.resolve(input.webContentsId)
    if (!wc || wc.isDestroyed()) throw new Error("preview webview is gone")
    this.detach(input.previewId)
    const host = new PreviewHost(input.previewId, wc, this.isMac)
    host.setProxy(input.proxyOrigin ?? null, input.port ?? null)
    for (const type of FORWARDED) host.on(type, (payload: unknown) => this.events.emit("event", { previewId: input.previewId, type, payload } satisfies HostEvent))
    this.hosts.set(input.previewId, host)
    wc.once("destroyed", () => {
      if (this.hosts.get(input.previewId) === host) this.hosts.delete(input.previewId)
      host.dispose()
    })
    const attached = await host.start()
    return { debugger: attached }
  }

  detach(previewId: string): void {
    const host = this.hosts.get(previewId)
    if (!host) return
    this.hosts.delete(previewId)
    host.dispose()
  }

  get(previewId: string): PreviewHost {
    const host = this.hosts.get(previewId)
    if (!host) throw new Error("preview is not attached")
    return host
  }

  has(previewId: string): boolean {
    return this.hosts.has(previewId)
  }

  disposeAll(): void {
    for (const id of [...this.hosts.keys()]) this.detach(id)
  }
}
