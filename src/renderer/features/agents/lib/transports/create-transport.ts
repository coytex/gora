import { isCustomAcpProviderId, type CustomAcpProviderId } from "../../../../../shared/custom-acp"
import { isOpenAICompatibleProviderId } from "../../../../../shared/openai-compatible"
import type { ChatProviderId } from "../../../../../shared/provider-policy"
import { ACPChatTransport } from "./acp-chat-transport"
import { AcpEngineChatTransport, isAcpEngineId } from "./acp-engine-transport"
import { IPCChatTransport } from "./ipc-chat-transport"
import { OpenAICompatibleChatTransport } from "./openai-compatible-chat-transport"
import { RunChatTransport, type RunChatTransportConfig } from "./run-chat-transport"
import { readSubChatMode } from "../sub-chat-state"

/** Everything a sub-chat can run on: a selectable provider or a custom ACP agent. */
export type TransportProviderId = ChatProviderId | CustomAcpProviderId

export type CreateTransportOptions = RunChatTransportConfig & {
  provider: TransportProviderId
}

export type AnyRunChatTransport =
  | IPCChatTransport
  | ACPChatTransport
  | AcpEngineChatTransport
  | OpenAICompatibleChatTransport

/**
 * The one place a provider id becomes a transport. The wire API is the same
 * for all of them (`runs.start` / `runs.attach`); only the engine input and
 * per-chunk handling differ.
 */
export function createTransport({ provider, ...options }: CreateTransportOptions): AnyRunChatTransport {
  const config: RunChatTransportConfig = {
    ...options,
    // The sub-chat's live mode, so a toggle after creation applies to the next turn.
    readMode: options.readMode ?? (() => readSubChatMode(options.chatId, options.subChatId)),
  }
  if (isCustomAcpProviderId(provider)) return new AcpEngineChatTransport({ ...config, engine: provider })
  if (isOpenAICompatibleProviderId(provider)) return new OpenAICompatibleChatTransport({ ...config, providerId: provider })
  if (provider === "codex") return new ACPChatTransport({ ...config, provider: "codex" })
  if (isAcpEngineId(provider)) return new AcpEngineChatTransport({ ...config, engine: provider })
  return new IPCChatTransport(config)
}

/** The provider id a Chat's transport runs on, or null for a foreign transport. */
export function transportProvider(transport: unknown): string | null {
  return transport instanceof RunChatTransport ? transport.provider : null
}
