import { beforeEach, describe, expect, it, vi } from "vitest"
import type { UIMessage } from "ai"
const mocks = vi.hoisted(() => ({ start: vi.fn(), attach: vi.fn(), cancel: vi.fn(), models: vi.fn(), legacy: vi.fn(), pin: vi.fn(),
  active: vi.fn(), latest: vi.fn(), transcript: vi.fn() }))
vi.mock("../../../../lib/trpc", () => ({ trpcClient: {
  runs: { start: { mutate: mocks.start }, attach: { subscribe: mocks.attach }, cancel: { mutate: mocks.cancel }, listActive: { query: mocks.active }, latestForSubChat: { query: mocks.latest } },
  chats: { getSubChat: { query: mocks.transcript } },
  openaiCompatible: { chat: { subscribe: mocks.legacy }, cancel: { mutate: mocks.cancel }, models: { query: mocks.models } },
} }))
vi.mock("../sub-chat-provider-overrides", () => ({ pinSubChatProvider: mocks.pin }))
vi.mock("../provider-status-cache", () => ({ getProviderStatusCached: async () => ({ openaiCompatible: [
  { id: "openai:local", name: "Local", baseUrl: "http://localhost:1234/v1", models: ["local-model"], defaultModel: null, enabled: true, hasApiKey: false },
  { id: "openai:remote", name: "Remote", baseUrl: "https://example.invalid/v1", models: ["remote-model"], defaultModel: null, enabled: true, hasApiKey: true },
] }) }))
import { OpenAICompatibleChatTransport } from "../transports/openai-compatible-chat-transport"
import { openAICompatibleModelKey, openAICompatibleModelIdsAtom } from "../openai-compatible-model"
import { appStore } from "../../../../lib/jotai-store"
import { agentChatStore } from "../../stores/agent-chat-store"
const messages: UIMessage[] = [
  { id: "foreign", role: "assistant", parts: [{ type: "text", text: "Previous answer" }], metadata: { provider: "kimi", sessionId: "session_foreign", model: "foreign-model" } },
  { id: "stable-user-id", role: "user", parts: [{ type: "text", text: "Current request" }] },
]
const config = { chatId: "chat", subChatId: "sub", cwd: "/synthetic", mode: "agent" as const }
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0))
describe("durable OpenAI-compatible transport", () => {
  beforeEach(() => {
    vi.clearAllMocks(); agentChatStore.clear(); appStore.set(openAICompatibleModelIdsAtom, {})
    mocks.start.mockResolvedValue({ runId: "durable-run", status: "accepted", lastSeq: 0, deduplicated: false })
    mocks.cancel.mockResolvedValue({ cancelled: true })
    mocks.active.mockResolvedValue([]); mocks.latest.mockResolvedValue(null)
    mocks.transcript.mockResolvedValue({ messages: JSON.stringify(messages) })
    mocks.attach.mockImplementation((_input, handlers) => {
      queueMicrotask(() => handlers.onData({ type: "event", seq: 1, event: { type: "finish" } }))
      return { unsubscribe: vi.fn() }
    })
    mocks.legacy.mockImplementation((_input, handlers) => { handlers.onData({ type: "finish" }); return { unsubscribe: vi.fn() } })
  })
  it("routes exact endpoint/model through shared start+attach without foreign sessions or key data", async () => {
    appStore.set(openAICompatibleModelIdsAtom, { [openAICompatibleModelKey("openai:local", "sub")]: "organization/model:custom" })
    const stream = await new OpenAICompatibleChatTransport({ ...config, providerId: "openai:local" }).sendMessages({ messages })
    expect((await stream.getReader().read()).value).toEqual({ type: "finish" })
    expect(mocks.start).toHaveBeenCalledOnce()
    expect(mocks.start.mock.calls[0]![0]).toMatchObject({ provider: "openai:local", clientMessageId: "stable-user-id", input: { model: "organization/model:custom", prompt: "Current request" } })
    const payload = mocks.start.mock.calls[0]![0].input
    for (const forbidden of ["providerId", "userMessageId", "sessionId", "forceNewSession", "messages", "apiKey", "baseUrl"]) expect(payload).not.toHaveProperty(forbidden)
    expect(mocks.attach).toHaveBeenCalledWith({ runId: "durable-run", afterSeq: 0 }, expect.any(Object))
    expect(mocks.legacy).not.toHaveBeenCalled()
  })
  it("keeps two endpoints' models independent", async () => {
    for (const providerId of ["openai:local", "openai:remote"] as const) {
      const stream = await new OpenAICompatibleChatTransport({ ...config, providerId }).sendMessages({ messages })
      await stream.getReader().read()
    }
    expect(mocks.start.mock.calls.map(call => [call[0].provider, call[0].input.model])).toEqual([["openai:local", "local-model"], ["openai:remote", "remote-model"]])
  })
  it("keeps a pending client id across a detached lost-ACK retry", async () => {
    mocks.attach.mockImplementation(() => ({ unsubscribe: vi.fn() }))
    const transport = new OpenAICompatibleChatTransport({ ...config, providerId: "openai:local" })
    const first = await transport.sendMessages({ messages }); await tick(); await first.cancel()
    const second = await transport.sendMessages({ messages }); await tick(); await second.cancel()
    expect(mocks.start.mock.calls.map(call => call[0].clientMessageId)).toEqual(["stable-user-id", "stable-user-id"])
    expect(mocks.cancel).not.toHaveBeenCalled()
  })
  it("explicit Stop cancels the accepted shared run while reader cancellation only detaches", async () => {
    const unsubscribe = vi.fn()
    mocks.attach.mockImplementation(() => ({ unsubscribe }))
    const abort = new AbortController()
    const transport = new OpenAICompatibleChatTransport({ ...config, providerId: "openai:local" })
    const stream = await transport.sendMessages({ messages, abortSignal: abort.signal }); await tick()
    abort.abort()
    expect(await stream.getReader().read()).toEqual({ done: true, value: undefined })
    expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith({ runId: "durable-run" })
    expect(unsubscribe).toHaveBeenCalledOnce()
  })
  it("viewer detaching while acceptance is pending never cancels the eventual run", async () => {
    let accept!: (value: any) => void
    mocks.start.mockImplementation(() => new Promise(resolve => { accept = resolve }))
    const stream = await new OpenAICompatibleChatTransport({ ...config, providerId: "openai:local" }).sendMessages({ messages })
    await tick(); await stream.cancel()
    accept({ runId: "late-run", status: "accepted", lastSeq: 0, deduplicated: false }); await tick()
    expect(mocks.cancel).not.toHaveBeenCalled()
    expect(mocks.attach).not.toHaveBeenCalled()
  })
  it("explicit Stop during acceptance cancels that late accepted run", async () => {
    let accept!: (value: any) => void
    mocks.start.mockImplementation(() => new Promise(resolve => { accept = resolve }))
    const abort = new AbortController()
    const stream = await new OpenAICompatibleChatTransport({ ...config, providerId: "openai:local" }).sendMessages({ messages, abortSignal: abort.signal })
    await tick(); abort.abort()
    accept({ runId: "late-stop-run", status: "accepted", lastSeq: 0, deduplicated: false }); await tick()
    expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith({ runId: "late-stop-run" })
    expect(mocks.attach).not.toHaveBeenCalled()
    expect(await stream.getReader().read()).toEqual({ done: true, value: undefined })
  })
  it("preserves persisted image data and document context without fetching remote attachments", async () => {
    const persisted: UIMessage[] = [{ id: "saved-image-user", role: "user", parts: [{ type: "text", text: "Describe" },
      { type: "file", mediaType: "image/png", url: "data:image/png;base64,aGVsbG8=", filename: "image.png" },
      { type: "file", mediaType: "image/png", url: "https://example.invalid/image.png" }] }]
    const context = { requestId: "stable-doc-request", spaceId: "space", entryId: "entry", title: "T", path: "", revision: 1, markdown: "M", selection: null }
    const stream = await new OpenAICompatibleChatTransport({ ...config, providerId: "openai:local", documentContext: () => context }).sendMessages({ messages: persisted })
    await stream.getReader().read()
    expect(mocks.start.mock.calls[0]![0].input).toMatchObject({ documentContext: context, images: [{ base64Data: "aGVsbG8=", mediaType: "image/png", filename: "image.png" }] })
  })
  it("cold reconnect uses shared durable lookup and never sends a new prompt", async () => {
    mocks.active.mockResolvedValue([{ id: "existing-run", subChatId: "sub", provider: "openai:local", status: "running", lastSeq: 3 }])
    const stream = await new OpenAICompatibleChatTransport({ ...config, providerId: "openai:local" }).reconnectToStream()
    expect(stream).not.toBeNull()
    expect((await stream!.getReader().read()).value).toEqual({ type: "finish" })
    expect(mocks.start).not.toHaveBeenCalled()
    expect(mocks.attach).toHaveBeenCalledWith({ runId: "existing-run", afterSeq: 0 }, expect.any(Object))
  })
  it("does not resume a different endpoint's run or send an already canceled request", async () => {
    mocks.active.mockResolvedValue([{ id: "other-run", target: "workspace", provider: "openai:remote" }])
    const transport = new OpenAICompatibleChatTransport({ ...config, providerId: "openai:local" })
    expect(await transport.reconnectToStream()).toBeNull()
    const abort = new AbortController(); abort.abort()
    await expect(transport.sendMessages({ messages, abortSignal: abort.signal })).rejects.toMatchObject({ name: "AbortError" })
    expect(mocks.start).not.toHaveBeenCalled()
  })
})
