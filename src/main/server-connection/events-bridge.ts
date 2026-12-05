/**
 * Server → renderer event bridge (server-runtime slice S9, plan §6.2).
 *
 * Subscribes to the server's `runtime.events` and republishes every event on
 * the desktop's own EventSink (Electron: `webContents.send` to every window),
 * so the renderer's existing `desktopApi.on*` listeners ("life:changed",
 * "file-changed", "git:status-changed", "workspace:changed",
 * "worktree:setup-failed", boards channels…) keep working unchanged.
 *
 * Sequence handling: the first replay after attaching is only used to learn
 * the server's current sequence (events from before this desktop connected are
 * not re-fired). After a reconnect, missed events are republished; when the
 * server evicted some of them, or restarted (sequence numbers began again),
 * a `runtime:events-resync` event tells the renderer to refetch.
 *
 * Detaching only unsubscribes the viewer. It never calls any mutation, so a
 * server-owned run is never cancelled by a target change.
 */
import type { EventSink, SequencedRuntimeEvent } from "../runtime/events"
import type { ServerClient } from "./client"

export const EVENTS_RESYNC_CHANNEL = "runtime:events-resync"
const RESUBSCRIBE_INITIAL_MS = 2_000
const RESUBSCRIBE_MAX_MS = 60_000

/** Wire shape of `runtime.events` messages (src/server/runtime-router.ts). */
type RuntimeEventsMessage =
  | { type: "replay"; events: SequencedRuntimeEvent[]; gap: boolean; lastSeq: number }
  | { type: "event"; event: SequencedRuntimeEvent }

export interface EventsBridgeOptions {
  client: Pick<ServerClient, "subscription">
  /** The desktop's sink (`getRuntime().events`). */
  sink: Pick<EventSink, "publish">
  /** Restrict to these channels (default: everything). */
  channels?: string[]
  log?: (message: string) => void
}

export class EventsBridge {
  private readonly client: Pick<ServerClient, "subscription">
  private readonly sink: Pick<EventSink, "publish">
  private readonly channels: string[] | undefined
  private readonly log: (message: string) => void
  private subscription: { unsubscribe(): void } | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private retries = 0
  private attached = false
  private primed = false
  private lastSeq = 0
  private published = 0

  constructor(options: EventsBridgeOptions) {
    this.client = options.client
    this.sink = options.sink
    this.channels = options.channels
    this.log = options.log ?? ((message) => console.log(message))
  }

  isAttached(): boolean {
    return this.attached
  }

  /** Last server sequence number seen (0 before the first replay). */
  getLastSeq(): number {
    return this.lastSeq
  }

  /** Events republished on the desktop sink so far. */
  getPublishedCount(): number {
    return this.published
  }

  attach(): void {
    if (this.attached) return
    this.attached = true
    this.subscribe()
  }

  /** Stop viewing. Never cancels anything on the server. */
  detach(): void {
    this.attached = false
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    const current = this.subscription
    this.subscription = null
    current?.unsubscribe()
  }

  private subscribe(): void {
    if (!this.attached) return
    const input: { afterSeq: number; channels?: string[] } = { afterSeq: this.lastSeq }
    if (this.channels) input.channels = this.channels
    this.subscription = this.client.subscription("runtime.events", input, {
      onStarted: () => {
        this.retries = 0
      },
      onData: (value) => this.handleMessage(value as RuntimeEventsMessage),
      onError: (error) => {
        if (!this.attached) return
        this.subscription = null
        const delay = Math.min(RESUBSCRIBE_INITIAL_MS * 2 ** this.retries, RESUBSCRIBE_MAX_MS)
        this.retries += 1
        this.log(
          `[server-connection] runtime.events subscription failed (${
            error instanceof Error ? error.message : String(error)
          }); retrying in ${delay}ms`,
        )
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null
          this.subscribe()
        }, delay)
      },
      onComplete: () => {
        if (!this.attached) return
        this.subscription = null
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null
          this.subscribe()
        }, RESUBSCRIBE_INITIAL_MS)
      },
    })
  }

  private handleMessage(message: RuntimeEventsMessage): void {
    if (!message || typeof message !== "object") return
    if (message.type === "replay") {
      if (!this.primed) {
        // First contact: adopt the server's cursor, do not re-fire history.
        this.primed = true
        this.lastSeq = message.lastSeq
        return
      }
      if (message.lastSeq < this.lastSeq) {
        // The server restarted; its sequence began again.
        this.lastSeq = message.lastSeq
        this.publishResync("server-restarted")
        return
      }
      const first = message.events[0]
      if (message.gap || (first && first.seq > this.lastSeq + 1)) this.publishResync("gap")
      for (const event of message.events) this.publishEvent(event)
      if (message.lastSeq > this.lastSeq) this.lastSeq = message.lastSeq
      return
    }
    if (message.type === "event") {
      const { event } = message
      if (event.seq <= this.lastSeq) return
      if (this.primed && event.seq > this.lastSeq + 1) this.publishResync("gap")
      this.publishEvent(event)
    }
  }

  private publishEvent(event: SequencedRuntimeEvent): void {
    if (event.seq <= this.lastSeq) return
    this.lastSeq = event.seq
    if (this.channels && !this.channels.includes(event.channel)) return
    // `windowId` addresses a window of the server process; meaningless here.
    this.sink.publish(event.channel, event.payload)
    this.published += 1
  }

  private publishResync(reason: "gap" | "server-restarted"): void {
    this.sink.publish(EVENTS_RESYNC_CHANNEL, { reason, at: Date.now() })
  }
}
