import { QueryClient } from "@tanstack/react-query"
import { describe, expect, it, vi } from "vitest"

vi.mock("../../../../lib/trpc", () => ({ trpc: {}, trpcClient: { chats: { getMeta: { query: vi.fn() } } } }))

import { bridgeChatMetaInvalidation, chatMetaQueryKey } from "../chat-meta"

describe("metadata follows chats.get invalidation even when no chats.get entry is cached", () => {
  const setup = () => {
    const client = new QueryClient()
    bridgeChatMetaInvalidation(client)
    client.setQueryData(chatMetaQueryKey("c1"), { id: "c1" })
    client.setQueryData(chatMetaQueryKey("c2"), { id: "c2" })
    return client
  }
  const stale = (client: QueryClient, id: string) => client.getQueryState(chatMetaQueryKey(id))?.isInvalidated

  it("one chat", async () => {
    const client = setup()
    await client.invalidateQueries({ queryKey: [["chats", "get"], { input: { id: "c1" }, type: "query" }] })
    expect(stale(client, "c1")).toBe(true)
    expect(stale(client, "c2")).toBe(false)
  })

  it("every chat (utils.chats.get.invalidate() with no input, or utils.chats.invalidate())", async () => {
    const a = setup()
    await a.invalidateQueries({ queryKey: [["chats", "get"]] })
    expect([stale(a, "c1"), stale(a, "c2")]).toEqual([true, true])
    const b = setup()
    await b.invalidateQueries({ queryKey: [["chats"]] })
    expect([stale(b, "c1"), stale(b, "c2")]).toEqual([true, true])
  })

  it("not for other procedures", async () => {
    const client = setup()
    await client.invalidateQueries({ queryKey: [["chats", "list"]] })
    expect(stale(client, "c1")).toBe(false)
  })

  it("keeps working for the caller that awaits the invalidation, and is installed once", async () => {
    const client = new QueryClient()
    bridgeChatMetaInvalidation(client)
    const wrapped = client.invalidateQueries
    bridgeChatMetaInvalidation(client)
    expect(client.invalidateQueries).toBe(wrapped)
    await expect(client.invalidateQueries({ queryKey: [["chats", "get"]] })).resolves.toBeUndefined()
  })
})
