import {useEffect, useState} from 'react';
import {invalidate} from '../api';
import {bridge, call} from '../native';
import {startTaskEvents} from './task-events';
import {callOptional, probeOnce, serverHas} from './capabilities';
import {undoFailText} from './project-results';
import type {SubscribeBridge} from './rpc';
import type {WaitingApprovalItem, WaitingItem, WaitingList, WaitingMadeUp, WaitingResult, WaitingQuestionItem} from './contracts';

/**
 * 2.0.0-beta.41 «Что ждёт вас»: everything that stopped for the owner's decision (a finished task to accept, a question the agent
 * cannot answer itself). Server side: `waiting.list` / `waiting.onChange` / `waiting.rework` / `waiting.answer`, plus the existing
 * `previewVersion.*`, `passport.*` and `results.picture`. This file is the data layer and the pure Russian texts (tested in
 * `__tests__/waiting.test.ts`); the screen is `screens/WaitingScreen.tsx`.
 */
export type {WaitingApprovalItem, WaitingItem, WaitingList, WaitingMadeUp, WaitingResult, WaitingQuestionItem};

export const WAITING_TOPIC = 'waiting';
export const WAITING_POLL_FALLBACK = 5000;
export const WAITING_POLL_SAFETY = 60000;
export const waitingPoll = (live: boolean) => live ? WAITING_POLL_SAFETY : WAITING_POLL_FALLBACK;
export const REWORK_MAX = 4000;

/** Russian plural: 1 дело, 2-4 дела, 5-20 дел, 21 дело … */
export function plural(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(Math.trunc(n)), last = abs % 10, tens = abs % 100;
  if (tens >= 11 && tens <= 14) return many;
  if (last === 1) return one;
  if (last >= 2 && last <= 4) return few;
  return many;
}
export const deloText = (n: number) => `${n} ${plural(n, 'дело', 'дела', 'дел')}`;
/** «Без вашего решения стоят ещё 3 дела» (agrees with the number); empty when nothing is blocked. */
export function blocksLine(n: number): string {
  if (!(n > 0)) return '';
  return `Без вашего решения ${plural(n, 'стоит', 'стоят', 'стоят')} ещё ${deloText(n)}`;
}
/**
 * Chat names that an old version cut by characters («Измени заголовок на главн...») lose their dots; a title the server cut on a
 * word («Добавь на сайт короткий блок…») keeps its ellipsis, so the owner sees the title goes on.
 */
export const cleanName = (name: string): string => {
  const text = (name ?? '').trim().replace(/\s*\.{2,}$/u, '').replace(/\s+…$/u, '').trim();
  return text || (name ?? '').trim();
};
/** A word-boundary cut for text the phone shortens itself. */
export function cutWords(text: string, max: number): string {
  const clean = (text ?? '').replace(/\s+/gu, ' ').trim();
  const chars = Array.from(clean);
  if (chars.length <= max) return clean;
  const head = chars.slice(0, max).join('');
  const at = head.search(/\s\S*$/u);
  return `${(at > max * 0.5 ? head.slice(0, at) : head).replace(/[\s,;:.\-–—…]+$/u, '')}…`;
}
/** The card's summary, or a neutral line when the agent wrote none. */
export function summaryText(item: Pick<WaitingResult, 'summary'>): string {
  const text = (item.summary ?? '').replace(/\s+/gu, ' ').trim();
  return text || 'Можно посмотреть и принять';
}
/** «3 файла · +120 · −8». */
export function changesLine(item: Pick<WaitingResult, 'files' | 'added' | 'removed'>): string {
  if (!item.files) return 'Файлы не менялись';
  return `${item.files} ${plural(item.files, 'файл', 'файла', 'файлов')} · +${item.added} · −${item.removed}`;
}
/** Why there is no «Было / Стало» pair; null when the phone pictures can be shown. */
export function shotsNote(item: Pick<WaitingResult, 'sizes' | 'shotsFailed'>): string | null {
  if (item.shotsFailed) return 'Снимки экрана сделать не удалось';
  if (!item.sizes.includes('phone')) return 'Снимков для телефона нет — посмотрите дело на компьютере';
  return null;
}
export const pendingMadeUp = (item: Pick<WaitingResult, 'madeUp'>): WaitingMadeUp[] => (item.madeUp ?? []).filter(entry => !entry.resolution);
/** Same rule as on the desktop: «Принять» waits for the decisions about made-up facts. */
export const acceptBlocked = (item: Pick<WaitingResult, 'madeUp' | 'madeUpPending'>) => item.madeUpPending > 0 || pendingMadeUp(item).length > 0;
export const madeUpLine = (entry: WaitingMadeUp) => [entry.label || entry.kind, entry.value].filter(Boolean).join(': ');
export const sortNewest = (items: ReadonlyArray<WaitingItem>): WaitingItem[] => [...items].sort((a, b) => b.createdAt - a.createdAt);
/** Questions and finished versions: what A02 «Ждёт вас» lists. A tool approval is its own row on Главная and opens its conversation (A28). */
export const isDecision = (item: WaitingItem): item is WaitingResult | WaitingQuestionItem => item.kind === 'result' || item.kind === 'question';
export const approvalsOf = (list: Pick<WaitingList, 'items'> | null | undefined): WaitingApprovalItem[] => (list?.items ?? []).filter((item): item is WaitingApprovalItem => item.kind === 'approval');
/** The number of the «Решения агентов» row on Главная (every question and finished version; approvals are counted on their own rows). */
export const waitingCount = (list: Pick<WaitingList, 'items'> | null | undefined) => (list?.items ?? []).filter(isDecision).length;
/** The subtitle of A02: «2 вопроса · 3 версии»; empty while nothing waits. */
export const homeLine = (list: WaitingList | null | undefined): string => {
  if (!list) return '';
  const results = list.items.filter(item => item.kind === 'result').length, questions = list.items.filter(item => item.kind === 'question').length;
  return [questions ? `${questions} ${plural(questions, 'вопрос', 'вопроса', 'вопросов')}` : '', results ? `${results} ${plural(results, 'версия', 'версии', 'версий')}` : ''].filter(Boolean).join(' · ');
};

const ERRORS: Readonly<Record<string, string>> = {
  'made-up': 'Сначала решите по придуманному',
  conflict: 'Изменения не сходятся с текущей версией проекта. Разберитесь на компьютере',
  'main-dirty': 'В проекте есть несохранённые правки. Сохраните их на компьютере и повторите',
  nothing: 'Принимать уже нечего',
  'no-agent': 'Агент этого дела сейчас недоступен',
  'not-found': 'Дело уже не найдено',
  'too-long': 'Сообщение слишком длинное',
};
export function waitingErrorText(code: string | null | undefined): string {
  return (code && ERRORS[code]) || 'Не получилось. Попробуйте ещё раз';
}

/* ───────────── server calls ───────────── */
export type Outcome = {ok: true} | {ok: false; text: string};
const outcome = (value: unknown): Outcome => {
  const r = value as {ok?: boolean; code?: string} | null;
  if (r && r.ok === false) return {ok: false, text: waitingErrorText(r.code)};
  return {ok: true};
};
export const waitingApi = {
  list: async (): Promise<WaitingList> => {
    const value = await call<Partial<WaitingList> | null>('waiting.list', {});
    return {items: Array.isArray(value?.items) ? value!.items : [], blocked: Number(value?.blocked) || 0};
  },
  accept: async (chatId: string): Promise<Outcome> => outcome(await call<unknown>('previewVersion.accept', {chatId}, true)),
  reject: async (chatId: string): Promise<Outcome> => outcome(await call<unknown>('previewVersion.reject', {chatId}, true)),
  /** `confirm` («Верно»), `keep`, or `replace` («Исправить» with the corrected value). */
  resolve: async (chatId: string, entry: WaitingMadeUp, action: 'confirm' | 'keep' | 'replace', replacement?: string): Promise<Outcome> =>
    outcome(await call<unknown>('passport.resolve', {chatId, item: {key: entry.key, kind: entry.kind, value: entry.value, label: entry.label, needId: entry.needId}, action, ...(action === 'replace' ? {replacement: (replacement ?? '').trim()} : {})}, true)),
  stubNeed: async (needId: string): Promise<Outcome> => {
    const value = await call<{ok?: boolean} | null>('passport.stubNeed', {needId}, true);
    return value && value.ok === false ? {ok: false, text: waitingErrorText(null)} : {ok: true};
  },
  rework: async (cardId: string, text: string): Promise<Outcome> => outcome(await call<unknown>('waiting.rework', {cardId, text: text.trim()}, true)),
  answer: async (needId: string, value: string): Promise<Outcome> => outcome(await call<unknown>('waiting.answer', {needId, value: value.trim()}, true)),
  /** Undo of accept/reject (`previewVersion.reopen`). A server without it: `{ok:false}` with a calm text (the caller then asked first instead). */
  reopen: async (chatId: string): Promise<Outcome> => {
    const result = await callOptional(call, 'previewVersion.reopen', {chatId});
    if (result.ok) return outcome(result.value);
    if (result.missing) return {ok: false, text: 'Вернуть нельзя: обновите Gora на компьютере'};
    throw result.error;
  },
  /** «Отменить» on a card whose work went into the site (`results.undo`): takes exactly that work back out. An older server: calm text. */
  undo: async (chatId: string): Promise<Outcome> => {
    const result = await callOptional(call, 'results.undo', {chatId});
    if (result.ok) {const value = result.value as {ok?: boolean; code?: string} | null; return value && value.ok === false ? {ok: false, text: undoFailText(value.code)} : {ok: true};}
    if (result.missing) return {ok: false, text: undoFailText(null)};
    throw result.error;
  },
  /** Once per connection: does this server have the undo? An empty id changes nothing; only a missing procedure (not a missing chat) says «no». */
  probeUndo: (): Promise<boolean> => probeOnce(call, 'previewVersion.reopen', {chatId: ''}),
  /** Once per connection: does this server have the undo of «Скрыть старые»? An empty list changes nothing. */
  probeUnhide: (): Promise<boolean> => probeOnce(call, 'waiting.unhideResults', {cardIds: []}),
  /** Undo of «Скрыть старые» (`waiting.unhideResults`, S-A2). */
  unhideResults: async (cardIds: string[]): Promise<Outcome> => {
    if (!cardIds.length) return {ok: true};
    const result = await callOptional(call, 'waiting.unhideResults', {cardIds: cardIds.slice(0, 200)});
    if (result.ok) return outcome(result.value);
    if (result.missing) return {ok: false, text: 'Вернуть нельзя: обновите Gora на компьютере'};
    throw result.error;
  },
  /** «Скрыть старые»: the result cards leave the list, nothing is accepted or rejected (the chats keep their changes). */
  hideResults: async (cardIds: string[]): Promise<Outcome> => {
    if (!cardIds.length) return {ok: true};
    return outcome(await call<unknown>('waiting.hideResults', {cardIds: cardIds.slice(0, 200)}, true));
  },
};
/* «Было / Стало»: one fetch per card+kind+shot time, kept in memory only (a data URL is large and private). */
const pictures = new Map<string, string | null>();
const pictureJobs = new Map<string, Promise<string | null>>();
export function loadPicture(cardId: string, kind: 'before' | 'after', shotsAt = 0): Promise<string | null> {
  const key = `${cardId}|${kind}|${shotsAt}|screen`;
  if (pictures.has(key)) return Promise.resolve(pictures.get(key)!);
  const running = pictureJobs.get(key); if (running) return running;
  const job = call<{url?: string | null} | null>('results.picture', {cardId, kind, size: 'phone', fit: 'screen'}).then(value => {
    const url = typeof value?.url === 'string' && value.url ? value.url : null;
    pictures.set(key, url);
    if (pictures.size > 24) pictures.delete(pictures.keys().next().value!);
    return url;
  }).finally(() => pictureJobs.delete(key));
  pictureJobs.set(key, job); return job;
}
export const forgetPictures = () => pictures.clear();

/* ───────────── live stream (shared, reference counted, like task-events) ───────────── */
let users = 0, live = false, stop: (() => void) | null = null;
const listeners = new Set<(live: boolean) => void>();
const setLive = (value: boolean) => {if (live === value) return; live = value; listeners.forEach(listener => listener(value));};
function acquire(): () => void {
  if (users++ === 0) stop = startTaskEvents(bridge as unknown as SubscribeBridge, setLive, {path: 'waiting.onChange', onChange: () => invalidate(WAITING_TOPIC)});
  let released = false;
  return () => {if (released) return; released = true; if (--users === 0) {stop?.(); stop = null;}};
}
/** True while `waiting.onChange` is up (then the list polls slowly). `active` false releases the stream. */
export function useWaitingEvents(active = true): boolean {
  const [value, setValue] = useState(live);
  useEffect(() => {
    if (!active) return;
    listeners.add(setValue); setValue(live);
    const release = acquire();
    return () => {listeners.delete(setValue); release();};
  }, [active]);
  return active && value;
}
