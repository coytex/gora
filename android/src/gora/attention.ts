import {useMemo} from 'react';
import {plural} from '../format';
import {modelLabel} from '../screens/chat/models';
import {attentionReason, isActive, isFailed, isVisible, lastActivity, needsOwner, ORDER, since, statusOf, toMs, useOverview, type ProjectOverview, type ProjectTask} from './projects';
import type {WaitingApprovalItem} from './contracts';
import {byAt, type Reminder} from './life';

const DAY = 86400000;
export type Waiting = {task: ProjectTask; project: ProjectOverview};

/**
 * What needs the owner among the agents' tasks: a question an agent asked, a stalled task, and a failure of the last two days.
 * (A failure the owner hid is `dismissed` and never listed; an old one is history, not news.) Questions first, then the rest.
 */
export function attentionTasks(projects: ProjectOverview[], now = Date.now()): Waiting[] {
  return projects.flatMap(project => project.tasks.filter(task => needsOwner(task) || (isFailed(task) && now - (task.attention?.since ?? toMs(task.updatedAt) ?? 0) < 2 * DAY)).map(task => ({task, project})))
    .sort((a, b) => ORDER[statusOf(a.task)] - ORDER[statusOf(b.task)]);
}

/**
 * The badge on «Чаты» (area A §0.6): what lives in Чаты and projects and waits for the owner: questions and plans of agents, stalled tasks
 * and failures of the last two days (`attentionTasks`), and the tool approvals an agent stopped on (`approvals`, S-A1; none from an older
 * server). Decisions about preview versions are not in it (they open from the «Решения агентов» row), and never the number of running agents.
 */
export const chatsBadge = (projects: ProjectOverview[] | null | undefined, now = Date.now(), approvals = 0): number => attentionTasks(projects ?? [], now).length + Math.max(0, approvals);

/** Working right now and not waiting for anyone (what «Сейчас работают» lists). */
export function runningTasks(projects: ProjectOverview[]): Waiting[] {
  const waiting = new Set(attentionTasks(projects).map(item => item.task.id));
  return projects.flatMap(project => project.tasks.filter(task => isActive(task) && !waiting.has(task.id)).map(task => ({task, project})))
    .sort((a, b) => ORDER[statusOf(a.task)] - ORDER[statusOf(b.task)]);
}

/** A row of Главная «Ждёт вас». */
export type WaitingItem =
  | {kind: 'task'; key: string; task: ProjectTask; project: ProjectOverview}
  | {kind: 'approval'; key: string; approval: WaitingApprovalItem}
  | {kind: 'decisions'; key: string; count: number}
  | {kind: 'reminder'; key: string; reminder: Reminder};

/** An open reminder that is due: overdue or due before the day ends. */
export const reminderDue = (reminder: Reminder, now = Date.now()): boolean => {
  const end = new Date(now); end.setHours(23, 59, 59, 999);
  return reminder.status === 'open' && reminder.at <= end.getTime();
};
const overdue = (reminder: Reminder, now: number) => reminder.status === 'open' && reminder.at < now;
/** Since when the owner has been waited for: the server's stamp, else the task's last sign of life. */
const waitingSince = (task: ProjectTask, now: number) => toMs(task.attention?.since) ?? lastActivity(task) ?? now;

/**
 * Главная «Ждёт вас» (A01): one sorted list, the limit of three is applied by importance, not by kind. Order: (1) the urgent, longest wait
 * first: questions and plans of agents, tool approvals (S-A1), stalled tasks, overdue reminders; (2) failed tasks of the last two days,
 * the freshest first; (3) one row «Решения агентов · N»; (4) the reminders of today that are not late yet. Nothing else (no habits, no
 * calendar, no goals, no running tasks).
 */
export function waitingItems({projects, reminders = [], decisions = 0, approvals = [], now = Date.now()}: {projects: ProjectOverview[]; reminders?: Reminder[]; decisions?: number; approvals?: WaitingApprovalItem[]; now?: number}): WaitingItem[] {
  const tasks = attentionTasks(projects, now);
  const urgent: {at: number; item: WaitingItem}[] = [
    ...tasks.filter(item => !isFailed(item.task)).map(item => ({at: waitingSince(item.task, now), item: {kind: 'task', key: `task:${item.task.id}`, task: item.task, project: item.project} as WaitingItem})),
    ...approvals.map(approval => ({at: approval.createdAt, item: {kind: 'approval', key: `approval:${approval.id}`, approval} as WaitingItem})),
    ...reminders.filter(item => overdue(item, now)).map(reminder => ({at: reminder.at, item: {kind: 'reminder', key: `reminder:${reminder.id}`, reminder} as WaitingItem})),
  ].sort((a, b) => a.at - b.at);
  const failed = tasks.filter(item => isFailed(item.task)).sort((a, b) => waitingSince(b.task, now) - waitingSince(a.task, now))
    .map(item => ({kind: 'task', key: `task:${item.task.id}`, task: item.task, project: item.project}) as WaitingItem);
  const today = reminders.filter(item => reminderDue(item, now) && !overdue(item, now)).sort(byAt).map(reminder => ({kind: 'reminder', key: `reminder:${reminder.id}`, reminder}) as WaitingItem);
  return [...urgent.map(entry => entry.item), ...failed, ...(decisions > 0 ? [{kind: 'decisions', key: 'decisions', count: decisions} as WaitingItem] : []), ...today];
}

/** The badge for the tab bar: shares the overview resource with the screens. */
export function useChatsBadge(approvals = 0, readable = true): number {
  const overview = useOverview(readable, 30000);
  return useMemo(() => (readable ? chatsBadge(overview.data, Date.now(), approvals) : 0), [readable, overview.data, approvals]);
}

/**
 * The «Задачи» tab of a project: «Ждут тебя» (questions, stalled tasks and failures — failures are merged in, with a red dot), «Работают»,
 * «Готово» (finished and stopped, freshest first). A task is in exactly one group; dismissed tasks are in none.
 */
export function taskGroups(tasks: ProjectTask[]): {waiting: ProjectTask[]; working: ProjectTask[]; done: ProjectTask[]} {
  const visible = tasks.filter(isVisible);
  const waiting = visible.filter(task => needsOwner(task) || isFailed(task)).sort((a, b) => ORDER[statusOf(a)] - ORDER[statusOf(b)] || (lastActivity(b) ?? 0) - (lastActivity(a) ?? 0));
  const taken = new Set(waiting.map(task => task.id));
  const working = visible.filter(task => !taken.has(task.id) && isActive(task)).sort((a, b) => ORDER[statusOf(a)] - ORDER[statusOf(b)] || (lastActivity(b) ?? 0) - (lastActivity(a) ?? 0));
  working.forEach(task => taken.add(task.id));
  const done = visible.filter(task => !taken.has(task.id)).sort((a, b) => (lastActivity(b) ?? 0) - (lastActivity(a) ?? 0));
  return {waiting, working, done};
}
/** «2 работают · 1 ждёт тебя»; a quiet project says so. */
export function projectSubtitle(tasks: ProjectTask[]): string {
  const {waiting, working} = taskGroups(tasks);
  const parts = [working.length ? `${working.length} ${plural(working.length, 'работает', 'работают', 'работают')}` : '', waiting.length ? `${waiting.length} ${plural(waiting.length, 'ждёт', 'ждут', 'ждут')} тебя` : ''].filter(Boolean);
  return parts.join(' · ') || 'Агенты не заняты';
}
/** The banner above the project chat's composer: the first agent that waits for an answer. */
export function questionBanner(tasks: ProjectTask[]): {task: ProjectTask; more: number} | null {
  const asking = tasks.filter(task => needsOwner(task) && statusOf(task) === 'needs_input').sort((a, b) => (lastActivity(b) ?? 0) - (lastActivity(a) ?? 0));
  return asking.length ? {task: asking[0], more: asking.length - 1} : null;
}

export type DotKind = 'waiting' | 'failed' | 'running' | 'done' | 'idle';
/** The dot of a task row: waiting (warning), failed (red), working (accent), finished (green), stopped (grey). */
export function taskDot(task: ProjectTask): DotKind {
  const status = statusOf(task);
  return status === 'failed' ? 'failed' : status === 'needs_input' || status === 'stalled' ? 'waiting' : status === 'running' || status === 'queued' ? 'running' : status === 'done' ? 'done' : 'idle';
}
/** The second line of a task row: why it waits or what failed, else «модель · 3 мин назад». */
export function taskLine(task: ProjectTask): string {
  if (isFailed(task) || needsOwner(task)) return attentionReason(task) ?? '';
  const at = lastActivity(task);
  return [modelLabel(task.provider, task.model), at ? since(at) : ''].filter(Boolean).join(' · ');
}
