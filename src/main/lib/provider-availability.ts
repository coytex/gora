import {
  AGENT_PROVIDER_IDS,
  CANONICAL_DEFAULT_PROVIDER,
  PROVIDER_LABELS,
  providerSetupMessage,
  type AcpAgentAvailability,
  type AgentProviderId,
  type ProviderAvailabilitySnapshot,
  type ProviderCredentialSource,
  type ProviderPublicStatus,
  type ProviderUnavailableReason,
} from "../../shared/provider-policy"
import { hasStoredClaudeCredential } from "./claude/credentials"
import {
  getProviderCredentialService,
  type ProviderSecrets,
} from "./provider-credentials"
import type { CursorRuntimeProbe } from "./provider-runtime"

import { isOpenRouterBaseUrl } from "../../shared/openrouter"
import { buildExtendedPath } from "./platform"
import { detectKimiCliState } from "./provider-connect/kimi"
import { isDemoMode } from "./demo"
import { specAvailability } from "./acp-agents/availability"
import { listChatAcpAgents } from "./acp-agents/chat-agents"
import { acpChatAgentState } from "../../shared/acp-chat-agents"
import { listLocalCodingAgents } from "./local-coding-agents"
import { getAcpAgentSpec } from "./acp-agents/specs"


export interface ProviderAvailabilityInputs {
  revision?: number
  secrets?: ProviderSecrets
  claudeCredentialPresent?: boolean
  codexCliConnected?: boolean
  cursorProbe?: CursorRuntimeProbe
  /** Kimi CLI: binary found and a local login/config present. */
  kimiCli?: { installed: boolean; loggedIn: boolean }
  /**
   * OpenCode and Qwen Code on their own auth (acp-agents/availability.ts), next to the OpenRouter route.
   * Omitted: they are available only through OpenRouter, as before.
   */
  nativeAcp?: Partial<Record<"opencode" | "qwen", NativeAcpStatus>>
  /** How ready every ACP agent a chat can run on is (acp-agents/chat-agents.ts); left out of a per-provider reading. */
  acpAgents?: AcpAgentAvailability[]
}

export interface NativeAcpStatus {
  installed: boolean
  available: boolean
  detail: string | null
  reason: ProviderUnavailableReason | null
}

function status(input: {
  id: AgentProviderId
  configured: boolean
  available: boolean
  source?: ProviderCredentialSource | null
  reason?: ProviderUnavailableReason | null
  detail?: string | null
}): ProviderPublicStatus {
  return {
    id: input.id,
    label: PROVIDER_LABELS[input.id],
    configured: input.configured,
    available: input.available,
    credentialSource: input.source ?? null,
    reason: input.available
      ? null
      : input.reason ?? (input.configured ? "status-unavailable" : "not-configured"),
    detail: input.detail ?? null,
  }
}

/** OpenCode / Qwen Code: through OpenRouter when Gora holds a key, else on the agent's own auth when it is installed and signed in. */
function acpNativeStatus(
  id: "opencode" | "qwen",
  openRouterConfigured: boolean,
  native: NativeAcpStatus | undefined,
): ProviderPublicStatus {
  if (openRouterConfigured) return status({ id, configured: true, available: true, source: "settings" })
  if (!native) return status({ id, configured: false, available: false, source: null })
  return status({
    id,
    configured: native.available,
    available: native.available,
    source: native.available ? "cli" : null,
    reason: native.reason,
    detail: native.detail,
  })
}

export function buildProviderAvailability(
  input: ProviderAvailabilityInputs,
): ProviderAvailabilitySnapshot {
  const secrets = input.secrets ?? {}
  const customModel = secrets.customModel
  const customConfigured = Boolean(
    customModel?.model && customModel.baseUrl && customModel.token,
  )
  const openRouterConfigured =
    customConfigured && isOpenRouterBaseUrl(customModel?.baseUrl)

  const cursorConfigured = Boolean(secrets.cursorApiKey)
  const cursorProbe = input.cursorProbe ?? {
    installed: false,
    authenticated: false,
    models: [],
    detail: "Cursor provider status is unavailable.",
  }
  // Provider visibility follows the user's Settings configuration. A live ACP
  // probe is intentionally not a startup gate: transient runtime/network
  // failures must not make a stored key look missing or reopen onboarding.
  const cursorAvailable = cursorConfigured

  const claudeConfigured =
    Boolean(input.claudeCredentialPresent) || customConfigured

  const codexConfigured = Boolean(
    secrets.codexApiKey || input.codexCliConnected,
  )

  const providers: ProviderAvailabilitySnapshot["providers"] = {
    cursor: status({
      id: "cursor",
      configured: cursorConfigured,
      available: cursorAvailable,
      source: secrets.cursorApiKey ? "settings" : null,
      reason: cursorConfigured ? null : "not-configured",
      detail:
        cursorConfigured && !cursorProbe.installed ? cursorProbe.detail : null,
    }),
    "claude-code": status({
      id: "claude-code",
      configured: claudeConfigured,
      available: claudeConfigured,
      source: customConfigured
        ? "settings"
        : input.claudeCredentialPresent
          ? "oauth"
          : null,
    }),
    codex: status({
      id: "codex",
      configured: codexConfigured,
      available: codexConfigured,
      source: secrets.codexApiKey
        ? "settings"
        : input.codexCliConnected
          ? "cli"
          : null,
    }),
    opencode: acpNativeStatus("opencode", openRouterConfigured, input.nativeAcp?.opencode),
    qwen: acpNativeStatus("qwen", openRouterConfigured, input.nativeAcp?.qwen),
    kimi: (() => {
      const installed = Boolean(input.kimiCli?.installed)
      const loggedIn = Boolean(input.kimiCli?.loggedIn)
      const apiKey = Boolean(secrets.kimi?.apiKey)
      const signedIn = loggedIn || apiKey
      return status({
        id: "kimi",
        configured: signedIn,
        available: installed && signedIn,
        source: apiKey ? "settings" : loggedIn ? "cli" : null,
        reason: !installed ? "runtime-missing" : signedIn ? null : "not-configured",
        detail: !installed
          ? "Kimi Code CLI is not installed."
          : signedIn
            ? null
            : "Not signed in to Kimi.",
      })
    })(),
  }

  return {
    revision: input.revision ?? 0,
    ...(input.acpAgents ? { acpAgents: input.acpAgents } : {}),
    canonicalDefault: CANONICAL_DEFAULT_PROVIDER,
    providers,
    availableProviderIds: AGENT_PROVIDER_IDS.filter(
      (provider) => providers[provider].available,
    ),
    openaiCompatible: (secrets.openaiCompatible ?? []).map(({ apiKey, ...provider }) => ({
      ...provider,
      models: [...provider.models],
      hasApiKey: Boolean(apiKey),
    })),
    customModel: customConfigured
      ? {
          model: customModel!.model,
          baseUrl: customModel!.baseUrl,
        }
      : null,
  }
}

async function hasClaudeCredential(): Promise<boolean> {
  try {
    return hasStoredClaudeCredential()
  } catch {
    return false
  }
}

let lastSeenCredentialRevision: number | null = null

async function hasCodexCliCredential(credentialRevision: number): Promise<boolean> {
  try {
    const {
      getCachedCodexIntegrationSnapshot,
      invalidateCodexIntegrationCache,
    } = await import("./trpc/routers/codex")
    // Settings changes may affect how Codex authenticates; re-probe then.
    if (
      lastSeenCredentialRevision !== null &&
      lastSeenCredentialRevision !== credentialRevision
    ) {
      invalidateCodexIntegrationCache()
    }
    lastSeenCredentialRevision = credentialRevision
    return (await getCachedCodexIntegrationSnapshot()).isConnected
  } catch {
    return false
  }
}

/**
 * Builds the provider availability snapshot. Pass `only` to evaluate a single
 * provider (hot per-turn path): credential sources irrelevant to it (Claude
 * OAuth lookup, `codex login status` probe) are skipped, so other providers
 * in the returned snapshot may read as unconfigured.
 */
export async function getProviderAvailability(options?: {
  only?: AgentProviderId
}): Promise<ProviderAvailabilitySnapshot> {
  const only = options?.only
  const credentialService = getProviderCredentialService()
  const revision = credentialService.revision
  const secrets = await credentialService.getSecrets()
  // Demo mode: Claude, Codex and Kimi read as signed in without looking at the
  // machine (no `codex login status`, no keychain, no ~/.kimi-code probe).
  if (isDemoMode()) {
    return buildProviderAvailability({
      revision, secrets, claudeCredentialPresent: true, codexCliConnected: true, kimiCli: { installed: true, loggedIn: true },
    })
  }
  const needsClaude = !only || only === "claude-code"
  const kimiCli = !only || only === "kimi" ? detectKimiCli() : undefined
  const openRouterHeld = Boolean(secrets.customModel?.token && isOpenRouterBaseUrl(secrets.customModel.baseUrl))
  const nativeAcp = detectNativeAcp(only, openRouterHeld)
  const acpAgents = only ? undefined : detectChatAcpAgents(openRouterHeld)
  // A stored Codex API key already makes Codex available; skip the CLI probe.
  const needsCodexCli =
    (!only || only === "codex") && !secrets.codexApiKey
  const [claudeCredentialPresent, codexCliConnected] = await Promise.all([
    needsClaude ? hasClaudeCredential() : Promise.resolve(false),
    needsCodexCli ? hasCodexCliCredential(revision) : Promise.resolve(false),
  ])
  return buildProviderAvailability({
    revision,
    secrets,
    claudeCredentialPresent,
    codexCliConnected,
    kimiCli,
    nativeAcp,
    acpAgents,
  })
}

/** Every ACP agent a chat can run on and how ready it is: cheap filesystem checks, never an agent process. */
function detectChatAcpAgents(openRouter: boolean): AcpAgentAvailability[] | undefined {
  try {
    const agents = listChatAcpAgents({ openRouter }).map((agent) => ({ id: agent.providerId, label: agent.label, state: agent.state, available: agent.available, detail: agent.detail }))
    // The owner's local models run as `acp:local-<connection>` (Qwen Code): a chat on one must not read as «not connected».
    const known = new Set(agents.map((agent) => agent.id as string))
    const locals = listLocalCodingAgents().filter((agent) => !known.has(agent.providerId))
      .map((agent) => ({ id: agent.providerId, label: agent.label, state: acpChatAgentState({ installed: agent.installed, available: agent.available }), available: agent.available, detail: agent.detail }))
    return [...agents, ...locals]
  } catch {
    // No profile open (tests, early startup): the built-in providers alone.
    return undefined
  }
}

/** OpenCode and Qwen Code on their own auth: cheap filesystem checks (binary found, login or key present). */
function detectNativeAcp(only: AgentProviderId | undefined, openRouter: boolean): ProviderAvailabilityInputs["nativeAcp"] {
  const out: NonNullable<ProviderAvailabilityInputs["nativeAcp"]> = {}
  for (const id of ["opencode", "qwen"] as const) {
    if (only && only !== id) continue
    try {
      const spec = getAcpAgentSpec(id)
      if (!spec) continue
      const state = specAvailability(spec, { openRouter })
      out[id] = { installed: state.installed, available: state.available, detail: state.detail, reason: state.reason }
    } catch {
      // No profile open (tests, early startup): the OpenRouter route alone.
    }
  }
  return out
}

/** Kimi Code CLI binary and local login, both cheap filesystem probes. */
export function detectKimiCli(): { installed: boolean; loggedIn: boolean } {
  if (isDemoMode()) return { installed: true, loggedIn: true }
  const state = detectKimiCliState({ ...process.env, PATH: buildExtendedPath(process.env.PATH) })
  return { installed: state.installed, loggedIn: state.loggedIn }
}

export class ProviderUnavailableError extends Error {
  constructor(
    readonly provider: AgentProviderId,
    readonly status: ProviderPublicStatus,
  ) {
    super(`${PROVIDER_LABELS[provider]} is unavailable. ${providerSetupMessage(status)}`)
    this.name = "ProviderUnavailableError"
  }
}

export async function assertProviderAvailable(
  provider: AgentProviderId,
  resolveAvailability: () => Promise<ProviderAvailabilitySnapshot> = () =>
    getProviderAvailability({ only: provider }),
): Promise<ProviderPublicStatus> {
  const snapshot = await resolveAvailability()
  const providerStatus = snapshot.providers[provider]
  if (!providerStatus.available) {
    throw new ProviderUnavailableError(provider, providerStatus)
  }
  return providerStatus
}

export async function getProviderRuntimeSecrets(): Promise<{
  cursorApiKey?: string
  codexApiKey?: string
  customModel?: ProviderSecrets["customModel"]
  openRouterApiKey?: string
  openRouterModel?: string
}> {
  const stored = await getProviderCredentialService().getSecrets()
  const custom = stored.customModel
  const openRouter =
    isOpenRouterBaseUrl(custom?.baseUrl) ? custom : undefined
  return {
    ...(stored.cursorApiKey
      ? { cursorApiKey: stored.cursorApiKey }
      : {}),
    ...(stored.codexApiKey
      ? { codexApiKey: stored.codexApiKey }
      : {}),
    ...(custom ? { customModel: custom } : {}),
    ...(openRouter?.token
      ? { openRouterApiKey: openRouter.token }
      : {}),
    ...(openRouter?.model
      ? { openRouterModel: openRouter.model }
      : {}),
  }
}
