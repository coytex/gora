import { isOpenRouterBaseUrl } from "../../../../shared/openrouter"
import type { ProviderAvailabilitySnapshot } from "../../../../shared/provider-policy"

/** OpenCode and Qwen Code: the built-in ACP engines that can also run on OpenRouter models. */
export function isOpenRouterCapableEngine(provider: string): provider is "opencode" | "qwen" {
  return provider === "opencode" || provider === "qwen"
}

/** Gora holds an OpenRouter key: OpenCode and Qwen Code then run on the OpenRouter model of the Models settings. */
export function openRouterRouteActive(snapshot: Pick<ProviderAvailabilitySnapshot, "customModel"> | null | undefined): boolean {
  return Boolean(snapshot?.customModel && isOpenRouterBaseUrl(snapshot.customModel.baseUrl))
}

/**
 * An ACP agent that runs on its own models, picked from the list the agent itself gave: Antigravity, Grok, an owner's
 * agent, and OpenCode / Qwen Code when there is no OpenRouter key. False for the built-in engines on the OpenRouter route.
 */
export function usesOwnAcpModels(provider: string, snapshot: Pick<ProviderAvailabilitySnapshot, "customModel"> | null | undefined): boolean {
  if (provider.startsWith("acp:")) return true
  return isOpenRouterCapableEngine(provider) && !openRouterRouteActive(snapshot)
}
