/**
 * Студия: which key a provider is called with. The key saved in Студия wins; without one Gora reuses a key it already holds for
 * the same provider (an OpenRouter or OpenAI connection, the Claude Code slot when it points at OpenRouter, the OpenAI voice
 * key) so the owner does not paste it twice. Keys stay in this process: the renderer only ever gets `StudioProviderStatus`
 * (source, where it was reused from, last four characters).
 */
import { isCustomStudioProvider, studioPresetOf, type StudioKeySource, type StudioProviderId } from "../../../shared/studio"
import { isOpenRouterBaseUrl } from "../../../shared/openrouter"
import { isDemoMode } from "../demo"
import { getProviderCredentialService, type ProviderSecrets } from "../provider-credentials"

export interface ResolvedStudioKey {
  key: string
  source: Exclude<StudioKeySource, null>
  /**
   * Where a reused key lives, as a name the owner knows (his connection's own name, "Claude Code", the voice key). Names, not
   * sentences: the interface text around it comes from the language packs.
   */
  reusedFrom: string | null
}

const OPENAI_BASE_URL = "https://api.openai.com/v1"
const normalizeBase = (baseUrl: string) => baseUrl.trim().replace(/\/+$/, "").toLowerCase()

/** The reused key for a provider, from the secrets Gora already holds. Pure: the precedence lives here. */
export function reusedKey(provider: StudioProviderId, secrets: ProviderSecrets): ResolvedStudioKey | null {
  const connections = (secrets.openaiCompatible ?? []).filter((row) => row.enabled && row.apiKey)
  if (provider === "openrouter") {
    const connection = connections.find((row) => isOpenRouterBaseUrl(row.baseUrl))
    if (connection) return { key: connection.apiKey, source: "reused", reusedFrom: connection.name }
    // The one Claude Code endpoint slot: reusable only when it is OpenRouter's.
    const slot = secrets.customModel
    if (slot && isOpenRouterBaseUrl(slot.baseUrl) && slot.token) return { key: slot.token, source: "reused", reusedFrom: "Claude Code" }
    return null
  }
  if (provider === "openai") {
    const connection = connections.find((row) => normalizeBase(row.baseUrl) === OPENAI_BASE_URL)
    if (connection) return { key: connection.apiKey, source: "reused", reusedFrom: connection.name }
    if (secrets.voice?.openai) return { key: secrets.voice.openai, source: "reused", reusedFrom: "OpenAI (voice)" }
  }
  return null
}

export function resolveKeyFrom(provider: StudioProviderId, secrets: ProviderSecrets): ResolvedStudioKey | null {
  const own = secrets.studio?.[provider]
  if (own) return { key: own, source: "studio", reusedFrom: null }
  return reusedKey(provider, secrets)
}

/** The last four characters of a key, for recognition. A short key shows nothing rather than most of itself. */
export const keyTail = (key: string): string | null => (key.length >= 12 ? key.slice(-4) : null)

export interface StudioKeys {
  resolve(provider: StudioProviderId): Promise<ResolvedStudioKey | null>
  save(provider: StudioProviderId, key: string): Promise<void>
}

/** `custom`: where the keys of custom providers (added as data) are looked up; they have no reused source. */
export function createStudioKeys(custom?: { resolveKey(provider: string): Promise<ResolvedStudioKey | null> }): StudioKeys {
  const credentials = () => getProviderCredentialService()
  return {
    async resolve(provider) {
      // Demo mode holds no provider key (not even one reused from a connection): nothing in it may spend money.
      if (isDemoMode()) return null
      // A local provider has no key: the answer is an empty one, so callers can tell «keyless» from «no key saved».
      if (isCustomStudioProvider(provider)) return custom ? custom.resolveKey(provider) : null
      if (!studioPresetOf(provider)?.needsKey) return { key: "", source: "none", reusedFrom: null }
      return resolveKeyFrom(provider, await credentials().getSecrets())
    },
    save: (provider, key) => credentials().setStudioKey(provider, key),
  }
}
