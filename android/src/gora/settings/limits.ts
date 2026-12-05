import type {LimitsOverview, LimitWindow, ProviderLimits} from '../contracts';
import {plural} from './mcp';

/** C20 «Лимиты»: how much of every window is left and when it resets. Pure wording and tone, the numbers come from `limits.overview`. */
export type BarTone = 'accent' | 'warning' | 'danger';
/** Accent up to 80 %, warning from 80, danger from 95 (never by colour alone: the percent is written next to the bar). */
export const barTone = (percent: number | null | undefined): BarTone => percent == null ? 'accent' : percent >= 95 ? 'danger' : percent >= 80 ? 'warning' : 'accent';
export const clamp = (percent: number | null | undefined) => percent == null || !Number.isFinite(percent) ? 0 : Math.min(100, Math.max(0, percent));

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** «2 ч 10 мин», «45 мин», «3 дн 4 ч», «меньше минуты». */
export function durationText(ms: number): string {
  if (ms < MIN) return 'меньше минуты';
  const days = Math.floor(ms / DAY), hours = Math.floor((ms % DAY) / HOUR), minutes = Math.floor((ms % HOUR) / MIN);
  if (days) return hours ? `${days} дн ${hours} ч` : `${days} дн`;
  if (hours) return minutes ? `${hours} ч ${minutes} мин` : `${hours} ч`;
  return `${minutes} мин`;
}
export const resetText = (resetsAt: number | null | undefined, now = Date.now()) => resetsAt && resetsAt > now ? `сброс через ${durationText(resetsAt - now)}` : null;
const pad = (n: number) => String(n).padStart(2, '0');
/** «18:40» today, «чт 18:40» another day. */
export function momentText(at: number, now = Date.now()): string {
  const date = new Date(at), today = new Date(now);
  const same = date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() && date.getDate() === today.getDate();
  return same ? `${pad(date.getHours())}:${pad(date.getMinutes())}` : `${['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'][date.getDay()]} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
export function windowName(window: Pick<LimitWindow, 'kind' | 'minutes' | 'scope'>): string {
  const minutes = window.minutes ?? 0;
  const base = window.kind === 'session' || (minutes > 0 && minutes <= 12 * 60) ? `за ${minutes && minutes % 60 === 0 ? `${minutes / 60} ${plural(minutes / 60, 'час', 'часа', 'часов')}` : minutes ? `${minutes} мин` : '5 часов'}`
    : window.kind === 'day' ? 'за день' : window.kind === 'week' ? 'за неделю' : window.kind === 'month' ? 'за месяц' : minutes ? `за ${Math.round(minutes / 60 / 24)} дн` : 'за период';
  const scope = (window.scope ?? '').trim();
  return scope ? `${scope} ${base}` : base.charAt(0).toUpperCase() + base.slice(1);
}
export const percentText = (percent: number | null | undefined) => percent == null ? '—' : `${Math.round(clamp(percent))}%`;
export const exhaustedText = (window: LimitWindow, now = Date.now()) => window.exhausted ? (window.resetsAt && window.resetsAt > now ? `Исчерпано до ${momentText(window.resetsAt, now)}` : 'Исчерпано') : null;

/**
 * How one window reads, honestly: a window whose reset time passed, or one with no percent, says «нет данных» (never 0 and never a stale
 * bar); an exhausted one says so with its reset. `bar` is the share to draw, null for no bar at all.
 */
export type WindowView = {value: string; reset: string | null; bar: number | null; tone: BarTone; state: 'value' | 'exhausted' | 'unknown' | 'expired'};
export function windowView(window: LimitWindow, now = Date.now()): WindowView {
  if (window.resetsAt != null && window.resetsAt <= now) return {value: 'нет данных', reset: `сброс был ${momentText(window.resetsAt, now)}`, bar: null, tone: 'accent', state: 'expired'};
  const known = window.usedPercent != null && Number.isFinite(window.usedPercent);
  const reset = exhaustedText(window, now) ?? resetText(window.resetsAt, now);
  if (window.exhausted || (known && (window.usedPercent as number) >= 100)) return {value: known ? percentText(window.usedPercent) : 'исчерпан', reset, bar: 100, tone: 'danger', state: 'exhausted'};
  if (!known) return {value: 'нет данных', reset, bar: null, tone: 'accent', state: 'unknown'};
  return {value: percentText(window.usedPercent), reset, bar: clamp(window.usedPercent), tone: barTone(window.usedPercent), state: 'value'};
}

export const headingOf = (provider: ProviderLimits) => [provider.label, provider.account, provider.plan ? provider.plan.charAt(0).toUpperCase() + provider.plan.slice(1) : null].filter(Boolean).join(' · ');
const NUMBER = new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 1});
export const moneyText = (value: number, unit: 'usd' | 'cny' | 'credits') => `${unit === 'usd' ? '$' : unit === 'cny' ? '¥' : ''}${NUMBER.format(Math.round(value * 100) / 100)}${unit === 'credits' ? ' кредитов' : ''}`;
export function creditsText(credits: ProviderLimits['credits']): string | null {
  if (!credits) return null;
  if (credits.unlimited) return 'Без ограничения по сумме';
  if (credits.remaining == null) return null;
  return credits.limit != null ? `Остаток ${moneyText(credits.remaining, credits.unit)} из ${moneyText(credits.limit, credits.unit)}` : `Остаток ${moneyText(credits.remaining, credits.unit)}`;
}
export function tokensText(tokens: number): string {
  if (tokens >= 1_000_000) return `${NUMBER.format(Math.round(tokens / 100_000) / 10)} млн токенов`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)} тыс. токенов`;
  return `${tokens} ${plural(tokens, 'токен', 'токена', 'токенов')}`;
}
export const estimateText = (estimate: ProviderLimits['estimate']) => estimate ? `Gora за 7 дней: ${tokensText(estimate.tokensWeek)}, ${estimate.runsWeek} ${plural(estimate.runsWeek, 'запуск', 'запуска', 'запусков')}` : null;
export const NOTE_TEXT: Record<NonNullable<ProviderLimits['note']>, string> = {
  'no-data': 'Данных пока нет, появятся после первого запроса',
  unsupported: 'У этого ключа нет данных о лимитах',
  'token-expired': 'Войдите заново: данные вернутся после следующего запуска',
  error: 'Не удалось прочитать лимит',
  local: 'Локальная модель, лимитов нет',
};
/** The estimate stands in for numbers only where the provider has no windows (`no-data`, `unsupported`). */
export const estimateShown = (provider: ProviderLimits) => !!provider.estimate && (provider.note === 'no-data' || provider.note === 'unsupported' || (!provider.windows.length && provider.note !== 'local'));
export const blockedText = (blockedUntil: number | null | undefined, now = Date.now()) => blockedUntil && blockedUntil > now ? `Запросы отклоняются до ${momentText(blockedUntil, now)}` : null;
export function updatedText(at: number | null | undefined, now = Date.now()): string | null {
  if (!at) return null;
  const diff = Math.max(0, now - at);
  return diff < MIN ? 'Обновлено только что' : diff < HOUR ? `Обновлено ${Math.floor(diff / MIN)} мин назад` : diff < DAY ? `Обновлено ${Math.floor(diff / HOUR)} ч назад` : `Обновлено ${momentText(at, now)}`;
}
/** A provider the page shows: one with windows, credits, a note or an estimate; the rest would be an empty block. */
export const hasContent = (provider: ProviderLimits) => provider.windows.length > 0 || !!provider.credits || !!provider.note || !!provider.estimate || !!provider.blockedUntil;
export const visibleProviders = (overview: LimitsOverview | null | undefined) => (overview?.providers ?? []).filter(hasContent);
/** The loudest line of the overview for a row elsewhere: «Claude · 92% за 5 часов». */
export function limitsSummary(overview: LimitsOverview | null | undefined): {text: string; tone: 'muted' | 'warning' | 'danger'} | null {
  let worst: {label: string; percent: number; window: LimitWindow} | null = null;
  for (const provider of visibleProviders(overview)) for (const window of provider.windows) if (window.usedPercent != null && (!worst || window.usedPercent > worst.percent)) worst = {label: provider.label, percent: window.usedPercent, window};
  if (!worst) return null;
  return {text: `${worst.label} · ${percentText(worst.percent)} ${windowName(worst.window).toLowerCase()}`, tone: worst.percent >= 95 ? 'danger' : worst.percent >= 80 ? 'warning' : 'muted'};
}
