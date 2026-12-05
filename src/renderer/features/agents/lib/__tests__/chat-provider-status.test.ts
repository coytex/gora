import { describe, expect, it } from "vitest"
import { chatProviderStatus } from "../chat-provider"
import { localCodingProviderId } from "../../../../../shared/local-coding"
import type { ChatProviderId, ProviderAvailabilitySnapshot } from "../../../../../shared/provider-policy"

const connection = (enabled: boolean) => ({ id: "openai:qwen38", name: "Мой сервер", baseUrl: "http://x/v1", enabled, models: ["qwen"], defaultModel: "qwen" })
const snapshot = (over: Record<string, unknown>) => ({ revision: 1, providers: {}, openaiCompatible: [connection(true)], ...over }) as unknown as ProviderAvailabilitySnapshot

describe("the chat gate for a local model that runs as a coding agent (acp:local-…)", () => {
  const id = localCodingProviderId("openai:qwen38") as ChatProviderId

  it("is connected while its connection is enabled, even when the snapshot lists no wrapper (an agent on it must answer)", () => {
    expect(chatProviderStatus(snapshot({ acpAgents: [] }), id)).toMatchObject({ id, label: "Мой сервер", available: true })
    expect(chatProviderStatus(snapshot({}), id)?.available).toBe(true)
  })

  it("is unavailable when the connection is switched off, and unknown when there is no such connection", () => {
    expect(chatProviderStatus(snapshot({ openaiCompatible: [connection(false)] }), id)?.available).toBe(false)
    expect(chatProviderStatus(snapshot({ openaiCompatible: [] }), id)).toBeUndefined()
  })

  it("prefers the snapshot's own ACP entry when it has one", () => {
    expect(chatProviderStatus(snapshot({ acpAgents: [{ id, label: "Qwen Code", state: "ready", available: false, detail: "нет qwen" }] }), id)).toMatchObject({ label: "Qwen Code", available: false })
  })
})
