/**
 * OpenRouter credentials are stored with the Anthropic-compatible base URL
 * (`https://openrouter.ai/api`, used by Claude Code) by the renderer, while
 * older builds and the ACP engines use the OpenAI-style `/api/v1`. Both mean
 * "this custom-model slot holds an OpenRouter key".
 */
export function isOpenRouterBaseUrl(baseUrl: string | null | undefined): boolean {
  if (!baseUrl) return false
  const normalized = baseUrl.trim().replace(/\/+$/, "").toLowerCase()
  return normalized === "https://openrouter.ai/api" || normalized === "https://openrouter.ai/api/v1"
}
