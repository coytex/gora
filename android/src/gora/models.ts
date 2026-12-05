import {call} from '../native';
import {isLocalId, isOpaqueId, localProviderName, rememberProviderNames} from './provider-names';
import {MODEL_EFFORT_LABELS, MODEL_PURPOSE_LABELS, ULTRA_LABEL, modelDisplayName, parseModelVariant, reasoningLevelLabel, resolveModelChoice, type EffectiveChoice, type ModelCatalog, type ModelCatalogProvider, type ModelChoice, type ModelEffort, type ModelPurpose, type ModelsConfig} from './model-config';
export * from './model-config';

/**
 * 2.0.0-beta.29 «Модели» (models-config-20261025-v1, one contract with the desktop): the default model, optional per-purpose
 * overrides and the catalog with Russian names, one-line purposes and why a provider can't be used. A chat's own pick («только для
 * этого чата») stays the chat's selection (`selectModel`), as before.
 */
/** model-routing-20261029-v1: whether the effective choice can serve turns now, why not and (eeab150) what runs instead. */
export type EffectiveRouted = EffectiveChoice & {usable?: boolean; reason?: string | null; fallback?: string | null};
export type ModelsState = {config: ModelsConfig; effective: Record<ModelPurpose, EffectiveRouted>};
export type ModelsPatch = {default?: ModelChoice | null; purposes?: Partial<Record<ModelPurpose, ModelChoice | null>>};

export const modelsApi = {
  config: () => call<ModelsState>('models.config'),
  catalog: async (refresh = false) => {const catalog = await call<ModelCatalog>('models.catalog', refresh ? {refresh: true} : {}); rememberProviderNames(catalog?.providers ?? []); return catalog;},
  /** 2.0.0-beta.36: this chat's own model (the composer's «только для этого чата»); null = it follows the settings. */
  chatOverride: async (subChatId: string) => (await call<{subChatId: string; choice: ModelChoice | null} | null>('models.chatOverride', {subChatId}))?.choice ?? null,
  setChatOverride: (subChatId: string, choice: ModelChoice | null) => call('models.setChatOverride', {subChatId, choice}, true),
  /**
   * Saves a patch against the revision that was read. Another device saved in between (CONFLICT): the patch is re-applied once on top
   * of the fresh revision — it names only the fields this screen changed, so nothing of the other save is lost.
   */
  async save(patch: ModelsPatch, baseRevision: number): Promise<ModelsState> {
    try {return await call<ModelsState>('models.setConfig', {...patch, baseRevision}, true);}
    catch (failure) {
      if (!/CONFLICT|изменили на другом устройстве/iu.test(String((failure as {code?: string; message?: string})?.code ?? '') + String((failure as Error)?.message ?? ''))) throw failure;
      const fresh = await modelsApi.config();
      return call<ModelsState>('models.setConfig', {...patch, baseRevision: fresh.config.revision}, true);
    }
  },
};

export const EFFORT_OPTIONS = (['fast', 'normal', 'deep'] as ModelEffort[]).map(value => ({value, label: MODEL_EFFORT_LABELS[value]}));
export const PURPOSES: {id: ModelPurpose; title: string; detail: string}[] = [
  {id: 'hub', title: MODEL_PURPOSE_LABELS.hub.title, detail: 'Главный чат с Gora на телефоне и компьютере'},
  {id: 'tasks', title: MODEL_PURPOSE_LABELS.tasks.title, detail: 'Чем оркестратор запускает задачи'},
  {id: 'voice', title: MODEL_PURPOSE_LABELS.voice.title, detail: 'Разговор голосом — важна скорость ответа'},
  {id: 'oneshot', title: MODEL_PURPOSE_LABELS.oneshot.title, detail: 'Аналитика дня, советы и короткие ответы'},
];

/** 2.0.0-beta.37: a local (OpenAI-compatible) connection — `kind: "local"` in the catalog, `openai:<id>` without one. */
export const isLocalProvider = (provider: Pick<ModelCatalogProvider, 'id' | 'kind'> | string | null | undefined) =>
  !!provider && (typeof provider === 'string' ? isLocalId(provider) : provider.kind === 'local' || isLocalId(provider.id));

/**
 * «Claude Opus · Глубоко» with the catalog's names (never a raw id); «Не выбрано» for no choice. A local model has no effort:
 * «qwen3-8b · локально» (a choice without a model names the connection's default model, never «авто»).
 */
export function choiceText(choice: ModelChoice | null | undefined, catalog?: ModelCatalog | null): string {
  if (!choice) return 'Не выбрано';
  const provider = catalog?.providers.find(item => item.id === choice.provider);
  if (isLocalProvider(provider ?? choice.provider)) {
    const model = choice.model ?? provider?.defaultModel ?? null;
    return `${model ?? (provider?.label && !isOpaqueId(provider.label) ? provider.label : localProviderName(choice.provider))} · локально`;
  }
  const model = choice.model ? provider?.models.find(item => item.id === choice.model) : null;
  const name = choice.model ? model?.name ?? modelDisplayName(choice.model) : provider?.defaultModel ? modelDisplayName(provider.defaultModel) : `${providerLabel(choice.provider, catalog)} · авто`;
  return `${name} · ${choice.level ? reasoningLevelLabel(choice.level) : MODEL_EFFORT_LABELS[choice.effort]}${choice.ultra ? ` · ${ULTRA_LABEL}` : ''}`;
}
export const providerLabel = (id: string, catalog?: ModelCatalog | null) => {
  const label = catalog?.providers.find(item => item.id === id)?.label;
  return label && !isOpaqueId(label) ? label : isLocalId(id) ? localProviderName(id) : label ?? id;
};

/** Why a choice can't run now (its provider is not connected / the model left the catalog), or null. */
export function choiceProblem(choice: ModelChoice | null | undefined, catalog?: ModelCatalog | null): string | null {
  if (!choice || !catalog) return null;
  const provider = catalog.providers.find(item => item.id === choice.provider);
  if (!provider) return 'Провайдер больше не подключён';
  if (!provider.available) return provider.reason ?? 'Провайдер недоступен';
  if (choice.model && !provider.models.some(item => item.id === choice.model)) return 'Модели больше нет в списке провайдера';
  return null;
}
export const usableFor = (provider: ModelCatalogProvider, purpose: ModelPurpose | null) => !purpose || provider.purposes.includes(purpose);

/** Why a provider can't be picked for a purpose (the desktop's purpose-line.ts `purposeUnsupported`). The server's `purposes` decide. */
export function purposeUnsupported(purpose: ModelPurpose, provider: ModelCatalogProvider): string {
  if (purpose === 'tasks' && isLocalProvider(provider)) return 'Не работает с файлами проекта';
  if (purpose === 'oneshot') return 'Для аналитики не подходит — ответит Claude';
  return 'Не подходит для этой задачи';
}

/** Why a provider row is greyed in a picker (not connected / not for this purpose), or null when it can be picked. */
export function providerProblem(provider: ModelCatalogProvider, purpose: ModelPurpose | null): string | null {
  if (!provider.available) return provider.reason ?? 'Не подключён';
  if (!usableFor(provider, purpose)) return purposeUnsupported(purpose!, provider);
  return null;
}

/** The picker's sections: cloud/agent providers one by one, then every local connection under «Локальные». */
export function pickerGroups(catalog: ModelCatalog | null | undefined): {providers: ModelCatalogProvider[]; local: ModelCatalogProvider[]} {
  const all = catalog?.providers ?? [];
  return {providers: all.filter(item => !isLocalProvider(item)), local: all.filter(item => isLocalProvider(item))};
}

/** The models a picker row lists for a provider: a local connection with no list still offers its default model. */
export function pickerModels(provider: ModelCatalogProvider): ModelCatalogProvider['models'] {
  if (provider.models.length || !provider.defaultModel) return provider.models;
  return [{id: provider.defaultModel, name: provider.defaultModel, blurb: 'Модель, выбранная в «Подключения»', variants: {fast: provider.defaultModel, normal: provider.defaultModel, deep: provider.defaultModel}}];
}

/** «Lfm2.5 8b A1b Hermes» and «lfm2.5-8b-a1b-hermes» are one model: ids and names compare without case and separators. */
export const modelKey = (value: string | null | undefined) => (value ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Whether a picker row is the current choice: a choice without a model is the provider's default (local: its default model). */
export function isPicked(current: ModelChoice | null | undefined, provider: ModelCatalogProvider, model: string | null): boolean {
  if (!current || current.provider !== provider.id) return false;
  const auto = (id: string | null) => !id || /^(default|auto)$/u.test(id);
  const chosen = current.model ?? provider.defaultModel ?? null;
  return chosen === model || (auto(chosen) && auto(model)) || (!!chosen && !!model && modelKey(chosen) === modelKey(model));
}

export type PickerSections = {
  /** connected cloud/agent providers: the ones the purpose can use first, the greyed ones (with the reason) after */
  ready: {provider: ModelCatalogProvider; why: string | null}[];
  /** one row per distinct local model of the connected local connections */
  local: {provider: ModelCatalogProvider; model: ModelCatalogProvider['models'][number]; why: string | null}[];
  /** connections that are not connected (collapsed in the picker): the reason to show */
  off: {provider: ModelCatalogProvider; why: string}[];
};
/**
 * 2.0.0-beta.41: connected models on top, not connected ones folded away, the same local model never twice.
 * Local rows are de-duplicated across connections by model key; a row the purpose can use wins over one it can't.
 */
export function pickerSections(catalog: ModelCatalog | null | undefined, target: ModelPurpose | null): PickerSections {
  const {providers, local} = pickerGroups(catalog);
  const withWhy = providers.filter(item => item.available).map(provider => ({provider, why: providerProblem(provider, target)}));
  const ready = [...withWhy.filter(item => !item.why), ...withWhy.filter(item => item.why)];
  const rows: PickerSections['local'] = [], at = new Map<string, number>();
  for (const provider of local.filter(item => item.available)) {
    const why = providerProblem(provider, target);
    for (const model of pickerModels(provider)) {
      const key = modelKey(model.id) || modelKey(model.name), seen = at.get(key);
      if (seen === undefined) {at.set(key, rows.length); rows.push({provider, model, why});}
      else if (rows[seen].why && !why) rows[seen] = {provider, model, why};
    }
  }
  const usable = rows.filter(row => !row.why), greyed = rows.filter(row => row.why);
  const off = [...providers, ...local].filter(item => !item.available).map(provider => ({provider, why: provider.reason ?? 'Не подключён — подключите в «Подключения»'}));
  return {ready, local: [...usable, ...greyed], off};
}

/**
 * One line under a purpose in «Модели»: why its choice can't run and what runs instead («Cursor: Cursor не подходит для аналитики
 * и советов. Будет использовано: Claude»), else its own choice or «как по умолчанию»; «Аналитика и советы» on a non-Claude model
 * adds that Claude answers when it does not.
 */
export function purposeDetail(purpose: ModelPurpose, state: ModelsState, catalog?: ModelCatalog | null): string {
  const own = state.config.purposes[purpose] ?? null;
  const effective = state.effective[purpose];
  // Nothing chosen and no default: the server's built-in choice (voice: Haiku) is what may fail — its warning shows too.
  const choice = own ?? state.config.default ?? (effective?.source === 'builtin' ? effective.choice : null);
  const warning = unusableLine(choice, effective, catalog);
  if (warning) return warning;
  const line = own ? choiceProblem(own, catalog) ?? choiceText(own, catalog) : effective?.source === 'builtin' && effective.choice ? `Не выбрано: быстрая модель — ${choiceText(effective.choice, catalog)}` : 'как по умолчанию';
  const routed = own ?? (effective?.choice && effective.source !== 'legacy' ? effective.choice : null);
  return purpose === 'oneshot' && routed && routed.provider !== 'claude-code' ? `${line} · если не ответит — Claude` : line;
}

/** «Kimi CLI: Не подключён. Будет использовано: Claude» when the server says the effective choice can't run now, else null. */
function unusableLine(choice: ModelChoice | null | undefined, effective: EffectiveRouted | undefined, catalog?: ModelCatalog | null): string | null {
  if (!choice || !effective || effective.usable !== false) return null;
  const reason = `${providerLabel(choice.provider, catalog)}: ${effective.reason ?? 'сейчас недоступна'}`;
  return effective.fallback ? `${reason}. Будет использовано: ${effective.fallback}` : reason;
}

/**
 * 2.0.0-beta.37: the «По умолчанию» row's warning. It is judged by a purpose that actually follows the default (no own choice) —
 * never by «Ассистент» with its own local model, whose error would otherwise show under the default provider's name. When every
 * purpose has its own choice, only the catalog's view of the default provider counts.
 */
export function defaultDetail(state: ModelsState, catalog?: ModelCatalog | null): string | null {
  const choice = state.config.default;
  if (!choice) return null;
  const follows = (['tasks', 'hub', 'voice', 'oneshot'] as ModelPurpose[]).find(purpose => !state.config.purposes[purpose]);
  return (follows ? unusableLine(choice, state.effective[follows], catalog) : null) ?? choiceProblem(choice, catalog);
}

/** The concrete engine id for a chat's selection (`selectModel(provider, id)`); '' = the provider's own default. */
export function selectionOf(choice: ModelChoice, catalog?: ModelCatalog | null): {provider: string; model: string; reasoning: {level: string | null; ultra: boolean} | null} {
  const resolved = resolveModelChoice(choice, catalog);
  const model = resolved.modelId ?? '';
  // A level inside the id (Codex `gpt-6[xhigh]`) is the engine's own: only a fan-out «Ультракод» (no `[ultra]` id) travels beside it.
  const encoded = parseModelVariant(model).effort !== null;
  const ultraInId = parseModelVariant(model).effort === 'ultra';
  const wanted = resolved.reasoning;
  const reasoning = !wanted ? null : encoded ? (wanted.ultra && !ultraInId ? {level: null, ultra: true} : null) : {level: wanted.level, ultra: wanted.ultra};
  return {provider: resolved.provider, model, reasoning};
}

/**
 * 2.0.0-beta.36 (model-routing): what a chat's turn runs on — the server routes every hub turn by: this chat's own choice → the
 * purpose («Голосовой режим» in voice mode, else «Ассистент») → the default → built-in. The phone shows the same and sends nothing
 * that could override it. `source` is 'chat' for the chat's own pick; null when nothing is set (the chat's legacy model shows).
 */
export function routedChoice(state: ModelsState | null, override: ModelChoice | null, voice: boolean): {choice: ModelChoice | null; source: 'chat' | 'purpose' | 'default' | 'builtin' | 'legacy'; usable: boolean; reason: string | null} {
  if (override) return {choice: override, source: 'chat', usable: true, reason: null};
  const effective = state?.effective[voice ? 'voice' : 'hub'];
  if (!effective || !effective.choice || effective.source === 'legacy') return {choice: null, source: 'legacy', usable: true, reason: null};
  return {choice: effective.choice, source: effective.source === 'purpose' || effective.source === 'builtin' ? effective.source : 'default', usable: effective.usable !== false, reason: effective.reason ?? null};
}
