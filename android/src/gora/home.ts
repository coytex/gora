import {attentionReason, type ProjectTask} from './projects';

/** Rows of «Ждёт вас» before «Все N», and the most it opens to on the spot; beyond that one line leads to «Все задачи». */
export const WAITING_SHOWN = 3, WAITING_EXPANDED = 8;
export const HOME_SCOPE = 'home-waiting';

/** The rows to draw: three, or up to eight when expanded; `more` is how many are left for A03. */
export function visibleWaiting<T>(items: T[], expanded: boolean): {rows: T[]; more: number} {
  if (!expanded) return {rows: items.slice(0, WAITING_SHOWN), more: 0};
  return {rows: items.slice(0, WAITING_EXPANDED), more: Math.max(0, items.length - WAITING_EXPANDED)};
}
/** «Четверг, 20 ноября». */
export const dateLine = (now: Date) => now.toLocaleDateString('ru-RU', {weekday: 'long', day: 'numeric', month: 'long'}).replace(/^./u, letter => letter.toLocaleUpperCase('ru-RU'));
/** The reason shown under a task row, in words (never only a colour): «Проект · Ждёт ответа». */
export const taskRowLine = (task: ProjectTask, project: string) => [project, attentionReason(task)].filter(Boolean).join(' · ');

