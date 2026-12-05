/** Russian formatting helpers shared by native screens. */
export function plural(count: number, one: string, few: string, many: string): string {
  const n = Math.abs(count) % 100, d = n % 10;
  if (n > 10 && n < 20) return many; if (d > 1 && d < 5) return few; if (d === 1) return one; return many;
}
export function count(value: number, one: string, few: string, many: string) {return `${value} ${plural(value, one, few, many)}`;}

function valid(value: string | number | null | undefined): Date | null {
  if (value === null || value === undefined || value === '') return null;
  // The server's message time may be epoch milliseconds in a string.
  const date = new Date(typeof value === 'string' && /^\d{10,}$/u.test(value) ? Number(value) : value); return Number.isFinite(date.getTime()) ? date : null;
}
function startOfDay(date: Date) {const copy = new Date(date); copy.setHours(0, 0, 0, 0); return copy;}
export function dayDiff(value: string | number | null | undefined, now = new Date()): number | null {
  const date = valid(value); if (!date) return null;
  return Math.round((startOfDay(date).getTime() - startOfDay(now).getTime()) / 86400000);
}
export function shortDate(value: string | number | null | undefined): string {
  const date = valid(value); if (!date) return '';
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString('ru-RU', sameYear ? {day: 'numeric', month: 'short'} : {day: 'numeric', month: 'short', year: 'numeric'}).replace('.', '');
}
export function longDate(value: string | number | null | undefined): string {
  const date = valid(value); if (!date) return '';
  return date.toLocaleDateString('ru-RU', {day: 'numeric', month: 'long', year: 'numeric'});
}
/** The day a message belongs to, as a stable key («2026-11-18»), '' when the time is unknown. */
export function dayKey(value: string | number | null | undefined): string {
  const date = valid(value); return date ? `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}` : '';
}
/** «Сегодня», «Вчера», «3 нояб.» — the label of a day separator in a chat. */
export function dayLabel(value: string | number | null | undefined): string {
  const diff = dayDiff(value); if (diff === null) return '';
  return diff === 0 ? 'Сегодня' : diff === -1 ? 'Вчера' : shortDate(value);
}
export function time(value: string | number | null | undefined): string {
  const date = valid(value); return date ? date.toLocaleTimeString('ru-RU', {hour: '2-digit', minute: '2-digit'}) : '';
}
/** «Сегодня», «Завтра», «Через 3 дня», «Просрочено на 2 дня». */
export function dueLabel(value: string | null | undefined): {text: string; tone: 'danger' | 'warning' | 'neutral' | 'success'} | null {
  const diff = dayDiff(value); if (diff === null) return null;
  if (diff < 0) return {text: diff === -1 ? 'Вчера' : `Просрочено · ${shortDate(value)}`, tone: 'danger'};
  if (diff === 0) return {text: 'Сегодня', tone: 'warning'};
  if (diff === 1) return {text: 'Завтра', tone: 'warning'};
  if (diff < 7) return {text: shortDate(value), tone: 'neutral'};
  return {text: shortDate(value), tone: 'neutral'};
}
export function relative(value: string | number | null | undefined): string {
  const date = valid(value); if (!date) return '';
  const minutes = Math.round((Date.now() - date.getTime()) / 60000);
  if (minutes < 1) return 'только что'; if (minutes < 60) return `${minutes} мин назад`;
  const diff = dayDiff(value);
  if (diff === 0) return time(value); if (diff === -1) return 'вчера';
  return shortDate(value);
}
export function greeting(now = new Date()): string {
  const hour = now.getHours();
  return hour < 5 ? 'Доброй ночи' : hour < 12 ? 'Доброе утро' : hour < 18 ? 'Добрый день' : 'Добрый вечер';
}
export function firstName(name: string | undefined | null): string {return (name || '').trim().split(/\s+/)[0] || '';}

/** USD amounts are stored as integer micro-dollars (usd6) strings. */
export function usd6(value: string | number | null | undefined): number {
  if (value === null || value === undefined || value === '') return 0;
  const number = Number(value); return Number.isFinite(number) ? number / 1_000_000 : 0;
}
export function money(value: number, compact = false): string {
  if (compact && Math.abs(value) >= 1_000_000) return '$' + (value / 1_000_000).toFixed(1).replace('.', ',').replace(',0', '') + ' млн';
  if (compact && Math.abs(value) >= 10_000) return '$' + (value / 1000).toFixed(1).replace('.', ',').replace(',0', '') + ' тыс';
  return '$' + new Intl.NumberFormat('ru-RU', {minimumFractionDigits: value % 1 ? 2 : 0, maximumFractionDigits: 2}).format(value);
}
export function fileSize(bytes: number | null | undefined): string {
  if (!bytes || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} Б`; if (bytes < 1048576) return `${Math.round(bytes / 1024)} КБ`;
  return `${(bytes / 1048576).toFixed(bytes < 10485760 ? 1 : 0)} МБ`;
}
/** ISO date at local noon, so the chosen calendar day survives timezone conversion. */
export function isoDay(date: Date): string {const copy = new Date(date); copy.setHours(12, 0, 0, 0); return copy.toISOString();}
export function addDays(days: number, from = new Date()): Date {const date = new Date(from); date.setDate(date.getDate() + days); return date;}
