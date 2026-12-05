import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createNodeEventSink } from "../node/events"
import { createTestRuntime } from "../testing"
import type { RuntimeEvent } from "../events"

interface FakeWindow {
  id: number
  destroyed: boolean
  contentsDestroyed: boolean
  sent: Array<unknown[]>
  failWith?: Error
  isDestroyed(): boolean
  webContents: {
    isDestroyed(): boolean
    send(...args: unknown[]): void
  }
}

const electronState = vi.hoisted(() => ({
  windows: [] as unknown[],
}))

vi.mock("electron", () => ({
  BrowserWindow: {
    getAllWindows: () => [...electronState.windows],
    fromId: (id: number) =>
      (electronState.windows as Array<{ id: number }>).find((w) => w.id === id) ?? null,
  },
}))

function fakeWindow(id: number, overrides: Partial<FakeWindow> = {}): FakeWindow {
  const window: FakeWindow = {
    id,
    destroyed: false,
    contentsDestroyed: false,
    sent: [],
    isDestroyed: () => window.destroyed,
    webContents: {
      isDestroyed: () => window.contentsDestroyed,
      send: (...args: unknown[]) => {
        if (window.failWith) throw window.failWith
        window.sent.push(args)
      },
    },
    ...overrides,
  }
  return window
}

describe("node event sink (EventEmitter + ring buffer)", () => {
  it("fans out in publish order with increasing sequence numbers", () => {
    const sink = createNodeEventSink()
    const seen: Array<{ seq: number; channel: string; payload: unknown }> = []
    sink.subscribe((e) => seen.push({ seq: e.seq, channel: e.channel, payload: e.payload }))
    sink.publish("life:changed", { domain: "notes" })
    sink.publish("file-changed", { filePath: "/a" })
    expect(seen).toEqual([
      { seq: 1, channel: "life:changed", payload: { domain: "notes" } },
      { seq: 2, channel: "file-changed", payload: { filePath: "/a" } },
    ])
    expect(sink.lastSeq).toBe(2)
  })

  it("stamps time and keeps windowId only when provided", () => {
    const sink = createNodeEventSink()
    const events: RuntimeEvent[] = []
    sink.subscribe((e) => events.push(e))
    const before = Date.now()
    sink.publish("a", 1)
    sink.publish("b", 2, { windowId: 7 })
    sink.publish("c", 3, { windowId: null })
    expect(events[0].at).toBeGreaterThanOrEqual(before)
    expect("windowId" in events[0]).toBe(false)
    expect(events[1].windowId).toBe(7)
    expect(events[2].windowId).toBeNull()
  })

  it("stops delivering after unsubscribe and isolates failing subscribers", () => {
    const sink = createNodeEventSink()
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const good: string[] = []
    sink.subscribe(() => {
      throw new Error("boom")
    })
    const off = sink.subscribe((e) => good.push(e.channel))
    expect(() => sink.publish("one", null)).not.toThrow()
    off()
    sink.publish("two", null)
    expect(good).toEqual(["one"])
    expect(errors).toHaveBeenCalled()
    errors.mockRestore()
  })

  it("replays exactly the events after a cursor", () => {
    const sink = createNodeEventSink({ capacity: 10 })
    for (let i = 1; i <= 5; i += 1) sink.publish("tick", i)
    const replay = sink.replay(2)
    expect(replay.gap).toBe(false)
    expect(replay.lastSeq).toBe(5)
    expect(replay.events.map((e) => [e.seq, e.payload])).toEqual([[3, 3], [4, 4], [5, 5]])
    expect(sink.replay(5).events).toEqual([])
    expect(sink.replay(0).events).toHaveLength(5)
  })

  it("bounds memory: the oldest events are evicted and the gap is reported", () => {
    const sink = createNodeEventSink({ capacity: 4 })
    for (let i = 1; i <= 10; i += 1) sink.publish("tick", i)
    // Retained: seq 7..10.
    const all = sink.replay(0)
    expect(all.events.map((e) => e.seq)).toEqual([7, 8, 9, 10])
    expect(all.gap).toBe(true)
    // A cursor at the eviction boundary has missed nothing.
    const boundary = sink.replay(6)
    expect(boundary.events.map((e) => e.seq)).toEqual([7, 8, 9, 10])
    expect(boundary.gap).toBe(false)
    // One step further back lost event 6.
    expect(sink.replay(5).gap).toBe(true)
    expect(sink.replay(8).events.map((e) => e.seq)).toEqual([9, 10])
  })

  it("reports a gap for a cursor from a previous incarnation", () => {
    const sink = createNodeEventSink()
    sink.publish("tick", 1)
    const replay = sink.replay(99)
    expect(replay).toEqual({ events: [], gap: true, lastSeq: 1 })
  })

  it("has nothing to replay and no gap before the first event", () => {
    const sink = createNodeEventSink()
    expect(sink.replay(0)).toEqual({ events: [], gap: false, lastSeq: 0 })
  })

  it("filters a replay by channel without changing sequence numbers", () => {
    const sink = createNodeEventSink()
    sink.publish("a", 1)
    sink.publish("b", 2)
    sink.publish("a", 3)
    const replay = sink.replay(0, { channels: ["a"] })
    expect(replay.events.map((e) => [e.seq, e.payload])).toEqual([[1, 1], [3, 3]])
  })

  it("rejects an invalid capacity", () => {
    expect(() => createNodeEventSink({ capacity: 0 })).toThrow(/positive integer/)
    expect(() => createNodeEventSink({ capacity: 1.5 })).toThrow(/positive integer/)
  })

  it("is what createTestRuntime installs, so tests can assert publications", () => {
    const runtime = createTestRuntime()
    const seen: string[] = []
    runtime.events.subscribe((e) => seen.push(e.channel))
    runtime.events.publish("workspace:changed", { action: "created" })
    expect(seen).toEqual(["workspace:changed"])
  })
})

describe("electron event sink (webContents.send)", () => {
  async function sink() {
    const { createElectronEventSink } = await import("../electron/events")
    return createElectronEventSink()
  }

  beforeEach(() => {
    electronState.windows = []
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("sends to every live window with the same channel and payload", async () => {
    const a = fakeWindow(1)
    const b = fakeWindow(2)
    electronState.windows = [a, b]
    ;(await sink()).publish("life:changed", { domain: "diary" })
    expect(a.sent).toEqual([["life:changed", { domain: "diary" }]])
    expect(b.sent).toEqual([["life:changed", { domain: "diary" }]])
  })

  it("skips destroyed windows and windows whose webContents is gone", async () => {
    const live = fakeWindow(1)
    const destroyed = fakeWindow(2, { destroyed: true })
    const noContents = fakeWindow(3, { contentsDestroyed: true })
    electronState.windows = [destroyed, noContents, live]
    ;(await sink()).publish("file-changed", { filePath: "/x" })
    expect(live.sent).toHaveLength(1)
    expect(destroyed.sent).toHaveLength(0)
    expect(noContents.sent).toHaveLength(0)
  })

  it("sends an undefined payload with no argument, like the old control-plane push", async () => {
    const a = fakeWindow(1)
    electronState.windows = [a]
    ;(await sink()).publish("control:state-changed", undefined)
    expect(a.sent).toEqual([["control:state-changed"]])
  })

  it("targets one window when windowId is given", async () => {
    const a = fakeWindow(1)
    const b = fakeWindow(2)
    electronState.windows = [a, b]
    ;(await sink()).publish("git:status-changed", { worktreePath: "/w" }, { windowId: 2 })
    expect(a.sent).toHaveLength(0)
    expect(b.sent).toEqual([["git:status-changed", { worktreePath: "/w" }]])
  })

  it("falls back to every window when the target is gone or destroyed", async () => {
    const a = fakeWindow(1)
    const b = fakeWindow(2, { destroyed: true })
    electronState.windows = [a, b]
    const instance = await sink()
    instance.publish("worktree:setup-failed", { chatId: "c" }, { windowId: 2 })
    instance.publish("worktree:setup-failed", { chatId: "d" }, { windowId: 99 })
    expect(a.sent).toEqual([
      ["worktree:setup-failed", { chatId: "c" }],
      ["worktree:setup-failed", { chatId: "d" }],
    ])
    expect(b.sent).toHaveLength(0)
  })

  it("broadcasts for windowId null", async () => {
    const a = fakeWindow(1)
    const b = fakeWindow(2)
    electronState.windows = [a, b]
    ;(await sink()).publish("x", 1, { windowId: null })
    expect(a.sent).toHaveLength(1)
    expect(b.sent).toHaveLength(1)
  })

  it("a failing window never blocks the others or throws into the publisher", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const bad = fakeWindow(1, { failWith: new Error("Render frame was disposed") })
    const good = fakeWindow(2)
    electronState.windows = [bad, good]
    const instance = await sink()
    expect(() => instance.publish("x", 1)).not.toThrow()
    instance.publish("y", 2)
    expect(good.sent.map((args) => args[0])).toEqual(["x", "y"])
    expect(errors).toHaveBeenCalled()
  })

  it("also fans out in-process and supports unsubscribe", async () => {
    electronState.windows = [fakeWindow(1)]
    const instance = await sink()
    const seen: RuntimeEvent[] = []
    const off = instance.subscribe((e) => seen.push(e))
    instance.publish("a", { n: 1 }, { windowId: 1 })
    off()
    instance.publish("b", { n: 2 })
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ channel: "a", payload: { n: 1 }, windowId: 1 })
  })
})
