import { beforeEach, describe, expect, it, vi } from "vitest"
const f = vi.hoisted(() => ({ values: {} as Record<string, any>, profile: "server/profile", input: null as any, wait: null as Promise<unknown> | null }))
vi.mock("../../../lib/atoms", () => Object.fromEntries(["claudeLoginModalConfigAtom", "agentsLoginModalOpenAtom", "enableTasksAtom", "extendedThinkingEnabledAtom", "historyEnabledAtom", "sessionInfoAtom", "codexLoginModalOpenAtom", "cursorModelAtom", "acpAgentModelAtom", "defaultSubagentProviderAtom", "defaultSubagentModelIdAtom", "defaultSubagentCodexModelIdAtom", "defaultSubagentCodexThinkingAtom", "defaultSubagentCursorModelIdAtom"].map(key => [key, key])))
vi.mock("../atoms", () => ({ askUserQuestionResultsAtom: "questions", compactingSubChatsAtom: "compacting", expiredUserQuestionsAtom: "expired", pendingAuthRetryMessageAtom: "retry", pendingUserQuestionsAtom: "pending", subChatModelIdAtomFamily: () => "mainClaude", subChatCodexModelIdAtomFamily: () => "mainCodex", subChatCodexThinkingAtomFamily: () => "mainThinking" }))
vi.mock("../../../lib/jotai-store", () => ({ appStore: { get: (key: string) => f.values[key] ?? false, set: (key: string, value: unknown) => { f.values[key] = value } } }))
vi.mock("../../../lib/runtime-target", () => ({ getProfileKey: () => f.profile }))
vi.mock("../../../lib/trpc", () => ({ trpcClient: { codex: { models: { query: async () => ({ models: [{ id: "child-coder/high", name: "Child High" }], defaultModelId: "child-coder/high" }) } } } }))
vi.mock("./provider-status-cache", () => ({ getProviderStatusCached: async () => { if (f.wait) await f.wait; return { providers: Object.fromEntries(["claude-code", "codex", "cursor", "kimi", "opencode", "qwen"].map(id => [id, { available: true }])), customModel: { model: "router/exact", baseUrl: "https://openrouter.ai/api" } } } }))
vi.mock("./sub-chat-provider-overrides", () => ({ pinSubChatProvider: vi.fn() }))
vi.mock("./run-replay", () => ({ startRun: async ({ input }: { input: unknown }) => { f.input = input; return { started: { runId: "run" } } }, attachRun: ({ controller }: { controller: ReadableStreamDefaultController }) => { controller.close(); return { detach: vi.fn() } }, reconnectToRun: vi.fn() }))
import { IPCChatTransport } from "./transports/ipc-chat-transport"
import { ACPChatTransport } from "./transports/acp-chat-transport"
import { AcpEngineChatTransport } from "./transports/acp-engine-transport"

async function send(kind: string, abortSignal?: AbortSignal) {
  const config = { chatId: "chat", subChatId: "sub", cwd: "/tmp/project", mode: "agent" as const }
  const transport = kind === "claude" ? new IPCChatTransport(config) : kind === "codex" ? new ACPChatTransport({ ...config, provider: "codex" }) : new AcpEngineChatTransport({ ...config, engine: kind as "cursor" })
  const stream = await transport.sendMessages({ abortSignal, messages: [{ id: "user", role: "user", parts: [{ type: "text", text: "Fixture only" }] }] })
  await stream.getReader().read()
  return f.input
}
beforeEach(() => {
  f.profile = "server/profile"; f.input = null; f.wait = null
  f.values = { mainClaude: "sonnet", mainCodex: "main/exact", mainThinking: "high", cursorModelAtom: "main[]", defaultSubagentProviderAtom: "codex", defaultSubagentModelIdAtom: "child-claude", defaultSubagentCodexModelIdAtom: "child-coder", defaultSubagentCodexThinkingAtom: "high", defaultSubagentCursorModelIdAtom: "child[]", enableTasksAtom: true }
})
describe("accepted parent turn legacy selection", () => {
  it.each(["claude", "codex", "cursor", "acp:custom"])("binds a matching child model in the actual %s send input", async kind => {
    expect(f.input).toBeNull()
    const input = await send(kind)
    expect(input.legacySubagentSelection).toEqual({ profileKey: "server/profile", provider: "codex", model: "child-coder/high" })
    expect(f.values.defaultSubagentCodexModelIdAtom).toBe("child-coder")
  })
  it("captures legacy preferences before asynchronous availability changes", async () => {
    let resolve!: () => void
    f.wait = new Promise<void>(ready => { resolve = ready })
    f.values.defaultSubagentProviderAtom = "cursor"
    const pending = send("claude")
    f.values.defaultSubagentProviderAtom = "codex"
    f.values.defaultSubagentCursorModelIdAtom = "changed[]"
    resolve()
    expect((await pending).legacySubagentSelection).toEqual({ profileKey: "server/profile", provider: "cursor", model: "child[]" })
  })
  it.each(["claude", "codex", "cursor"])("refuses %s admission after an awaited profile switch", async kind => {
    let resolve!: () => void
    f.wait = new Promise<void>(ready => { resolve = ready })
    const pending = send(kind)
    f.profile = "other/profile"; resolve()
    await expect(pending).rejects.toThrow(/профил/i)
    expect(f.input).toBeNull()
  })
})
