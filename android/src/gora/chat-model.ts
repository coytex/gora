import {useCallback, useEffect, useRef, useState} from 'react';
import {errorText} from '../native';
import {callOptional} from './capabilities';
import {sortReasoningLevels, type ReasoningCapability} from './model-config';
import {choiceText, modelsApi, selectionOf, type ModelCatalog, type ModelChoice, type ModelPurpose, type ModelsState} from './models';
import {call} from '../native';
import {HUB_LABELS, pickedText, type SaveScope} from './model-chooser';

/**
 * What picking a model in the sheet does (A20): the chat's own model (the native `selectModel`, or the server's per-chat override
 * for the Gora hub, which the server routes), «Сделать по умолчанию» on top, «Для ассистента / Для голоса» in Gora. Every pick comes
 * back with the toast text and an `undo` that puts the previous choice back (the «Отменить» of the toast).
 */
export type Reasoning = {level: string | null; ultra: boolean};
export type Applied = {text: string; undo: () => Promise<void>};
export type ApplyDeps = {
  api: Pick<typeof modelsApi, 'config' | 'catalog' | 'save' | 'setChatOverride'>;
  /** the native chat owner's `selectModel(provider, model, reasoning)`: the level and «Ультракод» reach the engine with the turn */
  select: (provider: string, model: string, reasoning?: Reasoning | null) => Promise<unknown>;
};
export const defaultDeps = (select: ApplyDeps['select']): ApplyDeps => ({api: modelsApi, select});

export type ApplyInput = {
  choice: ModelChoice;
  scope: SaveScope;
  hub: boolean;
  subChatId: string | null;
  /** the purpose the hub follows (`voice` in voice mode) */
  hubPurpose: Extract<ModelPurpose, 'hub' | 'voice'>;
  catalog: ModelCatalog | null;
  /** what the chat had before: the native selection (provider, model id) and, in Gora, its own override */
  before: {provider: string | null; model: string | null; reasoning?: Reasoning | null; override: ModelChoice | null; state: ModelsState | null};
};

export async function applyChoice(input: ApplyInput, deps: ApplyDeps): Promise<Applied> {
  const {choice, scope, hub, subChatId, hubPurpose, catalog, before} = input;
  const text = choiceText(choice, catalog);
  if (hub) {
    if (!subChatId) throw new Error('NO_CHAT');
    if (scope === 'chat') {
      await deps.api.setChatOverride(subChatId, choice);
      return {text: pickedText('Этот чат', text), undo: async () => {await deps.api.setChatOverride(subChatId, before.override);}};
    }
    const state = await deps.api.config();
    const patch = scope === 'purpose' ? {purposes: {[hubPurpose]: choice}} : {default: choice};
    const restore = scope === 'purpose' ? {purposes: {[hubPurpose]: state.config.purposes[hubPurpose] ?? null}} : {default: state.config.default};
    const saved = await deps.api.save(patch, state.config.revision);
    await deps.api.setChatOverride(subChatId, null);
    const own = saved.config.purposes[hubPurpose];
    const where = scope === 'purpose' ? (hubPurpose === 'voice' ? HUB_LABELS.voice : HUB_LABELS.assistant) : HUB_LABELS.fallback;
    // «По умолчанию» under an «Ассистент» of its own: say this chat stays on it rather than pretend it moved.
    const tail = scope === 'default' && own ? ` · ассистент остаётся на ${choiceText(own, catalog)}` : '';
    return {text: `${pickedText(where, text)}${tail}`, undo: async () => {
      const fresh = await deps.api.config();
      await deps.api.save(restore, fresh.config.revision);
      if (before.override) await deps.api.setChatOverride(subChatId, before.override);
    }};
  }
  const catalogNow = catalog ?? await deps.api.catalog().catch(() => null);
  const target = selectionOf(choice, catalogNow);
  await deps.select(target.provider, target.model, target.reasoning);
  let restoreDefault: (() => Promise<void>) | null = null;
  if (scope === 'default') {
    const state = await deps.api.config();
    await deps.api.save({default: choice}, state.config.revision);
    restoreDefault = async () => {const fresh = await deps.api.config(); await deps.api.save({default: state.config.default}, fresh.config.revision);};
  }
  return {text: pickedText(scope === 'default' ? 'Этот чат и по умолчанию' : 'Этот чат', text), undo: async () => {
    if (before.provider) await deps.select(before.provider, before.model ?? '', before.reasoning ?? null);
    if (restoreDefault) await restoreDefault();
  }};
}

// ───────────── the catalog and the reasoning options ─────────────
export type CatalogState = {catalog: ModelCatalog | null; loading: boolean; error: string | null; reload: () => void};
/** The last catalog this app run read: a sheet opened again shows it at once and refreshes underneath. */
let cached: ModelCatalog | null = null;
export const resetCatalogCache = () => {cached = null;};
/** The model catalog for a sheet: the cache first, then the server; an error keeps whatever was shown (A20 «Ошибка каталога»). */
export function useModelCatalog(enabled: boolean, load: () => Promise<ModelCatalog> = () => modelsApi.catalog()): CatalogState {
  const [catalog, setCatalog] = useState<ModelCatalog | null>(cached), [loading, setLoading] = useState(false), [error, setError] = useState<string | null>(null);
  const alive = useRef(true); useEffect(() => () => {alive.current = false;}, []);
  const reload = useCallback(() => {
    setLoading(true); setError(null);
    void load().then(value => {cached = value; if (alive.current) setCatalog(value);}).catch(failure => {if (alive.current) setError(errorText(failure));}).finally(() => {if (alive.current) setLoading(false);});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {if (enabled) reload();}, [enabled]); // eslint-disable-line react-hooks/exhaustive-deps
  return {catalog, loading, error, reload};
}

/** `acpEngine.reasoningOptions` for a model whose catalog row carries no levels (older server: nothing, the abstract effort stays). */
export async function loadReasoning(provider: string, model: string | null, rpc: (path: string, input: unknown, mutation: boolean) => Promise<unknown> = (path, input, mutation) => call(path, input, mutation)) {
  if (!provider.startsWith('acp:')) return null;
  const result = await callOptional(rpc, 'acpEngine.reasoningOptions', {engine: provider.slice(4), ...(model ? {model} : {})}, false);
  const reasoning = result.ok ? (result.value as {reasoning?: {levels?: string[]; ultra?: unknown} | null} | null)?.reasoning : null;
  const levels = sortReasoningLevels(reasoning?.levels ?? []);
  return levels.length ? {levels, defaultLevel: null, ultra: reasoning?.ultra ? 'fanout' : null} as ReasoningCapability : null;
}
