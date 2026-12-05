import type {LimitsOverview} from './contracts';
import {limitsFor, resetText, windowCurrent} from './conversation-actions';
import {MODEL_EFFORT_LABELS, ULTRA_LABEL, hasReasoningChoice, isReasoningLevel, parseModelVariant, reasoningLevelLabel, sortReasoningLevels, variantEffort, type ModelCatalog, type ModelCatalogModel, type ModelCatalogProvider, type ModelChoice, type ModelEffort, type ModelPurpose, type ReasoningLevel} from './model-config';
import {isLocalProvider, modelKey, providerProblem} from './models';

/**
 * The pure rules of the model and effort sheet (A20), shared by the conversation and «Модели» (C13): which levels a model offers
 * (real provider levels, «Ультракод», or the old Быстро · Обычно · Глубоко, or nothing), why a provider is not available and what
 * the row offers instead, the search, and the chip of the composer (A29). No React, no calls.
 */

// ───────────── levels («Насколько думать») ─────────────
export type LevelOption = {id: string; label: string};
export type LevelSet = {
  /** `levels`: the model's own levels (+ Ультракод), `effort`: Быстро · Обычно · Глубоко, `none`: nothing to choose. */
  kind: 'levels' | 'effort' | 'none';
  options: LevelOption[];
  /** The line under a hidden segment («Глубина для них не настраивается»). */
  note: string | null;
};
export const LOCAL_NO_DEPTH = 'Глубина для них не настраивается';
const EFFORTS: ModelEffort[] = ['fast', 'normal', 'deep'];
const NONE: LevelSet = {kind: 'none', options: [], note: null};

export function levelSetFor(provider: ModelCatalogProvider | null | undefined, model: ModelCatalogModel | null | undefined): LevelSet {
  if (!provider) return NONE;
  const capability = model?.reasoning ?? null;
  if (capability && hasReasoningChoice(capability)) {
    const levels = sortReasoningLevels(capability.levels);
    const toggle = levels.length > 0 && levels.every(level => level === 'off' || level === 'on');
    const options: LevelOption[] = levels.filter(level => toggle || level !== 'off').map(level => ({id: level, label: reasoningLevelLabel(level)}));
    if (capability.ultra) options.push({id: 'ultra', label: ULTRA_LABEL});
    return {kind: 'levels', options, note: null};
  }
  if (isLocalProvider(provider)) return {kind: 'none', options: [], note: LOCAL_NO_DEPTH};
  // Without a known level list the abstract effort stays where it does something: Claude maps it itself, a provider with several ids per effort encodes it in the id.
  const variants = new Set(Object.values(model?.variants ?? {}).filter(Boolean));
  if (capability || (provider.id !== 'claude-code' && variants.size < 2)) return NONE;
  return {kind: 'effort', options: EFFORTS.map(effort => ({id: effort, label: MODEL_EFFORT_LABELS[effort]})), note: null};
}

/** The segment value of a choice: `ultra`, a level word, or the abstract effort. */
export function levelIdOf(choice: ModelChoice | null | undefined, set: LevelSet): string | null {
  if (!choice || set.kind === 'none') return null;
  if (choice.ultra && set.options.some(option => option.id === 'ultra')) return 'ultra';
  if (set.kind === 'effort') return choice.effort;
  if (choice.level && set.options.some(option => option.id === choice.level)) return choice.level;
  // an abstract effort on a model with real levels: the nearest word
  const fromEffort = choice.effort === 'deep' ? ['xhigh', 'max', 'high', 'on'] : choice.effort === 'fast' ? ['low', 'minimal', 'off'] : [];
  const hit = fromEffort.find(id => set.options.some(option => option.id === id));
  return hit ?? null;
}
/** The abstract effort a level stands for (what old servers and `variants` understand). */
export const effortOfLevel = (level: ReasoningLevel | 'ultra'): ModelEffort => level === 'ultra' ? 'deep' : level === 'off' || level === 'none' || level === 'minimal' || level === 'low' ? 'fast' : level === 'high' || level === 'xhigh' || level === 'max' || level === 'on' ? 'deep' : 'normal';
/** `choice` with the segment value applied (a level, `ultra` or an effort word); null id keeps the choice as it is. */
export function withLevel(choice: ModelChoice, id: string | null): ModelChoice {
  if (!id) return choice;
  const base: ModelChoice = {provider: choice.provider, model: choice.model, effort: choice.effort};
  if (id === 'ultra') return {...base, effort: 'deep', ultra: true};
  if (isReasoningLevel(id)) return {...base, effort: effortOfLevel(id), level: id};
  return {...base, effort: (EFFORTS as string[]).includes(id) ? id as ModelEffort : choice.effort};
}
/** A level the new model does not have falls back to its default (or the middle one) instead of silently asking for nothing. */
export function fitLevel(id: string | null, set: LevelSet, model: ModelCatalogModel | null | undefined): string | null {
  if (set.kind === 'none') return null;
  if (id && set.options.some(option => option.id === id)) return id;
  const wanted = model?.reasoning?.defaultLevel;
  if (wanted && set.options.some(option => option.id === wanted)) return wanted;
  return set.options[Math.floor((set.options.length - 1) / 2)]?.id ?? null;
}

/** The choice of a chat from what the native owner knows: provider, the concrete (variant) model id, e.g. `gpt-6-luna[xhigh]`. */
export function choiceOfChat(provider: string | null | undefined, model: string | null | undefined, picked?: {level?: string | null; ultra?: boolean} | null): ModelChoice | null {
  if (!provider) return null;
  const own = picked?.ultra ? {ultra: true as const} : isReasoningLevel(picked?.level) ? {level: picked!.level as ReasoningLevel} : {};
  if (!model) return {provider, model: null, effort: 'normal', ...own};
  const parsed = parseModelVariant(model);
  const base: ModelChoice = {provider, model: parsed.base, effort: variantEffort(model)};
  if (parsed.effort === 'ultra') return {...base, ultra: true};
  if (parsed.effort && isReasoningLevel(parsed.effort)) return {...base, level: parsed.effort};
  // The level picked with the model (native `level`/`ultra`) when the id itself carries none.
  return {...base, ...own};
}

// ───────────── the list by providers ─────────────
export type RowAction = {kind: 'login' | 'limits' | 'connections'; label: string};
export type ChooserProvider = {
  provider: ModelCatalogProvider;
  models: ModelCatalogModel[];
  /** Why it cannot be picked now (null: it can), in words; `action` is what the row offers instead. */
  why: string | null;
  action: RowAction | null;
};
export type ChooserSections = {groups: ChooserProvider[]; local: ChooserProvider[]; count: number};

/** From this many models a search field shows. */
export const SEARCH_FROM = 8;

const clock = (at: number, now = Date.now()) => resetText(at, now).replace(/^сброс в /u, '');
/** «лимит исчерпан до 18:20» when the provider's limits say so (a window is exhausted and knows its reset), else null. */
export function limitReason(limits: LimitsOverview | null | undefined, providerId: string, now = Date.now()): string | null {
  const info = limitsFor(limits, providerId);
  if (!info) return null;
  const hit = info.windows.find(window => windowCurrent(window, now) && (window.exhausted || (window.usedPercent ?? 0) >= 100));
  if (!hit) return info.blockedUntil && info.blockedUntil > now ? `лимит исчерпан до ${clock(info.blockedUntil, now)}` : null;
  return hit.resetsAt && hit.resetsAt > now ? `лимит исчерпан до ${clock(hit.resetsAt, now)}` : 'лимит исчерпан';
}

function providerState(provider: ModelCatalogProvider, fit: ModelPurpose | null, limits: LimitsOverview | null | undefined, now: number): Pick<ChooserProvider, 'why' | 'action'> {
  if (!provider.available) {
    const code = provider.reasonCode;
    if (code === 'not-connected' || (!code && /вход|войд|не подключ/iu.test(provider.reason ?? ''))) return {why: 'нет входа', action: {kind: 'login', label: 'Войти'}};
    return {why: provider.reason?.trim() || 'недоступен', action: {kind: 'connections', label: 'Подключения'}};
  }
  const limit = limitReason(limits, provider.id, now);
  if (limit) return {why: limit, action: {kind: 'limits', label: 'Лимиты'}};
  const misfit = providerProblem(provider, fit);
  return {why: misfit, action: null};
}

const matches = (query: string, ...parts: Array<string | null | undefined>) => {
  const needle = query.trim().toLocaleLowerCase('ru-RU');
  return !needle || parts.some(part => (part ?? '').toLocaleLowerCase('ru-RU').includes(needle));
};

/**
 * Providers one by one (usable first, the unavailable ones grey with their reason and action after), local connections together at
 * the end. A provider without a model list offers «Модель выбирает провайдер» itself (no models here). The search filters models by
 * name, purpose line and provider name; a provider with no match is dropped.
 */
export function chooserSections(catalog: ModelCatalog | null | undefined, options: {fit?: ModelPurpose | null; limits?: LimitsOverview | null; query?: string; now?: number} = {}): ChooserSections {
  const {fit = null, limits = null, query = '', now = Date.now()} = options;
  const all = catalog?.providers ?? [];
  const count = all.reduce((sum, provider) => sum + provider.models.length, 0);
  const q = query.trim();
  const build = (provider: ModelCatalogProvider): ChooserProvider | null => {
    const labelHit = !q || matches(q, provider.label);
    const models = labelHit ? provider.models : provider.models.filter(model => matches(q, model.name, model.blurb));
    if (q && !labelHit && !models.length) return null;
    return {provider, models, ...providerState(provider, fit, limits, now)};
  };
  const rank = (item: ChooserProvider) => item.why ? 1 : 0;
  const cloud = all.filter(provider => !isLocalProvider(provider)).map(build).filter((item): item is ChooserProvider => !!item);
  const local = all.filter(provider => isLocalProvider(provider)).map(build).filter((item): item is ChooserProvider => !!item);
  // The same local model never twice (several connections can list it).
  const seen = new Set<string>();
  const uniqueLocal = local.map(item => ({...item, models: item.models.filter(model => {const key = modelKey(model.id) || modelKey(model.name); if (seen.has(key)) return false; seen.add(key); return true;})}));
  return {groups: [...cloud].sort((a, b) => rank(a) - rank(b)), local: uniqueLocal.filter(item => item.models.length || !query.trim()), count};
}

/** Whether a row is the current choice (the same model, local ids compared without case and separators). */
export function isCurrentModel(current: ModelChoice | null | undefined, provider: ModelCatalogProvider, model: string | null): boolean {
  if (!current || current.provider !== provider.id) return false;
  const chosen = current.model ?? provider.defaultModel ?? null;
  const auto = (id: string | null) => !id || /^(default|auto)$/u.test(id);
  return chosen === model || (auto(chosen) && auto(model)) || (!!chosen && !!model && modelKey(chosen) === modelKey(model));
}
/** The catalog model behind a choice (null: unknown or the provider's own pick). */
export function modelOf(catalog: ModelCatalog | null | undefined, choice: ModelChoice | null | undefined): {provider: ModelCatalogProvider | null; model: ModelCatalogModel | null} {
  const provider = catalog?.providers.find(item => item.id === choice?.provider) ?? null;
  const id = choice?.model ?? provider?.ownDefaultModel ?? provider?.defaultModel ?? null;
  return {provider, model: provider?.models.find(item => item.id === id || modelKey(item.id) === modelKey(id)) ?? null};
}

// ───────────── what the sheet saves ─────────────
export type SaveScope = 'chat' | 'default' | 'purpose';
export type ChooserOutcome = {choice: ModelChoice; scope: SaveScope};
/** The toast after a pick: «Этот чат: Opus · Глубоко», «По умолчанию: …», «Для ассистента: …». */
export function pickedText(scopeText: string, modelText: string) {return `${scopeText}: ${modelText}`;}
export const HUB_LABELS = {assistant: 'Для ассистента', voice: 'Для голоса', fallback: 'По умолчанию'} as const;

// ───────────── the composer chip (A29) ─────────────
export type ChipKind = 'free' | 'project' | 'hub' | 'task' | 'helper' | 'document';
export type ChipState = 'hidden' | 'readonly' | 'active';
/**
 * The chip of the composer: hidden for a task, a helper and a document; for a project chat without a record of its own (no sub-chat
 * to hold a mode) and for a reader it only shows; otherwise a button that opens the sheet.
 */
export function chipState(options: {kind: ChipKind; hasRecord: boolean; writable: boolean; archived?: boolean; busy?: boolean}): ChipState {
  const {kind, hasRecord, writable, archived = false, busy = false} = options;
  if (kind === 'task' || kind === 'helper' || kind === 'document') return 'hidden';
  if (!writable || archived || !hasRecord || busy) return 'readonly';
  return 'active';
}
/** «Claude Opus · Глубоко» → «Opus · Глубоко»: the chip is one short line. */
export function shortModelText(text: string): string {
  return text.replace(/^Claude\s+/u, '').replace(/\s+·\s+этот чат$/u, '').trim();
}
/** «Агент · Opus · Глубоко» (a mode only where the chat has one); a long line is cut by the view with `…`. */
export function chipText(options: {mode?: 'agent' | 'plan' | null; modelText: string}): string {
  const word = options.mode === 'plan' ? 'План' : options.mode === 'agent' ? 'Агент' : '';
  return [word, shortModelText(options.modelText)].filter(Boolean).join(' · ');
}
export const MODE_HINT: Record<'agent' | 'plan', string> = {
  agent: 'Агент меняет файлы и запускает команды',
  plan: 'План сначала предлагает шаги, ничего не меняя',
};
