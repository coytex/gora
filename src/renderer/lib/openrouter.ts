/**
 * OpenRouter integration helpers.
 *
 * Claude Code talks to OpenRouter through its Anthropic-compatible endpoint
 * ("Anthropic Skin"). The base URL must NOT have the /v1 suffix - that breaks
 * the Claude protocol with model-not-found errors.
 */

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api"
export const OPENROUTER_DEFAULT_MODEL = "anthropic/claude-sonnet-5"

export type OpenRouterModel = {
  id: string
  name: string
  contextLength: number | null
}

export function isValidOpenRouterKey(key: string): boolean {
  const trimmed = key.trim()
  return trimmed.startsWith("sk-or-") && trimmed.length > 20
}

// Module-level cache so multiple screens don't refetch the catalog
let cachedModels: OpenRouterModel[] | null = null

export async function fetchOpenRouterModels(): Promise<OpenRouterModel[]> {
  if (cachedModels) return cachedModels

  const response = await fetch("https://openrouter.ai/api/v1/models")
  if (!response.ok) {
    throw new Error(`Failed to fetch models: ${response.status}`)
  }

  const json = (await response.json()) as {
    data?: Array<{ id?: string; name?: string; context_length?: number }>
  }

  const models = (json.data ?? [])
    .filter((m): m is { id: string; name?: string; context_length?: number } =>
      typeof m.id === "string" && m.id.length > 0,
    )
    .map((m) => ({
      id: m.id,
      name: m.name || m.id,
      contextLength: typeof m.context_length === "number" ? m.context_length : null,
    }))
    // Anthropic models first (Claude Code works best with them), then alphabetically
    .sort((a, b) => {
      const aAnthropic = a.id.startsWith("anthropic/") ? 0 : 1
      const bAnthropic = b.id.startsWith("anthropic/") ? 0 : 1
      if (aAnthropic !== bAnthropic) return aAnthropic - bAnthropic
      return a.id.localeCompare(b.id)
    })

  cachedModels = models
  return models
}

/**
 * Short human label for a model id: "anthropic/claude-sonnet-5" -> "claude-sonnet-5"
 */
export function openRouterShortLabel(modelId: string): string {
  const slashIndex = modelId.indexOf("/")
  return slashIndex >= 0 ? modelId.slice(slashIndex + 1) : modelId
}

export function formatContextLength(tokens: number): string {
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`
  }
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`
  return String(tokens)
}
