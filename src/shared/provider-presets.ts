/**
 * Providers that can be added from Settings → Провайдеры in a few clicks.
 * A plain data list: the add dialog and the drawer read these fields and
 * nothing else; there is no per-vendor code anywhere.
 *
 * `baseUrl` is the OpenAI-compatible API root (GET {baseUrl}/models, POST
 * {baseUrl}/chat/completions). `anthropicBaseUrl`, when set, is the same
 * service's Anthropic Messages endpoint: the drawer then offers «Использовать
 * для Claude Code», which stores it in the Claude Code endpoint slot
 * (customModel) with the same key.
 */
import type { ProviderBrandId } from "./provider-brands"

export type ProviderPresetGroup = "key" | "own-server"

export interface ProviderPreset {
  id: string
  /** Proper name; not translated. */
  name: string
  group: ProviderPresetGroup
  baseUrl: string
  /** The service's Anthropic Messages endpoint (a Claude Code base URL), when it has one. */
  anthropicBaseUrl?: string
  /** What the key looks like, shown as the field's placeholder. */
  keyHint?: string
  /** Typical key prefix; a mismatch is a hint, never an error. */
  keyPrefix?: string
  /** Where to get a key. */
  docsUrl?: string
  /** The service needs no key (a server on this machine or network). */
  keyOptional?: boolean
  /** Extra words the dialog search matches. */
  keywords?: string
  /** Brand mark shown on its tile; none means a monogram (no logo is vendored for it). */
  icon?: ProviderBrandId
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  { id: "openai", name: "OpenAI", group: "key", baseUrl: "https://api.openai.com/v1", keyHint: "sk-…", keyPrefix: "sk-", docsUrl: "https://platform.openai.com/api-keys", keywords: "gpt chatgpt", icon: "openai" },
  { id: "openrouter", name: "OpenRouter", group: "key", baseUrl: "https://openrouter.ai/api/v1", anthropicBaseUrl: "https://openrouter.ai/api", keyHint: "sk-or-…", keyPrefix: "sk-or-", docsUrl: "https://openrouter.ai/keys", keywords: "router", icon: "openrouter" },
  { id: "outrun", name: "Outrun", group: "key", baseUrl: "https://api.outrun.to/v1", anthropicBaseUrl: "https://api.outrun.to", keyHint: "sk-…", docsUrl: "https://outrun.to", keywords: "reseller" },
  { id: "moonshot", name: "Kimi / Moonshot", group: "key", baseUrl: "https://api.moonshot.ai/v1", keyHint: "sk-…", keyPrefix: "sk-", docsUrl: "https://platform.moonshot.ai/console/api-keys", keywords: "kimi moonshot", icon: "kimi" },
  { id: "deepseek", name: "DeepSeek", group: "key", baseUrl: "https://api.deepseek.com/v1", keyHint: "sk-…", keyPrefix: "sk-", docsUrl: "https://platform.deepseek.com/api_keys", icon: "deepseek" },
  { id: "groq", name: "Groq", group: "key", baseUrl: "https://api.groq.com/openai/v1", keyHint: "gsk_…", keyPrefix: "gsk_", docsUrl: "https://console.groq.com/keys", icon: "groq" },
  { id: "together", name: "Together", group: "key", baseUrl: "https://api.together.xyz/v1", keyHint: "…", docsUrl: "https://api.together.ai/settings/api-keys", icon: "together" },
  { id: "mistral", name: "Mistral", group: "key", baseUrl: "https://api.mistral.ai/v1", keyHint: "…", docsUrl: "https://console.mistral.ai/api-keys", icon: "mistral" },
  { id: "google", name: "Google Gemini", group: "key", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", keyHint: "AIza…", keyPrefix: "AIza", docsUrl: "https://aistudio.google.com/apikey", keywords: "gemini google ai studio", icon: "gemini" },
  { id: "ollama", name: "Ollama", group: "own-server", baseUrl: "http://localhost:11434/v1", keyOptional: true, docsUrl: "https://ollama.com", icon: "ollama" },
  { id: "lmstudio", name: "LM Studio", group: "own-server", baseUrl: "http://localhost:1234/v1", keyOptional: true, docsUrl: "https://lmstudio.ai", keywords: "lm studio", icon: "lmstudio" },
  { id: "llamacpp", name: "llama.cpp / vLLM", group: "own-server", baseUrl: "http://localhost:8080/v1", keyOptional: true, keywords: "llama.cpp llamacpp vllm sglang", icon: "vllm" },
] as const

/** «Другой, по URL»: an empty preset, the user types the address. */
export const CUSTOM_PRESET_ID = "custom"

export function getProviderPreset(id: string | null | undefined): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find(preset => preset.id === id)
}

/** The preset a stored base URL belongs to (so a provider added before presets existed still shows its logo and Claude Code option). */
export function presetForBaseUrl(baseUrl: string): ProviderPreset | undefined {
  const normalized = baseUrl.replace(/\/+$/, "").toLowerCase()
  return PROVIDER_PRESETS.find(preset => preset.baseUrl.toLowerCase() === normalized)
}

/** A key that does not look like the preset's usual one: a hint, since resellers and proxies use their own formats. */
export function keyLooksUnusual(preset: ProviderPreset | undefined, key: string): boolean {
  const value = key.trim()
  return !!preset?.keyPrefix && value.length > 0 && !value.startsWith(preset.keyPrefix)
}
