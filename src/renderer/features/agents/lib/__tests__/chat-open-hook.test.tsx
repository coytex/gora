import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  legacy: vi.fn(),
  getMeta: vi.fn(),
}))
vi.mock("../../../../lib/trpc", () => ({
  trpc: { chats: { get: { useQuery: (...args: unknown[]) => h.legacy(...args) } } },
  trpcClient: { chats: { getMeta: { query: h.getMeta } } },
}))

import { chatMetaQueryKey, setChatMetaSupport } from "../chat-meta"
import { classifySyncError, useChatOpen, type ChatOpenState } from "../chat-open"
import { clearTranscriptMemory, setTranscript } from "../transcript-store"

const row = (id: string, rev = 4) => ({ id, chatId: "c1", name: id, mode: "agent", streamId: null, messageRevision: rev, messagesBytes: 200, createdAt: new Date(1), updatedAt: new Date(2) })
const meta = (subs = [row("s1")]) => ({ id: "c1", name: "Chat", subChats: subs })

let seen: ChatOpenState | null = null
function Probe({ wanted }: { wanted: string[] }) {
  seen = useChatOpen("c1", wanted)
  return null
}
const render = (client: QueryClient, wanted = ["s1"]) => {
  seen = null
  renderToStaticMarkup(<QueryClientProvider client={client}><Probe wanted={wanted} /></QueryClientProvider>)
  return seen as unknown as ChatOpenState
}

beforeEach(() => {
  clearTranscriptMemory()
  setChatMetaSupport("yes")
  h.getMeta.mockReset().mockRejectedValue(new Error("the network must not be needed"))
  h.legacy.mockReset().mockReturnValue({ data: undefined, isLoading: true, isFetching: true, error: null, refetch: vi.fn() })
})

describe("opening a chat (the real hook, nothing fetched during the render)", () => {
  it("with the row and the transcript stored: content at once, no skeleton, no error", () => {
    const client = new QueryClient()
    client.setQueryData(chatMetaQueryKey("c1"), meta())
    setTranscript({ subChatId: "s1", chatId: "c1", revision: 4, messages: [{ id: "m1", role: "user", parts: [] }], start: 0, total: 1, bytes: 10, source: "disk" })
    const state = render(client)
    expect(state.isLoading).toBe(false)
    expect(state.error).toBeNull()
    const sub = state.data!.subChats[0] as unknown as { transcriptReady: boolean; messages: unknown[] }
    expect(sub.transcriptReady).toBe(true)
    expect(sub.messages).toHaveLength(1)
    expect(h.getMeta).not.toHaveBeenCalled()
    expect(h.legacy.mock.calls.every(([, options]) => (options as { enabled: boolean }).enabled === false)).toBe(true)
  })

  it("a stale row (from the last run) still shows content; it is only not yet confirmed", () => {
    const client = new QueryClient()
    client.setQueryData(chatMetaQueryKey("c1"), meta(), { updatedAt: Date.now() - 3 * 24 * 3600_000 })
    setTranscript({ subChatId: "s1", chatId: "c1", revision: 4, messages: [{ id: "m1" }], start: 0, total: 1, bytes: 10, source: "disk" })
    const state = render(client)
    expect(state.isLoading).toBe(false)
    expect(state.metaCurrent).toBe(false)
    expect(state.data).not.toBeNull()
  })

  it("nothing stored: the skeleton state", () => {
    const state = render(new QueryClient())
    expect(state.isLoading).toBe(true)
    expect(state.data).toBeNull()
  })

  it("the row is stored but not the transcript of the shown tab: still the skeleton, never an empty chat", () => {
    const client = new QueryClient()
    client.setQueryData(chatMetaQueryKey("c1"), meta())
    const state = render(client)
    expect(state.isLoading).toBe(true)
    expect((state.data!.subChats[0] as unknown as { transcriptReady: boolean }).transcriptReady).toBe(false)
  })

  it("tabs that are not shown do not hold the view back", () => {
    const client = new QueryClient()
    client.setQueryData(chatMetaQueryKey("c1"), meta([row("s1"), row("s2")]))
    setTranscript({ subChatId: "s1", chatId: "c1", revision: 4, messages: [], start: 0, total: 0, bytes: 1, source: "disk" })
    const state = render(client, ["s1", "s2"])
    expect(state.isLoading).toBe(false)
    expect((state.data!.subChats[1] as unknown as { transcriptReady: boolean }).transcriptReady).toBe(false)
  })

  it("a server without the new procedures: chats.get as before, with everything inline", () => {
    setChatMetaSupport("no")
    const legacyRow = { id: "c1", name: "Chat", subChats: [{ ...row("s1"), messages: '[{"id":"m1","role":"user","parts":[]}]' }] }
    h.legacy.mockReturnValue({ data: legacyRow, isLoading: false, isFetching: false, error: null, refetch: vi.fn() })
    const state = render(new QueryClient())
    expect(state.legacy).toBe(true)
    expect(state.isLoading).toBe(false)
    expect(state.data).toBe(legacyRow)
    expect(h.legacy.mock.calls.some(([, options]) => (options as { enabled: boolean }).enabled === true)).toBe(true)
    expect(h.getMeta).not.toHaveBeenCalled()
  })

  it("a missing procedure is told apart from an ordinary failure", () => {
    expect(classifySyncError(new Error('No "query"-procedure on path "chats.getMeta"'))).toBe("legacy")
    expect(classifySyncError(new Error("timeout"))).toBe("failed")
  })
})
