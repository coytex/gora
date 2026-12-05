import {DENIED, call, errorCode, errorText, rpcPath} from '../native';
import {OFFLINE_CODES} from './contracts/errors';
import {roleForbidden} from './device-access';
import {shiftYmd, ymd, ymdToDate} from './habits';

/**
 * «Аналитика дня» (2.0.0-beta.22): the server's per-day AI analysis (`analytics.*`). `day` only reads what is stored; `generate`
 * makes a missing day (an empty day stays empty, nothing is stored); `regenerate` replaces one. A model failure comes back as
 * `{status: 'error', error}` — never as canned text. The summary quotes the owner's diary: it is shown blurred until tapped and
 * never goes to widgets or the lock screen.
 */
export type DayIndices = {mood: number | null; energy: number | null; stress: number | null; focus: number | null};
export type DayAnalytics = {
  date: string; generatedAt: number; indices: DayIndices; discipline: number | null; summary: string; recommendations: string[];
  counts: {diary: number; habitsDone: number; habitsScheduled: number; tasks: number; agents: number; people: number};
};
export type DayResult =
  | {date: string; status: 'ready'; analytics: DayAnalytics}
  | {date: string; status: 'empty'}
  | {date: string; status: 'missing'}
  | {date: string; status: 'error'; error: string};

export const analyticsApi = {
  dayPath: (date: string) => rpcPath('analytics.day', {date}),
  datesPath: () => rpcPath('analytics.dates'),
  generate: (date: string) => call<DayResult>('analytics.generate', {date}, true),
  regenerate: (date: string) => call<DayResult>('analytics.regenerate', {date}, true),
  day: (date: string) => call<DayResult>('analytics.day', {date}),
};

export const INDICES: {key: keyof DayIndices; label: string; short: string; inverse?: boolean}[] = [
  {key: 'mood', label: 'Настроение', short: 'Настр.'},
  {key: 'energy', label: 'Энергия', short: 'Энерг.'},
  {key: 'stress', label: 'Стресс', short: 'Стресс', inverse: true},
  {key: 'focus', label: 'Фокус', short: 'Фокус'},
];

/** 0–10 rounded to one decimal, or null when absent / not a number. */
export function indexValue(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.round(Math.max(0, Math.min(10, value)) * 10) / 10;
}
/** «7» / «6,5» (Russian decimal comma). */
export const indexText = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(1).replace('.', ','));
/** How good the value is, 0–1 (stress counts the other way). */
export const indexGoodness = (value: number, inverse?: boolean) => (inverse ? 10 - value : value) / 10;

export const today = (now = new Date()) => ymd(now);
export const yesterday = (now = new Date()) => shiftYmd(ymd(now), -1);

/** The two-week strip ending at `end` (oldest first), each day marked when it has stored analytics. */
export function twoWeeks(end: string, dates: readonly string[] = []): {date: string; day: number; weekday: number; has: boolean}[] {
  const stored = new Set(dates);
  return Array.from({length: 14}, (_, index) => {
    const date = shiftYmd(end, index - 13), at = ymdToDate(date);
    return {date, day: at.getDate(), weekday: at.getDay(), has: stored.has(date)};
  });
}

const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const WEEKDAYS = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
/** «Вчера, суббота 24 октября» / «Сегодня, …» / «пятница 23 октября» (with the year when it isn't this one). */
export function dayTitle(date: string, now = new Date()): string {
  const at = ymdToDate(date), base = `${WEEKDAYS[at.getDay()]} ${at.getDate()} ${MONTHS[at.getMonth()]}${at.getFullYear() === now.getFullYear() ? '' : ` ${at.getFullYear()}`}`;
  if (date === today(now)) return `Сегодня, ${base}`;
  if (date === yesterday(now)) return `Вчера, ${base}`;
  return base.charAt(0).toUpperCase() + base.slice(1);
}

/** «3 записи · 4/5 привычек · 2 задачи · 1 агент» — only what's non-zero. */
export function countsLine(counts: DayAnalytics['counts'] | null | undefined): string {
  if (!counts) return '';
  const plural = (n: number, one: string, few: string, many: string) => {const a = n % 10, b = n % 100; return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many;};
  const parts: string[] = [];
  if (counts.diary) parts.push(`${counts.diary} ${plural(counts.diary, 'запись', 'записи', 'записей')}`);
  if (counts.habitsScheduled) parts.push(`${counts.habitsDone}/${counts.habitsScheduled} ${plural(counts.habitsScheduled, 'привычка', 'привычки', 'привычек')}`);
  if (counts.tasks) parts.push(`${counts.tasks} ${plural(counts.tasks, 'задача', 'задачи', 'задач')}`);
  if (counts.agents) parts.push(`${counts.agents} ${plural(counts.agents, 'агент', 'агента', 'агентов')}`);
  if (counts.people) parts.push(`${counts.people} ${plural(counts.people, 'человек', 'человека', 'человек')}`);
  return parts.join(' · ');
}

/** A server answer normalised: unknown shapes become an explicit error, never a fake «ready». */
export function normalizeResult(raw: unknown, date: string): DayResult {
  const value = raw as Partial<DayResult> | null;
  if (!value || typeof value !== 'object' || typeof value.status !== 'string') return {date, status: 'error', error: 'Сервер вернул непонятный ответ'};
  if (value.status === 'ready') {
    const a = (value as {analytics?: Partial<DayAnalytics>}).analytics;
    if (!a || typeof a.summary !== 'string') return {date, status: 'error', error: 'Сервер вернул неполную аналитику'};
    return {date, status: 'ready', analytics: {
      date: a.date ?? date, generatedAt: Number(a.generatedAt) || 0, summary: a.summary,
      indices: {mood: indexValue(a.indices?.mood), energy: indexValue(a.indices?.energy), stress: indexValue(a.indices?.stress), focus: indexValue(a.indices?.focus)},
      discipline: typeof a.discipline === 'number' && Number.isFinite(a.discipline) ? Math.round(Math.max(0, Math.min(100, a.discipline))) : null,
      recommendations: Array.isArray(a.recommendations) ? a.recommendations.filter((item): item is string => typeof item === 'string' && !!item.trim()) : [],
      counts: {diary: 0, habitsDone: 0, habitsScheduled: 0, tasks: 0, agents: 0, people: 0, ...(a.counts ?? {})},
    }};
  }
  if (value.status === 'empty' || value.status === 'missing') return {date, status: value.status};
  if (value.status === 'error') return {date, status: 'error', error: (value as {error?: string}).error || 'Аналитика недоступна'};
  return {date, status: 'error', error: 'Сервер вернул непонятный ответ'};
}

/**
 * Generate (or regenerate) and wait for the result. The model can take up to two minutes while a phone RPC gives up after
 * 30 s; the server keeps working and stores the day, so a dropped call turns into polling `analytics.day` until it is ready.
 */
export async function generateAndWait(date: string, force: boolean, wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms)), api = analyticsApi): Promise<DayResult> {
  // For «Пересобрать» the stored version's stamp is read first, so polling can tell the new analysis from the old one.
  const before = force ? await api.day(date).then(result => normalizeResult(result, date)).catch(() => null) : null;
  const oldStamp = before?.status === 'ready' ? before.analytics.generatedAt : 0;
  try {
    return normalizeResult(await (force ? api.regenerate(date) : api.generate(date)), date);
  } catch (failure) {
    // No link or a refusal does not become a two-minute wait: the screen answers at once.
    const code = errorCode(failure);
    if (OFFLINE_CODES.includes(code) || DENIED.includes(code) || code === 'FORBIDDEN' || roleForbidden(failure)) throw failure;
    const started = Date.now();
    while (Date.now() - started < 150_000) {
      await wait(5000);
      const next = await api.day(date).then(result => normalizeResult(result, date)).catch(() => null);
      if (next?.status === 'ready' && next.analytics.generatedAt > oldStamp) return next;
      if (next?.status === 'empty') return next;
    }
    return {date, status: 'error', error: `Не дождались ответа сервера. ${errorText(failure)}`};
  }
}

/* ───────────── D17 ───────────── */
const MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const WEEKDAYS_SHORT = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
/** The header's day in words: «Сегодня, 20 ноября» / «Вчера, 19 ноября» / «Пн, 16 ноября» (with the year when it is not this one). */
export function dayHeadline(date: string, now = new Date()): string {
  const at = ymdToDate(date), base = `${at.getDate()} ${MONTHS_GEN[at.getMonth()]}${at.getFullYear() === now.getFullYear() ? '' : ` ${at.getFullYear()}`}`;
  if (date === today(now)) return `Сегодня, ${base}`;
  if (date === yesterday(now)) return `Вчера, ${base}`;
  const weekday = WEEKDAYS_SHORT[at.getDay()]!;
  return `${weekday.charAt(0).toUpperCase()}${weekday.slice(1)}, ${base}`;
}
/** The strip of days ending at `end`, oldest first: `count` days, each marked when it has stored analytics. */
export function dayStrip(end: string, count: number, dates: readonly string[] = []): {date: string; day: number; weekday: number; has: boolean}[] {
  const stored = new Set(dates);
  return Array.from({length: count}, (_, index) => {
    const date = shiftYmd(end, index - (count - 1)), at = ymdToDate(date);
    return {date, day: at.getDate(), weekday: at.getDay(), has: stored.has(date)};
  });
}
export const STRIP_STEP = 14;
/** Enough blocks of 14 days that `date` is in the strip. */
export function stripDepth(date: string, last: string, depth: number): number {
  let need = depth;
  while (shiftYmd(last, -(need * STRIP_STEP - 1)) > date) need += 1;
  return need;
}
export const weekdayShort = (weekday: number) => WEEKDAYS_SHORT[weekday]!;
/** The word instead of a colour: the level of the value itself, 7 and more is «высокий», 4 to 7 «средний», below «низкий». */
export const indexLevel = (value: number): 'высокий' | 'средний' | 'низкий' => value >= 7 ? 'высокий' : value >= 4 ? 'средний' : 'низкий';
