import { QueryClient } from "@tanstack/react-query"
import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  client: null as unknown as QueryClient,
  live: [] as Array<[string, string]>,
  getMeta: vi.fn(),
}))
vi.mock("../../../../contexts/TRPCProvider", () => ({ getQueryClient: () => h.client }))
vi.mock("../../../../lib/trpc", () => ({ trpc: { chats: { get: { _def: () => ({ path: ["chats", "get"] }) } } }, trpcClient: { chats: { getMeta: { query: h.getMeta } } } }))
vi.mock("../../stores/sub-chat-store", () => ({ useAgentSubChatStore: Object.assign(() => null, { getState: () => ({ chatId: null, openSubChatIds: [] }) }) }))
vi.mock("../../stores/agent-chat-store", () => ({
  agentChatStore: { keys: () => h.live.map(([id]) => id), getParentChatId: (id: string) => h.live.find(([s]) => s === id)?.[1] },
}))
vi.mock("@trpc/react-query", () => ({ getQueryKey: (proc: { _def: () => { path: string[] } }, input: unknown) => [proc._def().path, ...(input ? [{ input, type: "query" }] : [])] }))

import { chatMetaQueryKey, setChatMetaSupport } from "../chat-meta"
import { handleRunStatusChanged, mergeMetaIntoChatRow, resetRunRefreshThrottle, RUN_REFRESH_MIN_MS } from "../run-status-cache"

const getKey = (id: string) => [["chats", "get"], { input: { id }, type: "query" }]
const utilsFake = () => ({
  chats: {
    get: { invalidate: vi.fn() },
    list: { invalidate: vi.fn() },
    getFileStats: { invalidate: vi.fn() },
    getPendingPlanApprovals: { invalidate: vi.fn() },
  },
})
const sub = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: `n-${id}`, mode: "agent", messages: `[${id}]`, messageRevision: 3, updatedAt: new Date(1), ...extra })
const metaOf = (subs: Array<Record<string, unknown>>) => ({ id: "c1", subChats: subs.map(({ messages: _m, ...rest }) => rest) })
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  resetRunRefreshThrottle()
  h.client = new QueryClient()
  h.live = []
  h.getMeta.mockReset()
  setChatMetaSupport("yes")
})

describe("run status change: coalesced refreshes", () => {
  it("a burst of events refetches chats.list at most once per second, and the last event still lands", () => {
    vi.useFakeTimers()
    try {
      const utils = utilsFake()
      for (let i = 0; i < 20; i++) handleRunStatusChanged({ chatId: `c${i}`, target: "run" }, utils)
      expect(utils.chats.list.invalidate).toHaveBeenCalledTimes(1) // leading edge
      expect(utils.chats.getFileStats.invalidate).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(RUN_REFRESH_MIN_MS + 5)
      expect(utils.chats.list.invalidate).toHaveBeenCalledTimes(2) // one trailing call for the other 19
      vi.advanceTimersByTime(5 * RUN_REFRESH_MIN_MS)
      expect(utils.chats.list.invalidate).toHaveBeenCalledTimes(2)
      handleRunStatusChanged({ chatId: "c1" }, utils) // quiet for a while: immediate again
      expect(utils.chats.list.invalidate).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("run status change", () => {
  it("refreshes the sidebar reads once per event and ignores subagent events", () => {
    const utils = utilsFake()
    handleRunStatusChanged({ chatId: "c1", target: "subagent" }, utils)
    expect(utils.chats.getFileStats.invalidate).not.toHaveBeenCalled()
    handleRunStatusChanged({ chatId: "c1" }, utils)
    expect(utils.chats.getFileStats.invalidate).toHaveBeenCalledTimes(1)
    expect(utils.chats.getPendingPlanApprovals.invalidate).toHaveBeenCalledTimes(1)
    expect(utils.chats.list.invalidate).toHaveBeenCalledTimes(1)
  })

  it("does not re-download a chat whose Chat object is mounted: it merges metadata into the cached row", async () => {
    const utils = utilsFake()
    h.live = [["s1", "c1"]]
    h.client.setQueryData(getKey("c1"), { id: "c1", subChats: [sub("s1")] })
    h.getMeta.mockResolvedValue(metaOf([sub("s1", { name: "Renamed", mode: "plan", messageRevision: 9 })]))
    const before = h.client.getQueryData<any>(getKey("c1"))
    handleRunStatusChanged({ chatId: "c1", subChatId: "s1" }, utils)
    await flush()
    expect(utils.chats.get.invalidate).not.toHaveBeenCalled()
    const after = h.client.getQueryData<any>(getKey("c1"))
    expect(after.subChats[0]).toMatchObject({ name: "Renamed", mode: "plan", messages: "[s1]", messageRevision: 3 })
    expect(after).not.toBe(before)
  })

  it("falls back to a full refetch when a sub-chat appeared that the cached row lacks", async () => {
    const utils = utilsFake()
    h.live = [["s1", "c1"]]
    h.client.setQueryData(getKey("c1"), { id: "c1", subChats: [sub("s1")] })
    h.getMeta.mockResolvedValue(metaOf([sub("s1"), sub("s2")]))
    handleRunStatusChanged({ chatId: "c1", subChatId: "s1" }, utils)
    await flush()
    expect(utils.chats.get.invalidate).toHaveBeenCalledWith({ id: "c1" })
  })

  it("invalidates chats.get as before when no Chat is mounted or the server has no getMeta", () => {
    const utils = utilsFake()
    handleRunStatusChanged({ chatId: "c1" }, utils) // nothing mounted
    expect(utils.chats.get.invalidate).toHaveBeenCalledTimes(1)
    h.live = [["s1", "c1"]]
    setChatMetaSupport("no")
    handleRunStatusChanged({ chatId: "c1", subChatId: "s1" }, utils)
    expect(utils.chats.get.invalidate).toHaveBeenCalledTimes(2)
    expect(h.getMeta).not.toHaveBeenCalled()
  })

  it("refetches chats.get when the run belongs to a sibling sub-chat that has no Chat object here", async () => {
    const utils = utilsFake()
    h.live = [["s1", "c1"]] // tab A was viewed; tab B (s2) was not, its transcript comes from the cached row
    h.client.setQueryData(getKey("c1"), { id: "c1", subChats: [sub("s1"), sub("s2")] })
    h.getMeta.mockResolvedValue(metaOf([sub("s1"), sub("s2")]))
    handleRunStatusChanged({ chatId: "c1", subChatId: "s2" }, utils)
    await flush()
    expect(utils.chats.get.invalidate).toHaveBeenCalledWith({ id: "c1" })
    expect(h.getMeta).not.toHaveBeenCalled()
    // an event without a sub-chat cannot be attributed: also a refetch
    handleRunStatusChanged({ chatId: "c1" }, utils)
    expect(utils.chats.get.invalidate).toHaveBeenCalledTimes(2)
  })

  it("leaves the cached row untouched when nothing changed", () => {
    h.client.setQueryData(getKey("c1"), { id: "c1", subChats: [sub("s1")] })
    const before = h.client.getQueryData(getKey("c1"))
    expect(mergeMetaIntoChatRow("c1", metaOf([sub("s1")]) as any)).toBe(true)
    expect(h.client.getQueryData(getKey("c1"))).toBe(before)
    expect(h.client.getQueryData(chatMetaQueryKey("c1"))).toBeUndefined()
  })
})
