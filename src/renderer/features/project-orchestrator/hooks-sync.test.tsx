// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mock = vi.hoisted(() => {
  const spies = new Map<string, ReturnType<typeof vi.fn>>()
  const node = (path: string): any =>
    new Proxy(() => {}, {
      get: (_t, key: string) => (key === "invalidate" ? (spies.get(path) ?? spies.set(path, vi.fn(async () => {})).get(path)!) : node(path ? `${path}.${key}` : key)),
    })
  return {
    spies,
    utils: node(""),
    state: { status: "connecting" as string, onData: null as null | ((event: any) => void) },
  }
})

vi.mock("../../lib/trpc", () => ({
  trpc: {
    useUtils: () => mock.utils,
    projectOrchestrator: {
      onEvent: {
        useSubscription: (_i: unknown, opts: { onData: (event: any) => void }) => {
          mock.state.onData = opts.onData
          return { status: mock.state.status }
        },
      },
    },
  },
  trpcClient: {},
}))
vi.mock("../agents/lib/transcript-store", () => ({ noteFullTranscript: vi.fn() }))
vi.mock("./headless-mirror", () => ({ createTranscriptMirror: vi.fn() }))

import { EVENT_INVALIDATE_DEBOUNCE_MS, useProjectOrchestratorEvents } from "./hooks"

function Probe() { useProjectOrchestratorEvents(); return null }
let root: Root
let host: HTMLDivElement
const summary = () => mock.spies.get("projectOrchestrator.tasksSummary")!

beforeEach(async () => {
  vi.useFakeTimers()
  mock.spies.clear()
  mock.state.status = "connecting"
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(<Probe />))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe("the task list follows tasks-changed events (behaviour, mocked event bus)", () => {
  it("two tasks created back to back refresh the summary once per chat within one debounce window", () => {
    act(() => {
      mock.state.onData!({ type: "tasks-changed", orchestratorChatId: "chat-a" })
      mock.state.onData!({ type: "tasks-changed", orchestratorChatId: "chat-b" })
      mock.state.onData!({ type: "tasks-changed", orchestratorChatId: "chat-a" })
    })
    expect(summary()).toBeUndefined()
    act(() => { vi.advanceTimersByTime(EVENT_INVALIDATE_DEBOUNCE_MS) })
    expect(summary().mock.calls).toEqual([[{ chatId: "chat-a" }], [{ chatId: "chat-b" }]])
  })

  it("a reconnect refetches every summary because events were missed while it was down", async () => {
    mock.state.status = "pending"
    await act(async () => root.render(<Probe />))
    expect(summary().mock.calls).toEqual([[]])
  })

  it("remounting the subscriber (list unmounted, then back) still delivers the next event", async () => {
    act(() => root.unmount())
    root = createRoot(host)
    await act(async () => root.render(<Probe />))
    act(() => { mock.state.onData!({ type: "tasks-changed", orchestratorChatId: "chat-c" }); vi.advanceTimersByTime(EVENT_INVALIDATE_DEBOUNCE_MS) })
    expect(summary().mock.calls).toContainEqual([{ chatId: "chat-c" }])
  })
})
