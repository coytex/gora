import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient } from "@tanstack/react-query"
import { beforeEach, describe, expect, it, vi } from "vitest"

// The chats.get entry in a real QueryClient is the single source of sub-chat
// name / mode; tRPC's React bindings are faked just enough to read that cache
// and to let the test drive the mutation callbacks.
const h = vi.hoisted(() => ({
  client: null as unknown as QueryClient,
  store: { chatId: "chat-1" as string | null, openSubChatIds: ["s1", "s2"] as string[], activeSubChatId: "s1" as string | null },
  modeMutate: vi.fn(),
  renameMutateAsync: vi.fn(),
  invalidate: vi.fn(),
}))
vi.mock("../../../../contexts/TRPCProvider", () => ({ getQueryClient: () => h.client }))
vi.mock("../../../../lib/trpc", () => {
  const key = (id: string) => [["chats", "get"], { input: { id }, type: "query" }]
  return {
    trpcClient: {},
    trpc: {
      chats: {
        get: {
          _def: () => ({ path: ["chats", "get"] }),
          useQuery: (input: { id: string }, opts?: { select?: (data: unknown) => unknown }) => {
            const data = h.client.getQueryData(key(input.id))
            return { data: data === undefined ? undefined : opts?.select ? opts.select(data) : data, isSuccess: data !== undefined }
          },
        },
        updateSubChatMode: { useMutation: () => ({ mutate: h.modeMutate, isPending: false }) },
        renameSubChat: { useMutation: () => ({ mutateAsync: h.renameMutateAsync, isPending: false }) },
      },
      useUtils: () => ({ chats: { get: { invalidate: h.invalidate }, getPendingPlanApprovals: { invalidate: vi.fn() } } }),
    },
  }
})
// The metadata hook reads the same cache entry the test seeds (no QueryClientProvider in an SSR probe)
vi.mock("../chat-meta", async (importActual) => ({
  ...(await importActual<typeof import("../chat-meta")>()),
  useChatMeta: (chatId: string | null | undefined) => {
    const data = chatId ? h.client.getQueryData([["chats", "get"], { input: { id: chatId }, type: "query" }]) : undefined
    return { data, isLoading: false }
  },
}))
vi.mock("../../stores/sub-chat-store", () => ({
  useAgentSubChatStore: Object.assign((selector: (s: typeof h.store) => unknown) => selector(h.store), { getState: () => h.store }),
}))
vi.mock("../../stores/agent-chat-store", () => ({ agentChatStore: { getParentChatId: () => undefined } }))

import { placeholderSubChatRow, type ChatRow } from "../chat-detail"
import {
  bumpSubChatTimestamp,
  chatDetailQueryKey,
  findChatIdForSubChat,
  insertSubChatRow,
  readAllSubChats,
  readSubChatMode,
  readSubChatRow,
  removeSubChatRow,
  useAllSubChats,
  useRenameSubChat,
  useSubChatMode,
} from "../sub-chat-state"

function seedChat(chatId: string, subChats: ChatRow["subChats"]): void {
  h.client.setQueryData(chatDetailQueryKey(chatId), { id: chatId, name: "Chat", subChats } as unknown as ChatRow)
}

/** Render a hook once (SSR) and hand back what it returned. */
function renderHook<T>(use: () => T): T {
  let value!: T
  function Probe() {
    value = use()
    return null
  }
  renderToStaticMarkup(<Probe />)
  return value
}

const row = (id: string, extra: Partial<ChatRow["subChats"][number]> = {}) =>
  ({ ...placeholderSubChatRow({ id, chatId: "chat-1", name: `Name ${id}` }), createdAt: new Date("2026-01-01T00:00:00Z"), updatedAt: new Date("2026-01-02T00:00:00Z"), ...extra })

beforeEach(() => {
  h.client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  h.store.chatId = "chat-1"
  h.store.openSubChatIds = ["s1", "s2"]
  h.modeMutate.mockReset()
  h.renameMutateAsync.mockReset()
  h.invalidate.mockReset()
  seedChat("chat-1", [row("s1", { mode: "plan" }), row("s2", { name: null })])
})

describe("sub-chat metas derive from the chats.get cache", () => {
  it("maps rows to metas (name fallback, mode, ISO timestamps) and adds a placeholder for an open tab the chat lacks", () => {
    h.store.openSubChatIds = ["s1", "s2", "ghost"]
    const all = renderHook(() => useAllSubChats("chat-1"))
    expect(all.map((m) => [m.id, m.name, m.mode])).toEqual([
      ["s1", "Name s1", "plan"],
      ["s2", "New Chat", "agent"],
      ["ghost", "New Chat", undefined],
    ])
    expect(all[0].created_at).toBe("2026-01-01T00:00:00.000Z")
    expect(all[0].updated_at).toBe("2026-01-02T00:00:00.000Z")
    expect(readAllSubChats("chat-1")).toEqual(all)
    // The placeholder keeps its identity across reads (stable tab).
    expect(renderHook(() => useAllSubChats("chat-1"))[2]).toBe(all[2])
  })

  it("returns no placeholders before the chat is cached and for another chat's tabs", () => {
    expect(renderHook(() => useAllSubChats("chat-9"))).toEqual([])
    h.store.chatId = "other"
    h.store.openSubChatIds = ["ghost"]
    expect(renderHook(() => useAllSubChats("chat-1")).map((m) => m.id)).toEqual(["s1", "s2"])
  })

  it("finds the chat of a sub-chat by scanning the cache when no Chat recorded its parent", () => {
    h.store.chatId = null
    expect(findChatIdForSubChat("s2")).toBe("chat-1")
    expect(findChatIdForSubChat("nope")).toBeUndefined()
  })
})

describe("optimistic rename", () => {
  it("shows the new name at once and keeps it when the server accepts", async () => {
    h.renameMutateAsync.mockResolvedValue({})
    const { rename } = renderHook(() => useRenameSubChat("chat-1"))
    const pending = rename("s1", "Renamed")
    expect(readSubChatRow("chat-1", "s1")?.name).toBe("Renamed")
    await pending
    expect(h.renameMutateAsync).toHaveBeenCalledWith({ id: "s1", name: "Renamed" })
    expect(renderHook(() => useAllSubChats("chat-1"))[0].name).toBe("Renamed")
  })

  it("reverts to the previous name and rethrows when the server rejects", async () => {
    h.renameMutateAsync.mockRejectedValue(Object.assign(new Error("nope"), { data: { code: "NOT_FOUND" } }))
    const { rename } = renderHook(() => useRenameSubChat("chat-1"))
    const pending = rename("s2", "Renamed")
    expect(readSubChatRow("chat-1", "s2")?.name).toBe("Renamed")
    await expect(pending).rejects.toMatchObject({ data: { code: "NOT_FOUND" } })
    // s2 had no name: the fallback the UI shows is restored, not a blank
    expect(readSubChatRow("chat-1", "s2")?.name).toBe("New Chat")
  })
})

describe("optimistic mode", () => {
  const lastMutation = () => h.modeMutate.mock.calls.at(-1) as [{ id: string; mode: string }, { onSuccess: () => void; onError: (e: Error) => void }]

  it("patches the cache synchronously, persists, and refetches on success", () => {
    const [mode, setMode] = renderHook(() => useSubChatMode("s2", "chat-1"))
    expect(mode).toBe("agent")
    setMode("plan")
    expect(readSubChatMode("chat-1", "s2")).toBe("plan")
    expect(renderHook(() => useSubChatMode("s2", "chat-1"))[0]).toBe("plan")
    const [vars, callbacks] = lastMutation()
    expect(vars).toEqual({ id: "s2", mode: "plan" })
    callbacks.onSuccess()
    expect(h.invalidate).toHaveBeenCalledWith({ id: "chat-1" })
  })

  it("reverts on a server error but keeps the local mode for a sub-chat the server does not know yet", () => {
    const [, setMode] = renderHook(() => useSubChatMode("s1", "chat-1"))
    setMode("agent")
    expect(readSubChatMode("chat-1", "s1")).toBe("agent")
    lastMutation()[1].onError(new Error("boom"))
    expect(readSubChatMode("chat-1", "s1")).toBe("plan")

    setMode("agent")
    lastMutation()[1].onError(new Error("Sub-chat not found"))
    expect(readSubChatMode("chat-1", "s1")).toBe("agent")
  })

  it("is a no-op when the mode is unchanged and resolves the chat when none is given", () => {
    const [, setMode] = renderHook(() => useSubChatMode("s1"))
    setMode("plan")
    expect(h.modeMutate).not.toHaveBeenCalled()
    setMode("agent")
    expect(h.modeMutate).toHaveBeenCalledOnce()
    expect(readSubChatMode("chat-1", "s1")).toBe("agent")
  })
})

describe("cache row helpers", () => {
  it("inserts once, removes and hands the row back for undo, bumps the timestamp", () => {
    insertSubChatRow("chat-1", placeholderSubChatRow({ id: "s3", chatId: "chat-1", mode: "plan" }))
    insertSubChatRow("chat-1", placeholderSubChatRow({ id: "s3", chatId: "chat-1", name: "Duplicate" }))
    expect(readAllSubChats("chat-1").map((m) => [m.id, m.mode])).toEqual([["s1", "plan"], ["s2", "agent"], ["s3", "plan"]])

    const removed = removeSubChatRow("chat-1", "s3")
    expect(removed?.id).toBe("s3")
    expect(readSubChatRow("chat-1", "s3")).toBeUndefined()
    insertSubChatRow("chat-1", removed!)
    expect(readSubChatRow("chat-1", "s3")?.mode).toBe("plan")

    const before = readSubChatRow("chat-1", "s1")!.updatedAt!.getTime()
    bumpSubChatTimestamp("chat-1", "s1")
    expect(readSubChatRow("chat-1", "s1")!.updatedAt!.getTime()).toBeGreaterThan(before)
  })

  it("never writes to a chat that is not cached", () => {
    insertSubChatRow("chat-9", placeholderSubChatRow({ id: "x", chatId: "chat-9" }))
    expect(h.client.getQueryData(chatDetailQueryKey("chat-9"))).toBeUndefined()
  })
})
