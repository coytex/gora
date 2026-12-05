/**
 * Which brand mark a provider shows. Pure text matching, no UI: the renderer maps an id
 * to a vendored logo (components/ui/brand-icons.tsx); anything not recognised gets a monogram.
 */
export const PROVIDER_BRAND_IDS = [
  "anthropic", "openai", "kimi", "cursor", "openrouter", "deepseek", "groq", "together", "mistral",
  "gemini", "gemma", "ollama", "lmstudio", "vllm", "qwen", "liquid", "xai", "zhipu", "minimax", "meta",
] as const
export type ProviderBrandId = (typeof PROVIDER_BRAND_IDS)[number]

const RULES: ReadonlyArray<readonly [ProviderBrandId, RegExp]> = [
  ["openrouter", /openrouter/],
  ["anthropic", /claude|anthropic/],
  ["openai", /codex|openai|chatgpt|\bgpt|\bo[134]-/],
  ["kimi", /kimi|moonshot/],
  ["cursor", /cursor/],
  ["deepseek", /deepseek/],
  ["groq", /\bgroq/],
  ["together", /together/],
  ["mistral", /mistral|mixtral|codestral|devstral|ministral/],
  ["gemma", /gemma/],
  ["gemini", /gemini|google/],
  ["ollama", /ollama/],
  ["lmstudio", /lm[ -]?studio/],
  ["vllm", /vllm/],
  ["qwen", /qwen|qwq/],
  ["liquid", /\blfm|liquid/],
  ["xai", /\bxai\b|grok/],
  ["zhipu", /\bglm|zhipu|chatglm|\bz\.ai/],
  ["minimax", /minimax|\babab/],
  ["meta", /llama|\bmeta\b/],
]

/** The brand named in free text (a provider name, host, command or model id), or null. llama.cpp is a runtime, not Meta. */
export function brandFromText(...parts: Array<string | null | undefined>): ProviderBrandId | null {
  const text = parts.filter(Boolean).join(" ").toLowerCase().replace(/llama[ .-]?cpp/g, " ")
  if (!text.trim()) return null
  for (const [id, pattern] of RULES) if (pattern.test(text)) return id
  return null
}

/**
 * Студия's local providers are not brands: they get a plain glyph (a server, a laptop). The renderer draws them from
 * `LocalProviderGlyphs` in components/ui/brand-icons.tsx.
 */
export const LOCAL_PROVIDER_GLYPH_IDS = ["local-server", "local-mac"] as const
export type LocalProviderGlyphId = (typeof LOCAL_PROVIDER_GLYPH_IDS)[number]
export const isLocalProviderGlyph = (id: string): id is LocalProviderGlyphId => (LOCAL_PROVIDER_GLYPH_IDS as readonly string[]).includes(id)

/** The brand a Студия provider shows; null for a local provider (use its glyph) or an unknown one. */
export function studioProviderBrand(id: string): ProviderBrandId | null {
  return isLocalProviderGlyph(id) ? null : brandFromText(id)
}

/** One capital letter for a tile without a logo (first letter or digit of the name). */
export function monogramOf(name: string | null | undefined): string {
  const match = (name ?? "").match(/[\p{L}\p{N}]/u)
  return match ? match[0].toUpperCase() : "?"
}
