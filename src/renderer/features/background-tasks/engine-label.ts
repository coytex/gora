/**
 * The engine a subagent runs on, as one short line: «Claude · Fable 5.2», «Kimi · K2», «DeepSeek V4 Pro». Pure.
 * Unknown model: the provider alone. The provider is left out when the model's name already says it.
 */
import { modelVariantLabel, parseModelVariant } from "../../../shared/model-config"
import { translate } from "../../lib/i18n"
import { PROVIDER_SHORT_LABEL } from "../project-orchestrator/task-status"

export function providerLabel(provider: string): string {
  return PROVIDER_SHORT_LABEL[provider] ?? provider.replace(/^(acp|openai):/, "")
}

/** Model families the app has display names for; anything else keeps its id. */
const KNOWN_FAMILY = /opus|sonnet|haiku|fable|claude|gpt|^o\d|codex|gemini|grok|kimi|glm|qwen|deepseek|composer|luna|sol\b|astra|^(default|auto)$/i

const EFFORT_SUFFIX = /^(none|minimal|low|medium|high|xhigh|max|ultra)$/

/** «Claude Opus · Глубоко» for a model id and, when the id has no level of its own, the run's effort; null without a model. */
export function runModelLabel(model: string | null | undefined, effort?: string | null): string | null {
  const id = model?.trim()
  if (!id) return null
  const variant = parseModelVariant(id)
  // a model the app has no name for (a local one: lfm2.5-24b-a2b) is shown exactly as the composer shows it
  if (!KNOWN_FAMILY.test(variant.base)) return id
  const level = effort?.trim().toLowerCase()
  const tagged = variant.effort || variant.thinking || variant.fast
  return modelVariantLabel(!tagged && level && EFFORT_SUFFIX.test(level) ? `${id}[${level}]` : id, null, translate)
}

const words = (text: string): string[] => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 2)

/** A connection id (`openai:<uuid>`, `acp:local-<uuid>`) is not a name anyone reads: with a model, the model alone. */
const OPAQUE_PROVIDER = /^(?:local-)?[0-9a-f]{8}-[0-9a-f-]{20,}$/i

/** A label that is only a connection id (no model, no name): nobody reads it. */
export const isOpaqueEngineLabel = (label: string): boolean => OPAQUE_PROVIDER.test(label)

export function engineLabel(item: { provider: string; model?: string | null; effort?: string | null }): string {
  const provider = providerLabel(item.provider)
  const model = runModelLabel(item.model, item.effort)
  if (!model) return provider
  if (OPAQUE_PROVIDER.test(provider)) return model
  const named = new Set(words(model))
  return words(provider).some((word) => named.has(word)) ? model : `${provider} · ${model}`
}
