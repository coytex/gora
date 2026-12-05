import { describe, expect, it, vi } from "vitest"
import { hydrateFromTranscript } from "../run-replay"

const chat = (ids: string[]) => ({ status: "ready", messages: ids.map((id) => ({ id })), lastMessage: undefined }) as any

describe("hydrateFromTranscript does not download a transcript this window already holds", () => {
  it("compares the last message through a one-message page first", async () => {
    const getSubChat = vi.fn()
    const page = vi.fn(async () => ({ messages: [{ id: "b" }], total: 2 }))
    const client = { chats: { getSubChat: { query: getSubChat }, getSubChatMessagesPage: { query: page } } } as any
    expect(await hydrateFromTranscript(client, "s", chat(["a", "b"]))).toBe(false)
    expect(page).toHaveBeenCalledWith({ id: "s", limit: 1, compact: true })
    expect(getSubChat).not.toHaveBeenCalled()
  })

  it("reads the whole transcript when the last message differs", async () => {
    const getSubChat = vi.fn(async () => ({ messages: JSON.stringify([{ id: "a" }, { id: "b" }, { id: "c" }]), messageRevision: 3 }))
    const page = vi.fn(async () => ({ messages: [{ id: "c" }], total: 3 }))
    const client = { chats: { getSubChat: { query: getSubChat }, getSubChatMessagesPage: { query: page } } } as any
    const current = chat(["a", "b"])
    expect(await hydrateFromTranscript(client, "s", current)).toBe(true)
    expect(getSubChat).toHaveBeenCalledOnce()
    expect(current.messages.map((m: any) => m.id)).toEqual(["a", "b", "c"])
  })
})
