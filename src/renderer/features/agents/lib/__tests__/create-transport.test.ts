import { beforeEach, describe, expect, it, vi } from "vitest"

// createTransport is the one place a provider id becomes a transport. These
// tests pin the mapping, the custom-ACP branch the second hand-written copy
// had lost, the provider round trip the Chat cache relies on, and the live
// mode read that every engine shares through the base class.
const f = vi.hoisted(() => ({ input: null as any, mode: undefined as "plan" | "agent" | undefined, pinned: [] as string[], acpModels: {} as Record<string, string>, customModel: null as null | { model: string; baseUrl: string } }))
vi.mock("../../../../lib/trpc", () => ({ trpcClient: { runs: { cancel: { mutate: vi.fn() } }, codex: { models: { query: async () => ({ models: [], defaultModelId: "" }) } } } }))
vi.mock("../../../../lib/atoms", () => Object.fromEntries(["claudeLoginModalConfigAtom", "agentsLoginModalOpenAtom", "enableTasksAtom", "extendedThinkingEnabledAtom", "historyEnabledAtom", "sessionInfoAtom", "codexLoginModalOpenAtom", "cursorModelAtom", "acpAgentModelAtom"].map((key) => [key, key])))
vi.mock("../../atoms", () => ({ askUserQuestionResultsAtom: "questions", compactingSubChatsAtom: "compacting", expiredUserQuestionsAtom: "expired", pendingAuthRetryMessageAtom: "retry", pendingUserQuestionsAtom: "pending", subChatModelIdAtomFamily: () => "mainClaude", subChatCodexModelIdAtomFamily: () => "mainCodex", subChatCodexThinkingAtomFamily: () => "mainThinking" }))
vi.mock("../../../../lib/jotai-store", () => ({ appStore: { get: (key: string) => (key === "mainClaude" ? "sonnet" : key === "mainCodex" || key === "cursorModelAtom" ? "" : key === "acpAgentModelAtom" ? f.acpModels : key === "mainThinking" ? "high" : false), set: vi.fn() } }))
vi.mock("../sub-chat-state", () => ({ readSubChatMode: (_chatId: string, subChatId: string) => (subChatId === "sub" ? f.mode : undefined) }))
vi.mock("../provider-status-cache", () => ({ getProviderStatusCached: async () => ({ providers: Object.fromEntries(["claude-code", "codex", "cursor", "kimi", "opencode", "qwen"].map((id) => [id, { available: true }])), customModel: f.customModel }) }))
vi.mock("../sub-chat-provider-overrides", () => ({ pinSubChatProvider: (_subChatId: string, provider: string) => { f.pinned.push(provider) } }))
vi.mock("../legacy-subagent-selection", () => ({ captureLegacySubagentSelection: () => ({ profileKey: "local" }), prepareLegacySubagentSelection: async () => ({ profileKey: "local", provider: "cursor", model: "default[]" }), assertLegacySubagentProfile: () => {} }))
vi.mock("../run-replay", () => ({
  startRun: async ({ input }: { input: unknown }) => { f.input = input; return { started: { runId: "run", status: "accepted", lastSeq: 0 }, clientMessageId: "user" } },
  attachRun: ({ controller }: { controller: ReadableStreamDefaultController }) => { controller.close(); return { detach: vi.fn() } },
  reconnectToRun: vi.fn(),
}))

import { createTransport, transportProvider } from "../transports/create-transport"
import { IPCChatTransport } from "../transports/ipc-chat-transport"
import { ACPChatTransport } from "../transports/acp-chat-transport"
import { AcpEngineChatTransport } from "../transports/acp-engine-transport"
import { OpenAICompatibleChatTransport } from "../transports/openai-compatible-chat-transport"
import { RunChatTransport } from "../transports/run-chat-transport"

const base = { chatId: "chat", subChatId: "sub", cwd: "/tmp/project", projectPath: "/tmp/project", mode: "agent" as const }

beforeEach(() => {
  f.input = null
  f.mode = undefined
  f.pinned = []
  f.acpModels = {}
  f.customModel = null
})

describe("createTransport", () => {
  it.each([
    ["claude-code", IPCChatTransport],
    ["codex", ACPChatTransport],
    ["opencode", AcpEngineChatTransport],
    ["qwen", AcpEngineChatTransport],
    ["cursor", AcpEngineChatTransport],
    ["kimi", AcpEngineChatTransport],
    ["openai:local", OpenAICompatibleChatTransport],
  ] as const)("maps %s to its engine and reports it back as the run provider", (provider, Klass) => {
    const transport = createTransport({ ...base, provider })
    expect(transport).toBeInstanceOf(Klass)
    expect(transport).toBeInstanceOf(RunChatTransport)
    expect(transport.provider).toBe(provider)
    expect(transportProvider(transport)).toBe(provider)
  })

  it("keeps the custom ACP agent branch: acp:<id> runs on the engine transport under its own id", () => {
    const transport = createTransport({ ...base, provider: "acp:my-agent" })
    expect(transport).toBeInstanceOf(AcpEngineChatTransport)
    expect((transport as AcpEngineChatTransport).engine).toBe("acp:my-agent")
    expect(transportProvider(transport)).toBe("acp:my-agent")
  })

  it("does not recognise a foreign transport as one of ours", () => {
    expect(transportProvider({ provider: "claude-code" })).toBeNull()
    expect(transportProvider(undefined)).toBeNull()
  })

  it("sends the sub-chat's live mode, falling back to the creation mode", async () => {
    const send = async (provider: "claude-code" | "codex" | "cursor") => {
      const transport = createTransport({ ...base, provider })
      const stream = await transport.sendMessages({ messages: [{ id: "user", role: "user", parts: [{ type: "text", text: "Fixture only" }] }] })
      await stream.getReader().read()
      return f.input
    }
    expect((await send("claude-code")).mode).toBe("agent")
    f.mode = "plan"
    expect((await send("claude-code")).mode).toBe("plan")
    expect((await send("codex")).mode).toBe("plan")
    expect((await send("cursor")).mode).toBe("plan")
  })

  it("pins the provider on the first send, ACP agents (Antigravity, Grok, the owner's own) included: they are selectable now", async () => {
    const messages = [{ id: "user", role: "user" as const, parts: [{ type: "text" as const, text: "Fixture only" }] }]
    await (await createTransport({ ...base, provider: "codex" }).sendMessages({ messages })).getReader().read()
    await (await createTransport({ ...base, provider: "acp:custom" }).sendMessages({ messages })).getReader().read()
    expect(f.pinned).toEqual(["codex", "acp:custom"])
  })

  describe("the model of an ACP agent that runs on its own models", () => {
    const messages = [{ id: "user", role: "user" as const, parts: [{ type: "text" as const, text: "Fixture only" }] }]
    const send = async (provider: string) => {
      const transport = createTransport({ ...base, provider: provider as never })
      await (await transport.sendMessages({ messages })).getReader().read()
      return f.input
    }

    it("sends the model picked for a registry or own agent, and none (the agent's default) when nothing was picked", async () => {
      expect("model" in (await send("acp:grok"))).toBe(false)
      f.acpModels = { "acp:grok": "  grok-build " , "acp:antigravity": "gemini-3" }
      expect((await send("acp:grok")).model).toBe("grok-build")
      expect((await send("acp:antigravity")).model).toBe("gemini-3")
      expect("model" in (await send("acp:my-agent"))).toBe(false)
    })

    it("OpenCode and Qwen Code without an OpenRouter key start on their own model; they no longer refuse for lack of OpenRouter", async () => {
      expect("model" in (await send("opencode"))).toBe(false)
      f.acpModels = { opencode: "opencode/big-pickle" }
      expect((await send("opencode")).model).toBe("opencode/big-pickle")
    })

    it("with an OpenRouter key they keep the OpenRouter model of the Models settings, not the per-agent pick", async () => {
      f.customModel = { model: "anthropic/claude-x", baseUrl: "https://openrouter.ai/api/v1" }
      f.acpModels = { qwen: "ignored-own-model" }
      expect((await send("qwen")).model).toBe("anthropic/claude-x")
    })
  })

  it("lets a caller supply its own mode reader", async () => {
    const transport = createTransport({ ...base, provider: "claude-code", readMode: () => "plan" })
    const stream = await transport.sendMessages({ messages: [{ id: "user", role: "user", parts: [{ type: "text", text: "Fixture only" }] }] })
    await stream.getReader().read()
    expect(f.input.mode).toBe("plan")
  })
})
