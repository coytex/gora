import {plural} from '../format';
/**
 * 2.0.0-beta.15 — pure helpers behind the boards management UI (desktop boards-view-helpers.ts parity).
 * Kept free of React so they can be unit-tested.
 */
export type BoardLike = {id: string; kind?: string | null; archivedAt?: unknown; color?: string | null};

/** Remote CRM boards: the server refuses `restore` / `columnsRestore` / `tasksRestore` there, so deletes are deferred. */
export const isRemoteBoard = (board: Pick<BoardLike, 'kind'> | null | undefined) => board?.kind === 'remote';

/** `boards.list` returns archived boards too; the phone shows them under «Архив». */
export function splitArchived<T extends {archivedAt?: unknown}>(list: T[]): {active: T[]; archived: T[]} {
  const active: T[] = [], archived: T[] = [];
  for (const item of list) (item.archivedAt ? archived : active).push(item);
  return {active, archived};
}

/** `*.reorder({ids})` must list every live item: the new active order first, archived ones keep their tail. */
export const orderWithArchived = (activeIds: string[], archivedIds: string[]) => [...activeIds, ...archivedIds.filter(id => !activeIds.includes(id))];

/** The server refuses to delete a column with open tasks; say so before calling. */
export function columnDeleteBlocker(taskCount: number): string | null {
  if (taskCount <= 0) return null;
  return `Сначала перенесите или удалите задачи в колонке: ${taskCount}`;
}

/** Columns a task can move to (everything except its own). */
export const moveTargets = <T extends {id: string}>(columns: T[], currentColumnId: string) => columns.filter(column => column.id !== currentColumnId);

/** Next free `position` in a column / board. */
export const nextPosition = (items: {position?: number}[]) => items.reduce((max, item) => Math.max(max, item.position || 0), 0) + 1;

/** Human label for a board row's subtitle. */
export function boardSubtitle(board: {description?: string | null; kind?: string | null; archivedAt?: unknown}): string {
  const base = board.description?.trim() || (isRemoteBoard(board) ? 'Общая доска из CRM' : 'Доска задач');
  return board.archivedAt ? `${base} · в архиве` : base;
}

/* ───────────── D09/D10/D11/D12 (plan 2.0) ───────────── */
export type BoardCounts = {open: number; done: number; overdue: number; dueToday: number};
/** `boards.summary` is the one source of the numbers on D09; an older server without it simply shows no numbers. */
export const boardSummaryInput = (now = new Date()) => ({todayStart: new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime(), todayEnd: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - 1});
const tasksWord = (n: number) => {const m = n % 100, d = n % 10; return m >= 11 && m <= 14 ? 'задач' : d === 1 ? 'задача' : d >= 2 && d <= 4 ? 'задачи' : 'задач';};
/** «12 задач · 3 просрочено»; «Нет задач»; nothing while the counts have not arrived. */
export function boardLine(counts: BoardCounts | undefined): string {
  if (!counts) return '';
  if (!counts.open && !counts.done) return 'Нет задач';
  return [`${counts.open} ${tasksWord(counts.open)}`, counts.overdue ? `${counts.overdue} просрочено` : ''].filter(Boolean).join(' · ');
}
/** A due date in words: «сегодня», «завтра», «просрочено 2 дня»; the year is shown only when it is not the current one. */
export function dueWords(due: number | null, now = new Date()): {text: string; overdue: boolean} | null {
  if (due === null) return null;
  const midnight = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diff = Math.round((midnight(new Date(due)) - midnight(now)) / 86400000);
  if (diff === 0) return {text: 'сегодня', overdue: false};
  if (diff === 1) return {text: 'завтра', overdue: false};
  if (diff < 0) return {text: `просрочено ${-diff} ${plural(-diff, 'день', 'дня', 'дней')}`, overdue: true};
  const date = new Date(due), year = date.getFullYear() !== now.getFullYear();
  return {text: date.toLocaleDateString('ru-RU', year ? {day: 'numeric', month: 'short', year: 'numeric'} : {day: 'numeric', month: 'short'}).replace(/ г\.$/, '').replace('.', ''), overdue: false};
}
/** D10 filters; «Мои» needs to know who the owner is on this board. */
export type TaskFilter = 'all' | 'mine' | 'due' | 'overdue';
export const TASK_FILTERS: {id: TaskFilter; label: string}[] = [{id: 'all', label: 'Все'}, {id: 'mine', label: 'Мои'}, {id: 'due', label: 'Со сроком'}, {id: 'overdue', label: 'Просрочено'}];
export const MINE_HINT = 'Укажите себя в участниках';
/** D12: the three columns of one tap in an empty board. */
export const DEFAULT_COLUMNS = ['К выполнению', 'В работе', 'Готово'] as const;
/** A member key for `boards.membersCreate` (the server wants a stable key; a local board has no CRM id). */
export const memberKey = (name: string, now = Date.now()) => `local:${name.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'member'}:${now}`;
