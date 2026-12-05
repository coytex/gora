import { beforeEach, describe, expect, it, vi } from "vitest"
import { appStore } from "../../../../lib/jotai-store"
import { agentChatStore } from "../agent-chat-store"
import {
  getSubChatStatus,
  isSubChatStreaming,
  loadingSubChatsAtom,
  resetSubChatStatuses,
  setSubChatStatus,
  subChatStatusAtomFamily,
  subscribeSubChatStatuses,
  waitForSubChatIdle,
} from "../sub-chat-status"

/** A stand-in for the AI SDK Chat: status plus the callback registration useChat uses. */
function fakeChat(initial = "ready") {
  const callbacks = new Set<() => void>()
  const chat = {
    status: initial,
    "~registerStatusCallback": (onChange: () => void) => {
      callbacks.add(onChange)
      return () => callbacks.delete(onChange)
    },
    setStatus(next: string) {
      chat.status = next
      for (const callback of callbacks) callback()
    },
    get listeners() {
      return callbacks.size
    },
  }
  return chat
}

beforeEach(() => {
  agentChatStore.clear()
  resetSubChatStatuses()
})

describe("sub-chat status is derived from the Chat", () => {
  it("mirrors the Chat's status changes into the one atom and the loading map", () => {
    const chat = fakeChat()
    agentChatStore.set("sub-1", chat as any, "chat-A")
    expect(getSubChatStatus("sub-1")).toBe("ready")
    expect(appStore.get(loadingSubChatsAtom).size).toBe(0)

    chat.setStatus("submitted")
    expect(appStore.get(subChatStatusAtomFamily("sub-1"))).toBe("submitted")
    expect(isSubChatStreaming("sub-1")).toBe(true)
    expect(appStore.get(loadingSubChatsAtom).get("sub-1")).toBe("chat-A")

    chat.setStatus("streaming")
    expect(appStore.get(loadingSubChatsAtom).get("sub-1")).toBe("chat-A")

    chat.setStatus("ready")
    expect(isSubChatStreaming("sub-1")).toBe(false)
    expect(appStore.get(loadingSubChatsAtom).has("sub-1")).toBe(false)
  })

  it("keeps the same loading Map instance while its contents are unchanged", () => {
    const chat = fakeChat("streaming")
    agentChatStore.set("sub-1", chat as any, "chat-A")
    const first = appStore.get(loadingSubChatsAtom)
    setSubChatStatus("other", "ready", "chat-B")
    expect(appStore.get(loadingSubChatsAtom)).toBe(first)
    chat.setStatus("ready")
    expect(appStore.get(loadingSubChatsAtom)).not.toBe(first)
  })

  it("stops mirroring and forgets the record when the Chat is dropped", () => {
    const chat = fakeChat("streaming")
    agentChatStore.set("sub-1", chat as any, "chat-A")
    expect(chat.listeners).toBe(1)
    agentChatStore.delete("sub-1")
    expect(chat.listeners).toBe(0)
    expect(getSubChatStatus("sub-1")).toBe("ready")
    chat.setStatus("streaming")
    expect(getSubChatStatus("sub-1")).toBe("ready")
  })

  it("replacing a Chat for the same sub-chat re-binds to the new one", () => {
    const first = fakeChat("streaming")
    const second = fakeChat("ready")
    agentChatStore.set("sub-1", first as any, "chat-A")
    agentChatStore.set("sub-1", second as any, "chat-A")
    expect(first.listeners).toBe(0)
    expect(getSubChatStatus("sub-1")).toBe("ready")
    second.setStatus("submitted")
    expect(getSubChatStatus("sub-1")).toBe("submitted")
  })

  it("detachAll (profile change) drops every record", () => {
    agentChatStore.set("sub-1", fakeChat("streaming") as any, "chat-A")
    agentChatStore.set("sub-2", fakeChat("submitted") as any, "chat-B")
    expect(appStore.get(loadingSubChatsAtom).size).toBe(2)
    agentChatStore.detachAll()
    expect(appStore.get(loadingSubChatsAtom).size).toBe(0)
  })

  it("notifies subscribers once per change and waits for idle", async () => {
    const chat = fakeChat("streaming")
    agentChatStore.set("sub-1", chat as any, "chat-A")
    const seen = vi.fn()
    const unsubscribe = subscribeSubChatStatuses(seen)
    const idle = waitForSubChatIdle("sub-1", 1_000)
    chat.setStatus("ready")
    await idle
    expect(seen).toHaveBeenCalledTimes(1)
    unsubscribe()
    await expect(waitForSubChatIdle("sub-1", 1_000)).resolves.toBeUndefined()
  })

  it("a queue error is an explicit status the processor can retry from", () => {
    agentChatStore.set("sub-1", fakeChat() as any, "chat-A")
    setSubChatStatus("sub-1", "error")
    expect(getSubChatStatus("sub-1")).toBe("error")
    expect(isSubChatStreaming("sub-1")).toBe(false)
  })
})
