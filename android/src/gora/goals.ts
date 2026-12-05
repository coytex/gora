import {call} from '../native';
import {toMs} from '../screens/life/shared';
import {plural} from './today-mood';

/**
 * 2.0.0-beta.15 Goals v2 (server `goals.*`, migration 0049): typed wire shapes, Russian labels and the write helpers.
 * BREAKING vs beta.14: `goals.create` / `goals.update` return `{goal, completedNow}` — the UI celebrates on `completedNow`.
 * Dates arrive as ISO strings or epoch ms (`toMs`); the router inputs want epoch ms.
 */
export type GoalStatus = 'active' | 'paused' | 'done' | 'cancelled';
/** 2.0.0-beta.18: `habits` = done scheduled days over scheduled days of the linked habits across 28 days (server-computed). */
export type ProgressMode = 'value' | 'manual' | 'steps' | 'habits';
export type LinkKind = 'habit' | 'board_task' | 'reminder';
export type GoalSummary = {
  id: string; title: string; description: string | null; emoji: string | null; category: string | null; color: string | null;
  targetValue: number | null; currentValue: number; unit: string | null; deadline: unknown; status: GoalStatus; progressMode: ProgressMode; manualProgress: number | null;
  sortOrder: number; completedAt: unknown; createdAt?: unknown; updatedAt?: unknown;
  progress: number | null; nextStep: string | null; daysLeft: number | null; steps: {done: number; total: number}; milestoneCount: number; linkCounts: {habit: number; board_task: number; reminder: number};
};
export type Milestone = {id: string; goalId: string; title: string; done: number; doneAt: unknown; dueDate: unknown; position: number};
export type GoalLink = {id: string; kind: LinkKind; targetId: string; title: string; status: string | null; streak?: number; doneToday?: boolean; missing: boolean};
export type GoalEvent = {id: string; goalId: string; kind: string; body: string | null; value: number | null; createdAt: unknown};
export type GoalDetail = GoalSummary & {milestones: Milestone[]; links: GoalLink[]; events: GoalEvent[]};
export type MutationResult = {goal: GoalSummary; completedNow: boolean};
export type GoalInput = {title?: string; description?: string | null; emoji?: string | null; category?: string | null; color?: string | null; targetValue?: number | null; currentValue?: number; unit?: string | null; deadline?: number | null; status?: GoalStatus; progressMode?: ProgressMode; manualProgress?: number | null};

export const GOAL_ACCENT = '#8B5CF6';
export const STATUS_LABEL: Record<GoalStatus, string> = {active: 'В работе', paused: 'На паузе', done: 'Достигнута', cancelled: 'Отменена'};
export const MODE_LABEL: Record<ProgressMode, string> = {value: 'Число', manual: 'Вручную', steps: 'По шагам', habits: 'По привычкам'};
export const MODE_HINT: Record<ProgressMode, string> = {value: 'Текущее значение к целевому: 12 из 24 книг.', manual: 'Процент выставляете сами.', steps: 'Доля сделанных шагов и связанных задач.', habits: 'Доля выполненных дней связанных привычек за 4 недели.'};
export const LINK_LABEL: Record<LinkKind, {one: string; many: string}> = {habit: {one: 'Привычка', many: 'Привычки'}, board_task: {one: 'Задача', many: 'Задачи'}, reminder: {one: 'Напоминание', many: 'Напоминания'}};
export const CATEGORY_SUGGESTIONS = ['Здоровье', 'Карьера', 'Финансы', 'Учёба', 'Семья', 'Спорт', 'Творчество', 'Путешествия', 'Дом'];
export type Scope = 'active' | 'paused' | 'done';
export const SCOPES: {value: Scope; label: string}[] = [{value: 'active', label: 'Активные'}, {value: 'paused', label: 'На паузе'}, {value: 'done', label: 'Завершённые'}];
/** Finished goals (done + cancelled) share the «Завершённые» segment. */
export const inScope = (status: string, scope: Scope) => scope === 'done' ? status === 'done' || status === 'cancelled' : status === scope;
export const isFinished = (goal: Pick<GoalSummary, 'status'>) => goal.status === 'done' || goal.status === 'cancelled';
/** Server colours are free strings; React Native throws on unknown ones. */
export const goalColor = (value: string | null | undefined): string => value && /^#[0-9a-f]{6}$/i.test(value.trim()) ? value.trim() : GOAL_ACCENT;

export const formatNumber = (value: number) => Number.isFinite(value) ? new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 2}).format(value) : '0';
/** «12 / 24 книги» · «12 книг» · «45%» · «3 из 5 шагов» */
export function progressCaption(goal: Pick<GoalSummary, 'progressMode' | 'currentValue' | 'targetValue' | 'unit' | 'manualProgress' | 'steps'> & {progress?: number | null; linkCounts?: {habit: number}}): string {
  const unit = goal.unit?.trim() ? ` ${goal.unit.trim()}` : '';
  if (goal.progressMode === 'habits') return !goal.linkCounts || goal.linkCounts.habit === 0 ? 'привычек пока нет' : goal.progress === null || goal.progress === undefined || goal.progress <= 0 ? 'привычки ещё не отмечались' : `${Math.round(goal.progress)}% дней по привычкам`;
  // 2.0.0-beta.15 notebook rule: nothing done yet reads as what lies ahead, never «0 / N» or «0%».
  if (goal.progressMode === 'steps') return goal.steps.total === 0 ? 'шагов пока нет' : goal.steps.done === 0 ? `${goal.steps.total} ${plural(goal.steps.total, 'шаг', 'шага', 'шагов')} впереди` : `${goal.steps.done} из ${goal.steps.total} ${plural(goal.steps.total, 'шага', 'шагов', 'шагов')}`;
  if (goal.progressMode === 'manual') return goal.manualProgress === null || goal.manualProgress === undefined ? 'прогресс не задан' : goal.manualProgress <= 0 ? 'ещё не начата' : `${Math.round(goal.manualProgress)}%`;
  if (goal.targetValue !== null && goal.targetValue > 0) return goal.currentValue > 0 ? `${formatNumber(goal.currentValue)} / ${formatNumber(goal.targetValue)}${unit}` : `цель — ${formatNumber(goal.targetValue)}${unit}`;
  if (goal.currentValue <= 0) return 'ещё не начата';
  return `${formatNumber(goal.currentValue)}${unit}`;
}
export type DeadlineTone = 'overdue' | 'urgent' | 'soon' | 'normal';
/** «осталось 12 дней» · «дедлайн завтра» · «срок прошёл · обновить срок?» · «осталось ≈ 3 месяца» */
export function deadlineLabel(daysLeft: number | null, status?: GoalStatus): {text: string; tone: DeadlineTone} | null {
  if (daysLeft === null || daysLeft === undefined) return null;
  if (status === 'done') return {text: 'достигнута', tone: 'normal'};
  // 2.0.0-beta.15 (desktop 0.0.93): a missed deadline is a calm prompt, not an alarm.
  if (daysLeft < 0) return {text: 'срок прошёл · обновить срок?', tone: 'overdue'};
  if (daysLeft === 0) return {text: 'дедлайн сегодня', tone: 'urgent'};
  if (daysLeft === 1) return {text: 'дедлайн завтра', tone: 'urgent'};
  if (daysLeft <= 7) return {text: `осталось ${daysLeft} ${plural(daysLeft, 'день', 'дня', 'дней')}`, tone: 'soon'};
  if (daysLeft >= 60) {const months = Math.round(daysLeft / 30); return {text: `осталось ≈ ${months} ${plural(months, 'месяц', 'месяца', 'месяцев')}`, tone: 'normal'};}
  return {text: `осталось ${daysLeft} ${plural(daysLeft, 'день', 'дня', 'дней')}`, tone: 'normal'};
}
/** Human line for a history event. */
export function eventLabel(event: Pick<GoalEvent, 'kind' | 'body' | 'value'>, unit?: string | null): string {
  switch (event.kind) {
    case 'created': return 'Цель создана';
    case 'status': {const label = STATUS_LABEL[event.body as GoalStatus]; return label ? `Статус: ${label.toLowerCase()}` : 'Статус изменён';}
    case 'progress': return event.body === 'manual' ? `Прогресс: ${event.value ?? 0}%` : `Прогресс: ${formatNumber(event.value ?? 0)}${unit?.trim() ? ` ${unit.trim()}` : ''}`;
    case 'milestone': {const body = event.body ?? ''; if (body.startsWith('✓ ')) return `Шаг выполнен: ${body.slice(2)}`; if (body.startsWith('↺ ')) return `Шаг возвращён: ${body.slice(2)}`; return body || 'Шаг изменён';}
    case 'note': return event.body ?? '';
    default: return event.body ?? event.kind;
  }
}
/** Unique non-empty categories from the owner's goals, then the defaults. */
export function categorySuggestions(goals: {category: string | null}[], extra = CATEGORY_SUGGESTIONS): string[] {
  const seen = new Set<string>(), out: string[] = [];
  for (const raw of [...goals.map(goal => goal.category ?? ''), ...extra]) {const text = raw.trim(), key = text.toLowerCase(); if (!text || seen.has(key)) continue; seen.add(key); out.push(text);}
  return out;
}
/** «3 в работе · 1 на паузе · 2 достигнуты» */
export function countsMeta(goals: {status: string}[]): string | null {
  if (!goals.length) return null;
  const active = goals.filter(goal => goal.status === 'active').length, paused = goals.filter(goal => goal.status === 'paused').length, done = goals.length - active - paused;
  const parts: string[] = [];
  if (active) parts.push(`${active} в работе`);
  if (paused) parts.push(`${paused} на паузе`);
  if (done) parts.push(`${done} ${plural(done, 'завершена', 'завершены', 'завершено')}`);
  return parts.join(' · ');
}
/** Parse «1 500,5» → 1500.5; empty → null; junk → NaN. */
export const parseNumber = (text: string): number | null => text.trim() ? Number(text.replace(/\s/g, '').replace(',', '.')) : null;
export const deadlineMs = (goal: Pick<GoalSummary, 'deadline'>) => toMs(goal.deadline);

/* ───────────── calls (goals router) ───────────── */
export const goalsApi = {
  list: (status?: GoalStatus) => call<GoalSummary[]>('goals.list', status ? {status} : {}),
  get: (id: string) => call<GoalDetail>('goals.get', {id}),
  create: (input: GoalInput & {title: string; milestones?: string[]}) => call<MutationResult>('goals.create', input, true),
  update: (id: string, patch: GoalInput) => call<MutationResult>('goals.update', {id, ...patch}, true),
  remove: (id: string) => call<{success: true}>('goals.delete', {id}, true),
  restore: (id: string) => call<MutationResult>('goals.restore', {id}, true),
  reorder: (ids: string[]) => call<{success: true}>('goals.reorder', {ids}, true),
  milestoneAdd: (goalId: string, title: string, dueDate?: number | null) => call<MutationResult>('goals.milestoneAdd', {goalId, title, ...(dueDate !== undefined ? {dueDate} : {})}, true),
  milestoneUpdate: (id: string, patch: {title?: string; done?: boolean; dueDate?: number | null}) => call<MutationResult>('goals.milestoneUpdate', {id, ...patch}, true),
  milestoneDelete: (id: string) => call<MutationResult>('goals.milestoneDelete', {id}, true),
  milestoneReorder: (goalId: string, ids: string[]) => call<{success: true}>('goals.milestoneReorder', {goalId, ids}, true),
  link: (goalId: string, kind: LinkKind, targetId: string) => call<MutationResult>('goals.link', {goalId, kind, targetId}, true),
  unlink: (linkId: string) => call<{success: true}>('goals.unlink', {linkId}, true),
  noteAdd: (goalId: string, body: string) => call<GoalEvent>('goals.noteAdd', {goalId, body}, true),
  noteDelete: (id: string) => call<{success: true}>('goals.noteDelete', {id}, true),
};
