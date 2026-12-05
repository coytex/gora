import { QueryClient } from "@tanstack/react-query"
import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ getMeta: vi.fn() }))
vi.mock("../../../../lib/trpc", () => ({ trpc: {}, trpcClient: { chats: { getMeta: { query: h.getMeta } } } }))

import { bridgeChatMetaInvalidation, chatMetaQueryKey, fetchChatMeta, getChatMetaSupport, isMissingProcedureError, setChatMetaSupport } from "../chat-meta"

beforeEach(() => {
  h.getMeta.mockReset()
  setChatMetaSupport("unknown")
})

describe("chats.getMeta feature detection", () => {
  it("remembers that the server has the procedure", async () => {
    h.getMeta.mockResolvedValue({ id: "c1", subChats: [] })
    expect(await fetchChatMeta("c1")).toEqual({ id: "c1", subChats: [] })
    expect(getChatMetaSupport()).toBe("yes")
    expect(h.getMeta).toHaveBeenCalledWith({ chatId: "c1" })
  })

  it("falls back for good when the server answers no such procedure", async () => {
    h.getMeta.mockRejectedValue(Object.assign(new Error('No "query"-procedure on path "chats.getMeta"'), { data: { code: "NOT_FOUND" } }))
    await expect(fetchChatMeta("c1")).rejects.toThrow()
    expect(getChatMetaSupport()).toBe("no")
  })

  it("does not mistake a network failure for a missing procedure", async () => {
    h.getMeta.mockRejectedValue(new Error("fetch failed"))
    await expect(fetchChatMeta("c1")).rejects.toThrow()
    expect(getChatMetaSupport()).toBe("unknown")
    expect(isMissingProcedureError(new Error("Chat not found"))).toBe(false)
  })
})

describe("metadata follows chats.get invalidation", () => {
  it("invalidates the metadata of the chat whose chats.get entry was invalidated", async () => {
    const client = new QueryClient()
    bridgeChatMetaInvalidation(client)
    bridgeChatMetaInvalidation(client) // idempotent
    client.setQueryData([["chats", "get"], { input: { id: "c1" }, type: "query" }], { id: "c1" })
    client.setQueryData(chatMetaQueryKey("c1"), { id: "c1" })
    client.setQueryData(chatMetaQueryKey("c2"), { id: "c2" })
    await client.invalidateQueries({ queryKey: [["chats", "get"], { input: { id: "c1" }, type: "query" }] })
    expect(client.getQueryState(chatMetaQueryKey("c1"))?.isInvalidated).toBe(true)
    expect(client.getQueryState(chatMetaQueryKey("c2"))?.isInvalidated).toBe(false)
  })
})
