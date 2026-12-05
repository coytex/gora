/**
 * Server → renderer events bridge (server-runtime slice S9): republishes
 * `runtime.events` on the desktop sink, dedupes by sequence, flags gaps and
 * server restarts, resubscribes after errors, and detaching never sends
 * anything to the server. Plain vitest.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { SequencedRuntimeEvent } from "../../runtime/events"
import type { SubscriptionObserver } from "../client"
import { EVENTS_RESYNC_CHANNEL, EventsBridge } from "../events-bridge"

interface FakeSubscriptionClient {
  calls: Array<{ kind: string; path: string; input: unknown }>
  observers: SubscriptionObserver[]
  unsubscribed: number
  subscription(path: string, input: unknown, observer: SubscriptionObserver): { unsubscribe(): void }
}

function fakeClient(): FakeSubscriptionClient {
  const client: FakeSubscriptionClient = {
    calls: [],
    observers: [],
    unsubscribed: 0,
    subscription(path, input, observer) {
      client.calls.push({ kind: "subscription", path, input })
      client.observers.push(observer)
      // Tests call observer.onStarted() themselves when the server acks.
      return {
        unsubscribe: () => {
          client.unsubscribed += 1
        },
      }
    },
  }
  return client
}

function fakeSink() {
  const published: Array<{ channel: string; payload: unknown }> = []
  return {
    published,
    publish(channel: string, payload: unknown) {
      published.push({ channel, payload })
    },
  }
}

const ev = (seq: number, channel = "life:changed", payload: unknown = { seq }): SequencedRuntimeEvent => ({
  seq,
  channel,
  payload,
  at: 1_000 + seq,
  windowId: 7,
})

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe("EventsBridge", () => {
  it("subscribes to runtime.events, adopts the cursor from the first replay and republishes live events", () => {
    const client = fakeClient()
    const sink = fakeSink()
    const bridge = new EventsBridge({ client, sink, log: () => {} })
    bridge.attach()
    expect(client.calls).toEqual([{ kind: "subscription", path: "runtime.events", input: { afterSeq: 0 } }])

    const observer = client.observers[0]!
    observer.onStarted?.()
    observer.onData({ type: "replay", events: [ev(1), ev(2), ev(3)], gap: false, lastSeq: 3 })
    expect(sink.published).toEqual([]) // history from before we connected is not re-fired
    expect(bridge.getLastSeq()).toBe(3)

    observer.onData({ type: "event", event: ev(4, "git:status-changed", { worktree: "/w" }) })
    observer.onData({ type: "event", event: ev(5) })
    observer.onData({ type: "event", event: ev(5) }) // duplicate
    observer.onData({ type: "event", event: ev(2) }) // stale
    expect(sink.published).toEqual([
      { channel: "git:status-changed", payload: { worktree: "/w" } },
      { channel: "life:changed", payload: { seq: 5 } },
    ])
    expect(bridge.getLastSeq()).toBe(5)
    expect(bridge.getPublishedCount()).toBe(2)
  })

  it("flags a gap in the live stream and after a reconnect replay", () => {
    const client = fakeClient()
    const sink = fakeSink()
    const bridge = new EventsBridge({ client, sink, log: () => {} })
    bridge.attach()
    const observer = client.observers[0]!
    observer.onData({ type: "replay", events: [], gap: false, lastSeq: 10 })

    observer.onData({ type: "event", event: ev(13) })
    expect(sink.published.map((p) => p.channel)).toEqual([EVENTS_RESYNC_CHANNEL, "life:changed"])
    expect(sink.published[0]!.payload).toMatchObject({ reason: "gap" })

    // The transport reconnected and resent the original subscription; the
    // server replays what it still has (14 was evicted → gap).
    sink.published.length = 0
    observer.onData({ type: "replay", events: [ev(15), ev(16)], gap: true, lastSeq: 16 })
    expect(sink.published.map((p) => p.channel)).toEqual([EVENTS_RESYNC_CHANNEL, "life:changed", "life:changed"])
    expect(bridge.getLastSeq()).toBe(16)

    // A complete replay after a reconnect is republished without a resync.
    sink.published.length = 0
    observer.onData({ type: "replay", events: [ev(17)], gap: false, lastSeq: 17 })
    expect(sink.published).toEqual([{ channel: "life:changed", payload: { seq: 17 } }])
  })

  it("detects a server restart (sequence numbers began again)", () => {
    const client = fakeClient()
    const sink = fakeSink()
    const bridge = new EventsBridge({ client, sink, log: () => {} })
    bridge.attach()
    const observer = client.observers[0]!
    observer.onData({ type: "replay", events: [], gap: false, lastSeq: 500 })
    observer.onData({ type: "replay", events: [ev(1), ev(2)], gap: false, lastSeq: 2 })
    expect(sink.published).toEqual([{ channel: EVENTS_RESYNC_CHANNEL, payload: expect.objectContaining({ reason: "server-restarted" }) }])
    expect(bridge.getLastSeq()).toBe(2)
    observer.onData({ type: "event", event: ev(3) })
    expect(sink.published).toHaveLength(2)
  })

  it("resubscribes after an error with backoff, from the last seen sequence", () => {
    const client = fakeClient()
    const sink = fakeSink()
    const bridge = new EventsBridge({ client, sink, log: () => {} })
    bridge.attach()
    client.observers[0]!.onData({ type: "replay", events: [], gap: false, lastSeq: 42 })
    client.observers[0]!.onError(new Error("device revoked"))
    expect(client.calls).toHaveLength(1)
    vi.advanceTimersByTime(1_999)
    expect(client.calls).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(client.calls).toHaveLength(2)
    expect(client.calls[1]!.input).toEqual({ afterSeq: 42 })
    // Second failure (never acknowledged) doubles the delay.
    client.observers[1]!.onError(new Error("still revoked"))
    vi.advanceTimersByTime(3_999)
    expect(client.calls).toHaveLength(2)
    vi.advanceTimersByTime(1)
    expect(client.calls).toHaveLength(3)
    // An acknowledged subscription resets the backoff to the initial delay.
    client.observers[2]!.onStarted?.()
    client.observers[2]!.onError(new Error("dropped"))
    vi.advanceTimersByTime(2_000)
    expect(client.calls).toHaveLength(4)
    expect(sink.published).toEqual([])
  })

  it("detach() only unsubscribes the viewer and never sends anything else", () => {
    const client = fakeClient()
    const sink = fakeSink()
    const bridge = new EventsBridge({ client, sink, log: () => {} })
    bridge.attach()
    bridge.attach() // idempotent
    expect(client.calls).toHaveLength(1)
    client.observers[0]!.onError(new Error("drop"))
    bridge.detach()
    vi.advanceTimersByTime(600_000)
    expect(client.unsubscribed).toBe(0) // the errored subscription was already gone
    expect(client.calls).toHaveLength(1) // the pending resubscribe was cancelled
    expect(bridge.isAttached()).toBe(false)

    bridge.attach()
    expect(client.calls).toHaveLength(2)
    bridge.detach()
    expect(client.unsubscribed).toBe(1)
    expect(client.calls.every((call) => call.kind === "subscription" && call.path === "runtime.events")).toBe(true)
  })

  it("restricts to the requested channels", () => {
    const client = fakeClient()
    const sink = fakeSink()
    const bridge = new EventsBridge({ client, sink, channels: ["life:changed"], log: () => {} })
    bridge.attach()
    expect(client.calls[0]!.input).toEqual({ afterSeq: 0, channels: ["life:changed"] })
    const observer = client.observers[0]!
    observer.onData({ type: "replay", events: [], gap: false, lastSeq: 0 })
    observer.onData({ type: "event", event: ev(1, "file-changed") })
    observer.onData({ type: "event", event: ev(2, "life:changed") })
    expect(sink.published).toEqual([{ channel: "life:changed", payload: { seq: 2 } }])
    expect(bridge.getLastSeq()).toBe(2)
  })
})
