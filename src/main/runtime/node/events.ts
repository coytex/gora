import { EventEmitter } from "node:events"
import type {
  EventReplay,
  ReplayableEventSink,
  SequencedRuntimeEvent,
} from "../events"

export const DEFAULT_EVENT_BUFFER_CAPACITY = 1_000

export interface NodeEventSinkOptions {
  /** Number of most recent events retained for replay. Default 1000. */
  capacity?: number
}

/**
 * Server EventSink: an EventEmitter for live subscribers plus a fixed-size
 * ring buffer of the newest events, each stamped with a monotonically
 * increasing sequence number so a client that reconnects with its last seen
 * `seq` can be replayed what it missed (or told to resync when the buffer no
 * longer reaches back that far).
 *
 * Payloads are retained by reference: publish JSON-serializable data and do
 * not mutate it afterwards. `windowId` is kept as metadata only; a headless
 * server has no windows.
 */
export function createNodeEventSink(options: NodeEventSinkOptions = {}): ReplayableEventSink {
  const capacity = options.capacity ?? DEFAULT_EVENT_BUFFER_CAPACITY
  if (!Number.isInteger(capacity) || capacity < 1) {
    throw new Error(`Event buffer capacity must be a positive integer, got ${capacity}`)
  }

  const emitter = new EventEmitter()
  emitter.setMaxListeners(0)
  const ring: Array<SequencedRuntimeEvent | undefined> = new Array(capacity)
  let nextSeq = 1
  let size = 0

  return {
    get lastSeq() {
      return nextSeq - 1
    },

    publish(channel, payload, opts) {
      const event: SequencedRuntimeEvent = {
        seq: nextSeq,
        channel,
        payload,
        at: Date.now(),
      }
      if (opts?.windowId !== undefined) event.windowId = opts.windowId
      ring[(nextSeq - 1) % capacity] = event
      nextSeq += 1
      if (size < capacity) size += 1
      // Listeners are wrapped at subscribe time, so emit never throws.
      emitter.emit("event", event)
    },

    subscribe(handler) {
      const listener = (event: SequencedRuntimeEvent) => {
        try {
          handler(event)
        } catch (error) {
          console.error(`[events] subscriber failed for "${event.channel}"`, error)
        }
      }
      emitter.on("event", listener)
      return () => {
        emitter.off("event", listener)
      }
    },

    replay(afterSeq, replayOptions): EventReplay {
      const lastSeq = nextSeq - 1
      if (afterSeq > lastSeq) {
        // Cursor from a previous incarnation: sequence numbers restarted.
        return { events: [], gap: true, lastSeq }
      }
      const oldestSeq = nextSeq - size
      const channels = replayOptions?.channels
      const events: SequencedRuntimeEvent[] = []
      for (let seq = Math.max(oldestSeq, afterSeq + 1); seq <= lastSeq; seq += 1) {
        const event = ring[(seq - 1) % capacity]
        if (!event) continue
        if (channels && !channels.includes(event.channel)) continue
        events.push(event)
      }
      return { events, gap: oldestSeq > afterSeq + 1, lastSeq }
    },
  }
}
