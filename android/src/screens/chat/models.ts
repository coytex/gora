import {modelVariantLabel} from '../../gora/model-config';
import {isLocalId, isOpaqueId, localProviderName} from '../../gora/provider-names';
/** Human names for agent providers and their model ids (no raw ids in headers). */
const PROVIDERS: Record<string, string> = {'claude-code': 'Claude', claude: 'Claude', codex: 'Codex', opencode: 'OpenCode', cursor: 'Cursor', kimi: 'Kimi', qwen: 'Qwen', gemini: 'Gemini', ollama: 'Ollama'};
export function providerName(id: string | null | undefined): string {
  if (!id) return 'Модель';
  if (isLocalId(id)) return localProviderName(id);
  if (id.startsWith('acp:')) return PROVIDERS[id.slice(4)] ?? (isOpaqueId(id.slice(4)) ? localProviderName(id) : id.slice(4));
  return PROVIDERS[id] ?? (isOpaqueId(id) ? localProviderName(id) : id.replace(/^./, c => c.toUpperCase()));
}
/** "claude-sonnet-4-5-20250929" → "Sonnet 4.5", "gpt-5.1-codex" → "GPT-5.1 Codex". */
export function modelName(model: string | null | undefined): string {
  if (!model) return 'по умолчанию';
  const m = model.toLowerCase();
  const claude = /^claude-(?:(\d)-(\d)-)?(opus|sonnet|haiku|fable)(?:-(\d+)(?:-(\d+))?)?/.exec(m);
  if (claude) {
    const family = claude[3].replace(/^./, c => c.toUpperCase());
    const version = claude[4] ? `${claude[4]}${claude[5] && claude[5].length <= 2 ? '.' + claude[5] : ''}` : claude[1] ? `${claude[1]}.${claude[2]}` : '';
    return version ? `${family} ${version}` : family;
  }
  if (/^(opus|sonnet|haiku|fable)$/.test(m)) return m.replace(/^./, c => c.toUpperCase());
  return model.replace(/^gpt/i, 'GPT').replace(/-codex/i, ' Codex').replace(/-(?=[a-z])/gi, ' ');
}
/**
 * 2.0.0-beta.29: a model for people — «Claude Opus · Глубоко», «GPT-6 Luna · Быстро» (model-config's names and effort words, never
 * `gpt-6-luna[xhigh]`); a provider's own default is «Codex · авто».
 */
export const modelLabel = (provider: string | null | undefined, model: string | null | undefined) =>
  // 2.0.0-beta.37: a local connection's ids are opaque (`org/model:q4`) and have no effort — «qwen3-8b · локально»; beta.41: with no model, the connection's catalog name (never its UUID).
  !provider ? 'Модель не выбрана' : isLocalId(provider) ? `${model && !isOpaqueId(model) ? model : providerName(provider)} · локально` : model ? (/[[\]/]/.test(model) ? modelVariantLabel(model) : modelName(model).replace(/^(Opus|Sonnet|Haiku|Fable)/, 'Claude $1')) : `${providerName(provider)} · авто`;
