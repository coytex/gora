import type { AcpChatAgentState } from "./acp-chat-agents"
import { isCustomAcpProviderId, type CustomAcpProviderId } from "./custom-acp"
import { isOpenAICompatibleProviderId, type OpenAICompatibleProviderId, type PublicOpenAICompatibleProvider } from "./openai-compatible"

export const AGENT_PROVIDER_IDS = [
  "cursor",
  "claude-code",
  "codex",
  "opencode",
  "qwen",
  "kimi",
] as const

export type AgentProviderId = (typeof AGENT_PROVIDER_IDS)[number]

/** A chat runs on a built-in engine, a local connection or an ACP agent (`acp:<id>`: Antigravity, Grok, the owner's own). */
export type ChatProviderId = AgentProviderId | OpenAICompatibleProviderId | CustomAcpProviderId

export const CANONICAL_DEFAULT_PROVIDER = "cursor" satisfies AgentProviderId

export type ProviderCredentialSource =
  | "settings"
  | "oauth"
  | "cli"

export type ProviderUnavailableReason =
  | "not-configured"
  | "runtime-missing"
  | "credential-rejected"
  | "status-unavailable"

export interface ProviderPublicStatus {
  id: AgentProviderId
  label: string
  configured: boolean
  available: boolean
  credentialSource: ProviderCredentialSource | null
  reason: ProviderUnavailableReason | null
  detail: string | null
}

/** One ACP agent a chat can run on (OpenCode, Qwen Code, Antigravity, Grok, the owner's own): how ready it is. */
export interface AcpAgentAvailability {
  /** The chat's provider id: `opencode`, `qwen` or `acp:<id>`. */
  id: string
  label: string
  state: AcpChatAgentState
  available: boolean
  detail: string | null
}

export interface ProviderAvailabilitySnapshot {
  revision: number
  /** ACP agents by how ready they are; absent on a per-provider (`only`) reading and on an older server. */
  acpAgents?: AcpAgentAvailability[]
  openaiCompatible?: PublicOpenAICompatibleProvider[]
  canonicalDefault: typeof CANONICAL_DEFAULT_PROVIDER
  providers: Record<AgentProviderId, ProviderPublicStatus>
  availableProviderIds: AgentProviderId[]
  customModel: {
    model: string
    baseUrl: string
  } | null
}

export const PROVIDER_LABELS: Record<AgentProviderId, string> = {
  cursor: "Cursor",
  "claude-code": "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  qwen: "Qwen Code",
  kimi: "Kimi CLI",
}

export function isAgentProviderId(value: unknown): value is AgentProviderId {
  return (
    typeof value === "string" &&
    (AGENT_PROVIDER_IDS as readonly string[]).includes(value)
  )
}

export function isProviderAvailable(
  snapshot: ProviderAvailabilitySnapshot | null | undefined,
  provider: AgentProviderId,
): boolean {
  return snapshot?.providers[provider]?.available === true
}

export function getSelectableProviderIds(
  snapshot: ProviderAvailabilitySnapshot | null | undefined,
): AgentProviderId[] {
  if (!snapshot) return []
  return AGENT_PROVIDER_IDS.filter(
    (provider) => snapshot.providers[provider]?.available === true,
  )
}

/**
 * New work always prefers the explicit Settings choice when it is usable.
 * If that choice disappeared, Cursor is the canonical fallback, followed by
 * another explicitly configured provider. No unavailable provider is chosen.
 */
export function resolveProviderForNewWork(
  preferred: AgentProviderId | null | undefined,
  snapshot: ProviderAvailabilitySnapshot | null | undefined,
): AgentProviderId | null {
  if (!snapshot) return null
  if (preferred && isProviderAvailable(snapshot, preferred)) return preferred
  if (isProviderAvailable(snapshot, CANONICAL_DEFAULT_PROVIDER)) {
    return CANONICAL_DEFAULT_PROVIDER
  }
  return getSelectableProviderIds(snapshot)[0] ?? null
}

export function providerSetupMessage(
  status: ProviderPublicStatus | null | undefined,
): string {
  if (!status || status.reason === "not-configured") {
    return "Connect this provider in Settings → Providers."
  }
  if (status.reason === "runtime-missing") {
    return status.detail
      ? `${status.detail} Open Settings → Providers for setup.`
      : "Install the provider runtime, then open Settings → Providers."
  }
  if (status.reason === "credential-rejected") {
    return status.detail
      ? `${status.detail} Update this provider in Settings → Providers.`
      : "Update this provider's credentials in Settings → Providers."
  }
  return status.detail
    ? `${status.detail} Open Settings → Providers to retry.`
    : "Provider status is unavailable. Open Settings → Providers to retry."
}

export function isChatProviderId(value: unknown): value is ChatProviderId {
  return isAgentProviderId(value) || isOpenAICompatibleProviderId(value) || isCustomAcpProviderId(value)
}

export function getSelectableChatProviderIds(
  snapshot: ProviderAvailabilitySnapshot | null | undefined,
): ChatProviderId[] {
  return [
    ...getSelectableProviderIds(snapshot),
    ...(snapshot?.openaiCompatible ?? [])
      .filter((provider) => provider.enabled)
      .map((provider) => provider.id),
    // The registry and the owner's ACP agents; opencode and qwen are already counted above.
    ...(snapshot?.acpAgents ?? [])
      .filter((agent) => agent.available && isCustomAcpProviderId(agent.id))
      .map((agent) => agent.id as CustomAcpProviderId),
  ]
}

export function resolveChatProviderForNewWork(
  preferred: ChatProviderId | null | undefined,
  snapshot: ProviderAvailabilitySnapshot | null | undefined,
): ChatProviderId | null {
  const selectable = getSelectableChatProviderIds(snapshot)
  if (preferred && selectable.includes(preferred)) return preferred
  return resolveProviderForNewWork(null, snapshot) ?? selectable[0] ?? null
}
