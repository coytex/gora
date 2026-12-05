import os from "node:os"
import { afterEach, describe, expect, it } from "vitest"
import type { Unsubscribable } from "@trpc/server/observable"
import { terminalManager } from "../../../terminal/manager"
import { attachSocket } from "../../../terminal/backpressure"
import { createHeadlessContext } from "../../index"
import { terminalRouter } from "../terminal"

const caller = (ctx = createHeadlessContext("test")) => terminalRouter.createCaller(ctx)

const open: Unsubscribable[] = []
afterEach(async () => {
  for (const sub of open.splice(0)) sub.unsubscribe()
  await terminalManager.cleanup()
})

const waitFor = async (check: () => boolean, ms = 5000) => {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > ms) throw new Error("timed out")
    await new Promise((r) => setTimeout(r, 10))
  }
}

type Observableish = { subscribe: (observer: { next: (value: unknown) => void }) => Unsubscribable }

async function subscribe(ctx: ReturnType<typeof createHeadlessContext>, paneId: string, input: string | { paneId: string; acks?: boolean } = paneId) {
  const events: Array<{ type: string; data?: string; end?: number }> = []
  const observable = (await caller(ctx).stream(input)) as unknown as Observableish
  open.push(observable.subscribe({ next: (value) => events.push(value as never) }))
  return events
}

describe("terminal.stream", () => {
  it("says «gone» when the pane has no live session (server restarted)", async () => {
    const events = await subscribe(createHeadlessContext("test"), "never-created")
    expect(events).toEqual([{ type: "gone" }])
  })

  it("stays quiet for a live session, tags output with offsets, and keeps the stream open after exit", async () => {
    const ctx = createHeadlessContext("test")
    const paneId = "live-pane"
    await caller(ctx).createOrAttach({ paneId, cwd: os.tmpdir() })
    const events = await subscribe(ctx, paneId)
    expect(events).toEqual([])
    await caller(ctx).write({ paneId, data: "echo router-marker; exit\n" })
    await waitFor(() => events.some((e) => e.type === "exit"))
    const data = events.filter((e) => e.type === "data")
    expect(data.map((e) => e.data).join("")).toContain("router-marker")
    expect(data.at(-1)!.end).toBe(data.reduce((n, e) => n + e.data!.length, 0))
    // not completed: a restart under the same pane id must reach this subscription
    await caller(ctx).createOrAttach({ paneId, cwd: os.tmpdir() })
    await caller(ctx).write({ paneId, data: "echo restarted-marker\n" })
    await waitFor(() => events.some((e) => e.data?.includes("restarted-marker")))
  })

  it("pauses the PTY while the subscriber's socket is backed up and resumes when it drains", async () => {
    const socket = { bufferedAmount: 0 }
    const ctx = attachSocket(createHeadlessContext("test"), socket)
    const paneId = "pressure-pane"
    await caller(ctx).createOrAttach({ paneId, cwd: os.tmpdir(), cols: 80, rows: 24 })
    const events = await subscribe(ctx, paneId)
    await caller(ctx).write({ paneId, data: "yes bp\n" })
    await waitFor(() => events.length > 3)

    socket.bufferedAmount = 5_000_000 // the next chunk trips the limit
    await waitFor(() => (terminalManager as unknown as { sessions: Map<string, { pauseTokens: Set<unknown> }> }).sessions.get(paneId)!.pauseTokens.size === 1)
    await new Promise((r) => setTimeout(r, 300))
    const frozen = events.length
    await new Promise((r) => setTimeout(r, 300))
    expect(events.length).toBe(frozen)

    socket.bufferedAmount = 0
    await waitFor(() => events.length > frozen + 3)
    await caller(ctx).write({ paneId, data: "\x03" })
  }, 20000)

  it("acks start with the first terminal.ack on a plain pane-id subscription: pauses the PTY while output goes unacknowledged (a backlog the socket never shows), resumes on acks", async () => {
    const ctx = createHeadlessContext("test") // no socket: only the acknowledgements can brake
    const paneId = "ack-pane"
    await caller(ctx).createOrAttach({ paneId, cwd: os.tmpdir(), cols: 80, rows: 24 })
    const events = await subscribe(ctx, paneId)
    await caller(ctx).ack({ paneId, end: 0 })
    const sessions = () => (terminalManager as unknown as { sessions: Map<string, { pauseTokens: Set<unknown> }> }).sessions
    await caller(ctx).write({ paneId, data: "yes ack-line\n" })

    await waitFor(() => sessions().get(paneId)!.pauseTokens.size === 1)
    const lastEnd = () => events.filter((e) => e.type === "data").at(-1)!.end!
    await new Promise((r) => setTimeout(r, 200))
    const frozenAt = lastEnd()
    // bounded: the pause came after about the window, not after megabytes
    expect(frozenAt).toBeLessThan(2_000_000)
    await new Promise((r) => setTimeout(r, 300))
    expect(lastEnd()).toBe(frozenAt)

    // acknowledging what arrived lets it run again, and Ctrl+C still gets through meanwhile
    await caller(ctx).ack({ paneId, end: frozenAt })
    await waitFor(() => lastEnd() > frozenAt)
    await caller(ctx).write({ paneId, data: "\x03" })
    await caller(ctx).ack({ paneId, end: lastEnd() })
    await caller(ctx).write({ paneId, data: "\recho ack-interrupted\n" })
    const ackAll = setInterval(() => void caller(ctx).ack({ paneId, end: lastEnd() }), 20)
    try {
      await waitFor(() => events.some((e) => e.data?.includes("ack-interrupted")), 8000)
    } finally {
      clearInterval(ackAll)
    }
  }, 20000)

  it("without acks a plain pane id is never paused by unacknowledged output", async () => {
    const ctx = createHeadlessContext("test")
    const paneId = "noack-pane"
    await caller(ctx).createOrAttach({ paneId, cwd: os.tmpdir(), cols: 80, rows: 24 })
    const events = await subscribe(ctx, paneId)
    await caller(ctx).write({ paneId, data: "yes noack-line\n" })
    await new Promise((r) => setTimeout(r, 500))
    const sessions = (terminalManager as unknown as { sessions: Map<string, { pauseTokens: Set<unknown> }> }).sessions
    expect(sessions.get(paneId)!.pauseTokens.size).toBe(0)
    expect(events.filter((e) => e.type === "data").at(-1)!.end!).toBeGreaterThan(1_000_000)
    await caller(ctx).write({ paneId, data: "\x03" })
  })

  it("an ack counts only for the subscription of the connection that sent it", async () => {
    const socketA = { bufferedAmount: 0 }
    const socketB = { bufferedAmount: 0 }
    const ctxA = attachSocket(createHeadlessContext("test"), socketA)
    const ctxB = attachSocket(createHeadlessContext("test"), socketB)
    const paneId = "two-devices"
    await caller(ctxA).createOrAttach({ paneId, cwd: os.tmpdir(), cols: 80, rows: 24 })
    const eventsA = await subscribe(ctxA, paneId)
    const eventsB = await subscribe(ctxB, paneId)
    await caller(ctxA).ack({ paneId, end: 0 })
    await caller(ctxB).ack({ paneId, end: 0 })
    const tokens = () => (terminalManager as unknown as { sessions: Map<string, { pauseTokens: Set<unknown> }> }).sessions.get(paneId)!.pauseTokens.size
    await caller(ctxA).write({ paneId, data: "yes two\n" })
    await waitFor(() => tokens() === 2)
    const endB = eventsB.filter((e) => e.type === "data").at(-1)!.end!
    // B acknowledges everything it got: its own brake lets go, A's stays on and the shell stays paused
    await caller(ctxB).ack({ paneId, end: endB })
    await waitFor(() => tokens() === 1)
    await new Promise((r) => setTimeout(r, 300))
    expect(tokens()).toBe(1)
    const frozen = eventsA.length
    await new Promise((r) => setTimeout(r, 200))
    expect(eventsA.length).toBe(frozen)
    // a caller without a socket (plain HTTP) cannot release A either
    await caller(createHeadlessContext("test")).ack({ paneId, end: eventsA.filter((e) => e.type === "data").at(-1)!.end! })
    await new Promise((r) => setTimeout(r, 200))
    expect(tokens()).toBe(1)
    await caller(ctxA).write({ paneId, data: "\x03" })
  }, 20000)
})
