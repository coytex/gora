import { beforeEach, describe, expect, it, vi } from "vitest"

const fixture = vi.hoisted(() => ({ model: "", thinking: "high", catalog: {} as any, fail: false, input: null as any }))
vi.mock("../../../lib/atoms", () => ({ codexLoginModalOpenAtom: "login", sessionInfoAtom: "session" }))
vi.mock("../atoms", () => ({ pendingAuthRetryMessageAtom: "retry", subChatCodexModelIdAtomFamily: () => "model", subChatCodexThinkingAtomFamily: () => "thinking" }))
vi.mock("../../../lib/jotai-store", () => ({ appStore: { get: (atom: string) => atom === "model" ? fixture.model : fixture.thinking, set: vi.fn() } }))
vi.mock("../../../lib/trpc", () => ({ trpcClient: { codex: { models: { query: async () => { if (fixture.fail) throw new Error("Catalog unavailable"); return fixture.catalog } } } } }))
vi.mock("./provider-status-cache", () => ({ getProviderStatusCached: async () => ({ providers: { codex: { available: true } } }) }))
vi.mock("./sub-chat-provider-overrides", () => ({ pinSubChatProvider: vi.fn() }))
vi.mock("./legacy-subagent-selection", () => ({ captureLegacySubagentSelection: () => ({ profileKey: "local" }), prepareLegacySubagentSelection: async () => ({ profileKey: "local", provider: "cursor", model: "default[]" }), assertLegacySubagentProfile: () => {} }))
vi.mock("./run-replay", () => ({
  startRun: async ({ input }: { input: unknown }) => { fixture.input = input; return { started: { runId: "run" } } },
  attachRun: ({ controller }: { controller: ReadableStreamDefaultController }) => { controller.close(); return { detach: vi.fn() } },
  reconnectToRun: vi.fn(),
}))
import { ACPChatTransport } from "./transports/acp-chat-transport"
import { appStore } from "../../../lib/jotai-store"

async function send(abortSignal?: AbortSignal) {
  const transport = new ACPChatTransport({ chatId: "chat", subChatId: "sub", cwd: "/tmp/project", provider: "codex", mode: "agent" })
  const stream = await transport.sendMessages({ abortSignal, messages: [{ id: "user", role: "user", parts: [{ type: "text", text: "Test fixture only" }] }] })
  await stream.getReader().read()
  return fixture.input.model
}
beforeEach(() => {
  vi.clearAllMocks()
  fixture.model = "future-model/high"; fixture.thinking = "low"; fixture.fail = false; fixture.input = null
  fixture.catalog = { models: [{ id: "future-model/high", name: "Future High" }, { id: "future-model/low", name: "Future Low" }], defaultModelId: "future-model/low" }
})
describe("Codex transport exact model routing", () => {
  it("does not start a run after cancellation during catalogue discovery", async () => {
    let resolve!: (value: unknown) => void
    fixture.catalog = new Promise(ready => { resolve = ready })
    const abort = new AbortController()
    const pending = send(abort.signal)
    abort.abort()
    resolve({ models: [], defaultModelId: "" })
    await expect(pending).rejects.toThrow()
    expect(fixture.input).toBeNull()
    expect(appStore.set).not.toHaveBeenCalled()
  })
  it("pins the exact used model on send so later global defaults cannot change this chat", async () => {
    fixture.model = "future-model"
    await send()
    expect(appStore.set).toHaveBeenCalledWith("model", "future-model/low")
  })

  it("sends a discovered effort ID unchanged", async () => { expect(await send()).toBe("future-model/high") })
  it("maps an old separate thinking value only to a discovered exact ID", async () => {
    fixture.model = "future-model"
    expect(await send()).toBe("future-model/low")
  })
  it("keeps a saved unavailable model when catalogue discovery fails", async () => {
    fixture.model = "saved-account-model"; fixture.fail = true
    expect(await send()).toBe("saved-account-model")
  })
  it("does not invent a suffix when the account does not advertise it", async () => {
    fixture.model = "future-model"; fixture.thinking = "xhigh"
    expect(await send()).toBe("future-model")
  })
})
