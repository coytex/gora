import {MODEL_EFFORT_LABELS, modelDisplayName, modelVariantLabel, parseModelVariant, variantEffort} from './model-config';
import {isLocalId} from './provider-names';
import {modelLabel, providerName} from '../screens/chat/models';

/**
 * The engine a helper or a task runs on, as one short line: «Kimi K2 · Глубоко», «Claude Sonnet 4.5», «Qwen3 8B · локально». Mirrors the
 * desktop's engine-label.ts. No model (an old server, or the engine's choice is unknown): the provider alone. The provider is left out when the
 * model's name already says it, and a bare connection id (`openai:<uuid>`, `acp:local-<uuid>`) is never shown when the model is known.
 */
const EFFORT_WORD = /^(none|minimal|low|medium|high|xhigh|max|ultra)$/u;
const words = (text: string): string[] => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(word => word.length > 2);

/** The model's own name with the level: the id's level wins, else the run's `effort` when it is a known word. */
export function runModelLabel(provider: string | null | undefined, model: string | null | undefined, effort?: string | null): string | null {
  const id = model?.trim();
  if (!id) return null;
  if (isLocalId(provider)) return modelLabel(provider, id);
  const variant = parseModelVariant(id), level = effort?.trim().toLowerCase();
  // Claude ids carry dates and dashes («claude-sonnet-4-5-20250929») that the phone's own namer reads; any other id goes through model-config.
  const name = /^claude-/iu.test(id) ? modelLabel(provider, id) : modelDisplayName(variant.base);
  if (variant.effort || variant.thinking || variant.fast) return /^claude-/iu.test(id) ? modelLabel(provider, id) : modelVariantLabel(id);
  if (level && EFFORT_WORD.test(level)) return `${name} · ${MODEL_EFFORT_LABELS[variantEffort(`${id}[${level}]`)]}`;
  return name;
}

export function engineLabel(item: {provider?: string | null; model?: string | null; effort?: string | null}): string {
  const provider = item.provider ? providerName(item.provider) : '';
  const model = runModelLabel(item.provider, item.model, item.effort);
  if (!model) return provider;
  if (!provider || isLocalId(item.provider)) return model;
  const named = new Set(words(model));
  return words(provider).some(word => named.has(word)) ? model : `${provider} · ${model}`;
}
