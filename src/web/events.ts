/**
 * Server events for the browser. On the Mac the main process subscribes to `runtime.events` and re-emits every event on
 * an IPC channel the preload maps to `desktopApi.on*`. A browser has no main process, so it runs the very same bridge
 * (src/main/server-connection/events-bridge.ts: replay by sequence number, gap / restart → `runtime:events-resync`)
 * and publishes into an EventHub that the desktopApi shim reads.
 */
import { EventsBridge } from "../main/server-connection/events-bridge"

export type EventListener = (payload: any) => void

export class EventHub {
  private readonly listeners = new Map<string, Set<EventListener>>()

  on(channel: string, listener: EventListener): () => void {
    let set = this.listeners.get(channel)
    if (!set) this.listeners.set(channel, (set = new Set()))
    set.add(listener)
    return () => {
      set.delete(listener)
    }
  }

  publish(channel: string, payload: unknown): void {
    for (const listener of [...(this.listeners.get(channel) ?? [])]) {
      try {
        listener(payload)
      } catch (error) {
        console.error(`[web-events] listener of ${channel} failed:`, error)
      }
    }
  }

  count(channel: string): number {
    return this.listeners.get(channel)?.size ?? 0
  }
}

/** The part of the renderer's untyped tRPC client the bridge needs. */
export interface EventsClient {
  subscription(
    path: string,
    input: unknown,
    callbacks: {
      onStarted?: () => void
      onData: (value: unknown) => void
      onError: (error: unknown) => void
      onComplete: () => void
    },
  ): { unsubscribe(): void }
}

export function startWebEvents(client: EventsClient, hub: EventHub, log?: (message: string) => void): EventsBridge {
  const bridge = new EventsBridge({
    client: client as never,
    sink: { publish: (channel, payload) => hub.publish(channel, payload) },
    log: log ?? ((message) => console.warn(message)),
  })
  bridge.attach()
  return bridge
}
