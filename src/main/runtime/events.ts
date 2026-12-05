/**
 * Event publishing contract (server-runtime slice S3).
 *
 * Shared domain code must not touch `BrowserWindow`/`webContents` to tell the
 * UI that something changed. It publishes on the installed runtime's sink
 * (`getRuntime().events`) and each runtime decides what that means:
 *  - Electron: `webContents.send` to every window, or to one window
 *    (see `./electron/events.ts`).
 *  - Node server: in-process fan-out plus a bounded, sequenced ring buffer
 *    that a later transport can replay to reconnecting clients
 *    (see `./node/events.ts`).
 *
 * Channel names are the existing IPC names kept verbatim: "life:changed",
 * "file-changed", "git:status-changed", "workspace:changed",
 * "worktree:setup-failed", "boards:changed", "control:state-changed",
 * "mcp-auth-completed" (plus new channels from later slices).
 */
export interface RuntimeEvent<T = unknown> {
  channel: string
  payload: T
  /** Epoch milliseconds at publication. */
  at: number
  /** Target Electron window id when the publisher addressed one window. */
  windowId?: number | null
}

export interface EventSink {
  /**
   * Publish an event. `windowId` addresses one Electron window; if that window
   * no longer exists the event goes to every window (workspace creation's
   * established behavior). Without `windowId` it goes to every window.
   * Delivery failures never throw into the publisher.
   */
  publish<T>(channel: string, payload: T, opts?: { windowId?: number | null }): void
  /** In-process fan-out. Returns the unsubscribe function. */
  subscribe(handler: (event: RuntimeEvent) => void): () => void
}

/** An event retained by a replayable sink; `seq` starts at 1 and only grows. */
export interface SequencedRuntimeEvent<T = unknown> extends RuntimeEvent<T> {
  seq: number
}

export interface EventReplay {
  /** Retained events with `seq > afterSeq`, oldest first. */
  events: SequencedRuntimeEvent[]
  /**
   * True when events between `afterSeq` and the oldest retained one were
   * evicted, or `afterSeq` is ahead of this sink (the server restarted and
   * sequence numbers began again). The client must resync instead of trusting
   * the replay to be complete.
   */
  gap: boolean
  /** Sequence number of the newest published event (0 if none yet). */
  lastSeq: number
}

/** Sink that keeps recent events so a reconnecting client can catch up. */
export interface ReplayableEventSink extends EventSink {
  readonly lastSeq: number
  subscribe(handler: (event: SequencedRuntimeEvent) => void): () => void
  replay(afterSeq: number, opts?: { channels?: readonly string[] }): EventReplay
}
