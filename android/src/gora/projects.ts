import {useEffect, useState} from 'react';
import type {AiTaskCard} from '../crm/ai-cards';
import {shortDate} from '../format';
import {invalidate, useResource} from '../api';
import {call, rpcPath} from '../native';
import {toolTitle} from './tool-steps';

/** projectOrchestrator.overview / tasks wire shapes (server project-orchestrator.ts). */
export type TaskStatus = 'queued' | 'running' | 'needs_input' | 'stalled' | 'done' | 'failed' | 'cancelled';
/**
 * 2.0.0-beta.14 (server tasks-ux): `attention` says why a task needs the owner — `reason` is ready Russian text («ошибка: модель
 * недоступна», «нет активности 12 мин», «ждёт ответа владельца»); `dismissed` tasks («Скрыть») are final and never listed as active.
 */
export type TaskAttention = {kind: 'failed' | 'stalled' | 'needs_input'; reason: string; since: number; error: string | null; modelUnavailable: boolean};
/** The tool a task is on (`currentStep`, live run only) or ran last (`lastStep`): server `execution-view.ts`, top level of the task, `at` in epoch ms. */
export type TaskStep = {tool: string; label: string | null; at: number};
export type ProjectTask = {id: string; projectId: string; taskChatId: string; status: TaskStatus; provider: string; model: string | null; effort?: string | null; title: string;
  execution?: {activeRunIds?: string[]; lastActivityAt?: string | number | null; errorText?: string | null; [key: string]: unknown}; brief?: {goal?: string} | null; report?: {summary?: string} | string | null; lastError?: string | null; taskSubChatId?: string | null; updatedAt?: string | number | null; createdAt?: string | number | null;
  attention?: TaskAttention | null; dismissed?: boolean; currentStep?: TaskStep | null; lastStep?: TaskStep | null};
export type ProjectOverview = {id: string; name: string; path: string; projectChatId: string | null; tasks: ProjectTask[]};

export const ACTIVE: TaskStatus[] = ['queued', 'running', 'needs_input', 'stalled'];
/** Working or waiting: never a failed (by status or attention), cancelled, done or dismissed task. */
export const isActive = (task: ProjectTask) => !task.dismissed && (isRestarting(task) || (ACTIVE.includes(task.status) && task.attention?.kind !== 'failed'));
const rawFailed = (task: ProjectTask) => !task.dismissed && (task.status === 'failed' || task.attention?.kind === 'failed');

/**
 * 2.0.0-beta.41: «Повторить» answers on the spot. The server's task row can still say «failed» (old last_error, stale attention) for a
 * moment after retryTask; for up to 45 s the phone shows «Запускается…» instead — until the task is seen working, waiting or done, or
 * fails again after the retry. Module state, shared by every list and the task chat.
 */
const RESTART_MS = 45000;
const restarting = new Map<string, {since: number | null; until: number; timer: ReturnType<typeof setTimeout> | null}>();
const restartListeners = new Set<() => void>();
const notifyRestart = () => restartListeners.forEach(listener => listener());
/**
 * Only server time is compared: the failure stamp (`attention.since`) seen when «Повторить» was pressed is remembered, any other stamp
 * later is a new failure (the phone's clock is never compared with the server's). One timer per mark ends the window and re-renders.
 */
export function markRestarting(task: ProjectTask, now = Date.now()) {
  const old = restarting.get(task.id);
  if (old?.timer) clearTimeout(old.timer);
  const timer = setTimeout(() => {const mark = restarting.get(task.id); if (mark) {mark.timer = null; notifyRestart();}}, RESTART_MS + 100);
  (timer as {unref?: () => void}).unref?.();
  restarting.set(task.id, {since: toMs(task.attention?.since) ?? null, until: now + RESTART_MS, timer});
  notifyRestart();
}
const dropMark = (taskId: string) => {const mark = restarting.get(taskId); if (mark?.timer) clearTimeout(mark.timer); return restarting.delete(taskId);};
export function clearRestarting(taskId: string) {if (dropMark(taskId)) notifyRestart();}
export function resetRestarting() {[...restarting.keys()].forEach(dropMark); notifyRestart();}
export function subscribeRestarting(listener: () => void) {restartListeners.add(listener); return () => {restartListeners.delete(listener);};}
export function isRestarting(task: ProjectTask, now = Date.now()): boolean {
  const mark = restarting.get(task.id);
  if (!mark || task.dismissed || now > mark.until) return false;
  if (rawFailed(task)) {
    // A failure stamp different from the one seen at «Повторить» is a new failure: show it.
    const failedAt = toMs(task.attention?.since) ?? null;
    return !(failedAt !== null && failedAt !== mark.since);
  }
  return !(task.status === 'needs_input' || task.status === 'done' || task.status === 'cancelled' || (task.status === 'running' && !!task.execution?.activeRunIds?.length));
}
/** Re-renders the caller when a task starts restarting and again when the window ends (markRestarting's timer notifies). */
export function useRestarting(): void {
  const [, force] = useState(0);
  useEffect(() => {
    const bump = () => force(value => value + 1);
    const off = subscribeRestarting(bump);
    return off;
  }, []);
}

/** Shown in lists: everything but dismissed tasks. */
export const isVisible = (task: ProjectTask) => !task.dismissed;
/** Failed (never active, never a dot): «Ошибка» with Повторить / Скрыть. */
export const isFailed = (task: ProjectTask) => rawFailed(task) && !isRestarting(task);
/**
 * Waits for the owner (the attention dot): an answer or a look at a stalled task. `attention: null` from a tasks-ux server means
 * nothing is pending (e.g. a resolved plan approval) whatever the status; only an older server (no field) falls back to the status.
 */
export const needsOwner = (task: ProjectTask) => !task.dismissed && !isFailed(task) && (task.attention !== undefined ? !!task.attention && task.attention.kind !== 'failed' : task.status === 'needs_input' || task.status === 'stalled');
const capital = (text: string) => text.charAt(0).toLocaleUpperCase('ru-RU') + text.slice(1);
/** Why the task needs the owner, in one line, capitalised (server text; a local fallback for older servers). */
export function attentionReason(task: ProjectTask): string | null {
  const reason = rawReason(task);
  return reason ? capital(reason) : null;
}
/** The first line of the task's current error (`lastError` is the newest; the run's errorText can be from before a retry). */
export const errorLine = (text: unknown): string => (typeof text === 'string' ? text.split('\n').map(line => line.trim()).find(Boolean) : '') || 'не удалось';
function rawReason(task: ProjectTask): string | null {
  if (isRestarting(task)) return null;
  if (task.attention?.reason) return task.attention.reason;
  if (isFailed(task)) return `ошибка: ${errorLine(task.lastError || task.execution?.errorText)}`;
  if (task.attention === null) return null;
  if (task.status === 'needs_input') return 'ждёт ответа владельца';
  if (task.status === 'stalled') return 'нет активности';
  return null;
}
/** The status word shown on a task: a failure wins over a stale running/needs_input status. */
export const statusOf = (task: ProjectTask): TaskStatus => isRestarting(task) ? 'queued' : isFailed(task) ? 'failed' : task.attention?.kind === 'needs_input' ? 'needs_input' : task.attention?.kind === 'stalled' ? 'stalled' : task.status;
export const STATUS_LABEL: Record<TaskStatus, string> = {queued: 'В очереди', running: 'В работе', needs_input: 'Ждёт ответа', stalled: 'Застряла', done: 'Готово', failed: 'Ошибка', cancelled: 'Отменена'};
/** The status word shown for a task: «Запускается…» right after «Повторить», else the status label. */
export const statusText = (task: ProjectTask): string => isRestarting(task) ? 'Запускается…' : STATUS_LABEL[statusOf(task)];
const TONE: Record<TaskStatus, AiTaskCard['status']> = {queued: 'queued', running: 'running', needs_input: 'waiting', stalled: 'waiting', done: 'done', failed: 'failed', cancelled: 'cancelled'};
/** Priority for "what needs me first": waiting for an answer, stuck, working, queued, then finished. */
export const ORDER: Record<TaskStatus, number> = {needs_input: 0, stalled: 1, running: 2, queued: 3, failed: 4, done: 5, cancelled: 6};

/** A Gora task as CRM's helper card (face, dotted progress, status). */
export function toHelperCard(task: ProjectTask, index: number): AiTaskCard {
  const summary = typeof task.report === 'string' ? task.report : task.report?.summary;
  return {kind: 'ai_task', taskId: task.id, replyId: null, index, title: task.title || 'Задача', status: TONE[statusOf(task)],
    steps: task.execution?.activeRunIds?.length ? 3 : task.status === 'done' ? 8 : 0,
    current: needsOwner(task) ? attentionReason(task) : null,
    summary: summary ?? null, error: isFailed(task) ? attentionReason(task) : null} as unknown as AiTaskCard;
}

export const OVERVIEW = rpcPath('projectOrchestrator.overview');
export function useOverview(active: boolean, poll = 15000) {
  const overview = useResource<ProjectOverview[]>(OVERVIEW, {active, poll, topics: ['projects', 'tasks'], cache: false});
  // Every screen that lists projects teaches the project-chat cache, so opening one is instant.
  useEffect(() => {if (overview.data) primeProjectChats(overview.data);}, [overview.data]);
  return overview;
}
export function refreshProjects() {invalidate('projects', 'tasks');}

/* ───────────── 2.0.0-beta.40 tasks-ux: lists, filters, summaries, the project-chat cache ───────────── */

export type TaskFilter = 'all' | 'waiting' | 'running' | 'done' | 'failed' | 'cancelled';
export const TASK_FILTERS: {id: TaskFilter; label: string}[] = [
  {id: 'all', label: 'Все'}, {id: 'waiting', label: 'Ждут ответа'}, {id: 'running', label: 'В работе'}, {id: 'done', label: 'Готово'}, {id: 'failed', label: 'Ошибки'}, {id: 'cancelled', label: 'Отменены'},
];
/** Which chip a task belongs to (every visible task is under «Все»; stopped ones also under «Отменены»). */
export function matchesFilter(task: ProjectTask, filter: TaskFilter): boolean {
  if (!isVisible(task)) return false;
  switch (filter) {
    case 'all': return true;
    case 'waiting': return needsOwner(task);
    case 'running': return isActive(task) && !needsOwner(task);
    case 'done': return !isFailed(task) && task.status === 'done';
    case 'failed': return isFailed(task);
    case 'cancelled': return !isFailed(task) && task.status === 'cancelled';
  }
}
export function taskCounts(tasks: ProjectTask[]): Record<TaskFilter, number> {
  const counts: Record<TaskFilter, number> = {all: 0, waiting: 0, running: 0, done: 0, failed: 0, cancelled: 0};
  for (const task of tasks) for (const filter of Object.keys(counts) as TaskFilter[]) if (matchesFilter(task, filter)) counts[filter]++;
  return counts;
}
export function toMs(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const ms = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}
/** The last sign of life: the runner's last activity, else the last update, else creation. */
export const lastActivity = (task: ProjectTask): number | null => toMs(task.execution?.lastActivityAt) ?? toMs(task.updatedAt) ?? toMs(task.createdAt);
/** Most urgent first (answer needed, stuck, working, queued, failed, done), freshest first within a group. */
export const sortTasks = (tasks: ProjectTask[]): ProjectTask[] => [...tasks].sort((a, b) => ORDER[statusOf(a)] - ORDER[statusOf(b)] || (lastActivity(b) ?? 0) - (lastActivity(a) ?? 0));
const oneLine = (text: unknown, max = 200) => typeof text === 'string' ? text.replace(/\s+/gu, ' ').trim().slice(0, max) : '';
/** The agent's result summary for a finished task (the server's `report.summary`, or a plain-string report), whitespace collapsed. */
export function reportSummary(task: ProjectTask): string | null {
  const text = oneLine(typeof task.report === 'string' ? task.report : task.report?.summary, 400);
  return text || null;
}
/** One step as a short line: the server's label (file, command, pattern), else the tool's Russian name; a plain string (older servers) as is. */
export function stepLine(step: unknown): string {
  if (typeof step === 'string') return oneLine(step, 120);
  if (!step || typeof step !== 'object') return '';
  const {label, tool} = step as {label?: unknown; tool?: unknown};
  return oneLine(label, 120) || (typeof tool === 'string' && tool ? toolTitle(tool) : '');
}
/**
 * «What it is doing now», one line: why it needs the owner (server text), else the runner's step (`task.currentStep` while a run is live,
 * else `task.lastStep`, both top-level objects `{tool, label, at}`), else nothing (never the goal: it only restates the title).
 * Finished tasks have no «now» (their result summary is shown instead).
 */
export function taskNow(task: ProjectTask): string | null {
  if (isRestarting(task)) return 'Агент запускается';
  if (isFailed(task) || needsOwner(task)) return attentionReason(task);
  if (task.status === 'done') return null;
  if (task.status === 'cancelled') return 'Остановлена';
  const step = stepLine(task.currentStep) || stepLine(task.lastStep) || stepLine(task.execution?.currentStep) || stepLine(task.execution?.lastStep);
  if (step) return step;
  if (task.status === 'queued') return 'Ждёт очереди';
  return null; // the server sends no step: show nothing rather than a restatement of the title
}
/* ───────────── 2.0.0-beta.41: search, sort, the shared text of a task ───────────── */
export type TaskSort = 'urgent' | 'fresh' | 'old' | 'title';
export const TASK_SORTS: {id: TaskSort; label: string}[] = [{id: 'urgent', label: 'Сначала срочные'}, {id: 'fresh', label: 'Сначала новые'}, {id: 'old', label: 'Сначала старые'}, {id: 'title', label: 'По названию'}];
export function sortTasksBy(tasks: ProjectTask[], sort: TaskSort): ProjectTask[] {
  if (sort === 'urgent') return sortTasks(tasks);
  const at = (task: ProjectTask) => lastActivity(task) ?? 0;
  return [...tasks].sort(sort === 'fresh' ? (a, b) => at(b) - at(a) : sort === 'old' ? (a, b) => at(a) - at(b) : (a, b) => (a.title || '').localeCompare(b.title || '', 'ru'));
}
/** Title, goal, project, status word and result summary, case-insensitive; every word of the query must be found. */
export function searchTasks(tasks: ProjectTask[], query: string, projectOf?: (task: ProjectTask) => string | undefined): ProjectTask[] {
  const words = query.toLocaleLowerCase('ru-RU').split(/\s+/u).filter(Boolean);
  if (!words.length) return tasks;
  return tasks.filter(task => {
    const hay = [task.title, task.brief?.goal, projectOf?.(task), statusText(task), reportSummary(task)].filter(Boolean).join(' ').toLocaleLowerCase('ru-RU');
    return words.every(word => hay.includes(word));
  });
}
/** A header summary and the last assistant message are the same text (or one holds the other): show it once. */
export function sameText(a: string | null | undefined, b: string | null | undefined): boolean {
  const norm = (text: string | null | undefined) => (text ?? '').toLocaleLowerCase('ru-RU').replace(/[\s*_`#>•\-–—.,;:!?«»"'()]+/gu, ' ').trim();
  const x = norm(a), y = norm(b);
  if (x.length < 12 || y.length < 12) return !!x && x === y;
  return x === y || y.includes(x) || x.includes(y);
}

/** The device role may stop and retry through the same routes the chat menu already uses (cancelTask, retryTask). */
export const canStop = (task: ProjectTask) => isActive(task);
export const canRetry = (task: ProjectTask) => isFailed(task);

/** projectId → its orchestrator chat. Module-level so opening a project chat never waits for `projectOrchestrator.ensure` twice. */
export type ProjectChatRef = {chatId: string; subChatId: string | null};
const projectChats = new Map<string, ProjectChatRef>();
export const cachedProjectChat = (projectId: string): ProjectChatRef | null => projectChats.get(projectId) ?? null;
export function rememberProjectChat(projectId: string, ref: ProjectChatRef) {projectChats.set(projectId, ref);}
export function forgetProjectChats() {projectChats.clear();}
/** The overview already knows each project's chat id: remember it (keeping a sub-chat id learnt from `ensure`). */
export function primeProjectChats(overview: ProjectOverview[] | null | undefined) {
  for (const project of overview ?? []) {
    if (!project.projectChatId) continue;
    const known = projectChats.get(project.id);
    projectChats.set(project.id, {chatId: project.projectChatId, subChatId: known?.chatId === project.projectChatId ? known.subChatId : null});
  }
}
/** Cached when the sub-chat is known; otherwise one `ensure` (it also creates the chat when the project has none). */
export async function ensureProjectChat(projectId: string, force = false): Promise<ProjectChatRef> {
  const known = projectChats.get(projectId);
  if (!force && known?.subChatId) return known;
  const result = await call<{chatId: string; subChatId: string}>('projectOrchestrator.ensure', {projectId}, true);
  const ref = {chatId: result.chatId, subChatId: result.subChatId};
  projectChats.set(projectId, ref);
  return ref;
}

/** A row of the chat list: the chat, the task it belongs to (joined by taskChatId) and the freshest time of either. */
export type RecentChat = {id: string; name: string | null; projectId: string; kind?: string | null; updatedAt?: string | number | null; archivedAt?: string | number | null};
export type RecentItem<C extends RecentChat = RecentChat> = {chat: C; task: ProjectTask | null; at: number; kind: ChatFilter};
export function buildRecent<C extends RecentChat>(chats: C[], overview: ProjectOverview[] | null | undefined): RecentItem<C>[] {
  const byChat = new Map<string, ProjectTask>();
  const projectChatIds = new Set<string>();
  for (const project of overview ?? []) {
    if (project.projectChatId) projectChatIds.add(project.projectChatId);
    for (const task of project.tasks) byChat.set(task.taskChatId, task);
  }
  return chats.filter(chat => chat.kind !== 'hub').map(chat => {
    const task = chat.kind === 'task' || byChat.has(chat.id) ? byChat.get(chat.id) ?? null : null;
    return {chat, task, at: Math.max(toMs(chat.updatedAt) ?? 0, task ? lastActivity(task) ?? 0 : 0), kind: classifyChat(chat, projectChatIds, !!task)};
  }).sort((a, b) => b.at - a.at);
}
export type ChatFilter = 'all' | 'project' | 'task' | 'chat';
/**
 * «Проекты» are the projects' own chats: `kind: 'project'`, or (the server often sends them as plain chats) a chat that the overview
 * names as a project's main chat. A chat of a task is «Задачи», including one the server did not label `task`.
 */
export const classifyChat = (chat: RecentChat, projectChatIds: ReadonlySet<string>, hasTask: boolean): ChatFilter =>
  chat.kind === 'project' || chat.kind === 'orchestrator' || projectChatIds.has(chat.id) ? 'project' : chat.kind === 'task' || hasTask ? 'task' : 'chat';

/** «только что», «5 мин назад», «3 ч назад», «вчера», then the date: time since the last activity (never a bare clock time). */
export function since(ms: number | null | undefined, now = Date.now()): string {
  if (!ms) return '';
  const minutes = Math.max(0, Math.round((now - ms) / 60000));
  if (minutes < 1) return 'только что';
  if (minutes < 60) return `${minutes} мин назад`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} ч назад`;
  if (minutes < 60 * 48) return 'вчера';
  return shortDate(ms);
}
