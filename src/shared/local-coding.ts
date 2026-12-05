import { customAcpProviderId, isCustomAcpProviderId, type CustomAcpProviderId } from "./custom-acp"
import type { OpenAICompatibleProviderId } from "./openai-compatible"

/**
 * A local OpenAI-compatible connection (Settings → Модели → «Свой сервер»)
 * driven as a coding agent: Gora wraps it in Qwen Code over ACP, so task chats
 * and managed subagents can run on it. Its provider id is an ordinary custom
 * ACP id, `acp:local-<connection>`, so every path that accepts `acp:<id>`
 * (task creation, subagent Task, routing to the ACP adapter) accepts it.
 */
export const LOCAL_CODING_AGENT_PREFIX = "local-"

/** `openai:qwen38` → `acp:local-qwen38` (lower-case, ACP id alphabet). */
export function localCodingProviderId(connectionId: OpenAICompatibleProviderId): CustomAcpProviderId {
  const slug = connectionId
    .slice("openai:".length)
    .toLowerCase()
    // i18n-ignore: id normalisation, not UI
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 56) || "server"
  return customAcpProviderId(`${LOCAL_CODING_AGENT_PREFIX}${slug}`)
}

export function isLocalCodingProviderId(value: unknown): value is CustomAcpProviderId {
  return isCustomAcpProviderId(value) && value.startsWith(`acp:${LOCAL_CODING_AGENT_PREFIX}`)
}
