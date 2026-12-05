/**
 * Local OpenAI-compatible connections as coding agents. Each enabled
 * connection (Settings → Модели → «Свой сервер») becomes a virtual custom ACP
 * agent `acp:local-<connection>` that runs Qwen Code against the connection's
 * base URL, with the task's model passed per launch. Nothing is stored: the
 * agents follow the connections. A real custom ACP agent with the same id
 * (Settings → ACP Agents) always wins.
 */
import type { CustomAcpProviderId } from "../../shared/custom-acp"
import { isLocalCodingProviderId, localCodingProviderId } from "../../shared/local-coding"
import type { OpenAICompatibleProviderId } from "../../shared/openai-compatible"
import { findCommandPath } from "./provider-connect/command-path"
import { getProviderCredentialService, type ProviderSecrets, type StoredOpenAICompatibleProvider } from "./provider-credentials"

export const QWEN_CODE_NPM_PACKAGE = "@qwen-code/qwen-code@latest"

export interface LocalCodingAgent {
  /** Agent id without the `acp:` prefix (`local-qwen38`). */
  id: string
  providerId: CustomAcpProviderId
  connectionId: OpenAICompatibleProviderId
  label: string
  baseUrl: string
  /** Saved model ids of the connection (Settings); discovery may add more. */
  models: string[]
  /** The connection's default model (or its first saved one). */
  model: string | null
  enabled: boolean
  installed: boolean
  available: boolean
  detail: string | null
}

export interface ResolvedLocalCodingAgent {
  providerId: CustomAcpProviderId
  connectionId: OpenAICompatibleProviderId
  label: string
  command: string
  args: string[]
  env: Record<string, string>
  model: string
  baseUrl: string
}

/** `qwen --acp` when installed, otherwise `npx -y @qwen-code/qwen-code`. */
export function qwenCodeLauncher(envPath: string = process.env.PATH ?? ""): { command: string; args: string[] } | null {
  const base = ["--acp", "--auth-type", "openai"]
  const qwen = findCommandPath("qwen", envPath)
  if (qwen) return { command: qwen, args: base }
  const npx = findCommandPath("npx", envPath)
  if (npx) return { command: npx, args: ["-y", QWEN_CODE_NPM_PACKAGE, ...base] }
  return null
}

function toAgent(connection: StoredOpenAICompatibleProvider, launcherFound: boolean): LocalCodingAgent {
  const providerId = localCodingProviderId(connection.id)
  return {
    id: providerId.slice("acp:".length),
    providerId,
    connectionId: connection.id,
    label: `${connection.name} · Qwen Code`,
    baseUrl: connection.baseUrl,
    models: [...connection.models],
    model: connection.defaultModel ?? connection.models[0] ?? null,
    enabled: connection.enabled,
    installed: launcherFound,
    available: connection.enabled && launcherFound,
    detail: !connection.enabled
      ? "This local connection is disabled in Settings → Models."
      : launcherFound
        ? null
        : "Qwen Code is needed to run this local model as a coding agent: neither `qwen` nor `npx` was found on PATH.",
  }
}

/** Every local connection as a coding agent (enabled or not, for honest catalogs). */
export function listLocalCodingAgents(
  secrets: ProviderSecrets = getProviderCredentialService().peekSecrets(),
  launcherFound: boolean = qwenCodeLauncher() !== null,
): LocalCodingAgent[] {
  const seen = new Set<string>()
  const agents: LocalCodingAgent[] = []
  for (const connection of secrets.openaiCompatible ?? []) {
    const agent = toAgent(connection, launcherFound)
    // Two connections that normalise to one id: the first keeps it.
    if (seen.has(agent.providerId)) continue
    seen.add(agent.providerId)
    agents.push(agent)
  }
  return agents
}

export function getLocalCodingAgent(
  providerId: string,
  secrets: ProviderSecrets = getProviderCredentialService().peekSecrets(),
): LocalCodingAgent | null {
  if (!isLocalCodingProviderId(providerId)) return null
  return listLocalCodingAgents(secrets).find(agent => agent.providerId === providerId) ?? null
}

/** Launch config of an enabled local coding agent; throws a readable error otherwise. */
export function resolveLocalCodingAgent(
  providerId: string,
  secrets: ProviderSecrets = getProviderCredentialService().peekSecrets(),
  envPath: string = process.env.PATH ?? "",
): ResolvedLocalCodingAgent {
  if (!isLocalCodingProviderId(providerId)) throw new Error(`Unknown local coding agent: ${providerId}`)
  const connection = (secrets.openaiCompatible ?? []).find(item => localCodingProviderId(item.id) === providerId)
  if (!connection) throw new Error(`${providerId}: its local model connection no longer exists. Check Settings → Models.`)
  if (!connection.enabled) throw new Error(`${connection.name} is disabled in Settings → Models.`)
  const launcher = qwenCodeLauncher(envPath)
  if (!launcher) {
    throw new Error(`${connection.name}: Qwen Code is not installed (neither \`qwen\` nor \`npx\` on PATH).`)
  }
  return {
    providerId,
    connectionId: connection.id,
    label: `${connection.name} · Qwen Code`,
    command: launcher.command,
    // The base URL is not a secret; the key travels in the environment only.
    args: [...launcher.args, "--openai-base-url", connection.baseUrl],
    env: {
      OPENAI_BASE_URL: connection.baseUrl,
      OPENAI_API_KEY: connection.apiKey || "local",
    },
    model: connection.defaultModel ?? connection.models[0] ?? "",
    baseUrl: connection.baseUrl,
  }
}
