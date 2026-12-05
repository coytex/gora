import {useMemo} from 'react';
import {useResource} from '../api';
import {rpcPath} from '../native';
import {isActive, since, type ProjectTask} from './projects';
import {engineLabel} from './engine-label';
import type {BackgroundRun, TaskQueueInfo} from './contracts';

/**
 * B03 «Фоновые» and the queue line of a task. The server lists subagent runs (`subagents.backgroundRuns`); a shell or a Monitor row
 * shows up with `kind: 'shell' | 'monitor'`, `taskId` and `command` once the server sends them (a row without `kind` is a subagent).
 * Finished runs leave the group after ten minutes. Nothing here shows a server sentence: every line is worded by the phone.
 */
export const FINISHED_VISIBLE_MS = 10 * 60 * 1000;
export const BACKGROUND_POLL_MS = 5000;
export const BACKGROUND_CHATS_MAX = 20;
export type BackgroundKind = 'subagent' | 'shell' | 'monitor';
export const kindOf = (run: BackgroundRun): BackgroundKind => run.kind === 'shell' || run.kind === 'monitor' ? run.kind : 'subagent';
export const isLive = (run: BackgroundRun) => run.status === 'running' || run.status === 'stalled';

/** The runs the group shows: live ones, and finished ones for ten minutes; newest first, nested subagents of a subagent are its own rows too. */
export function visibleBackground(runs: BackgroundRun[] | null | undefined, now = Date.now()): BackgroundRun[] {
  return (runs ?? []).filter(run => isLive(run) || (run.finishedAt !== null && run.finishedAt !== undefined && now - run.finishedAt < FINISHED_VISIBLE_MS))
    .sort((a, b) => Number(isLive(b)) - Number(isLive(a)) || b.startedAt - a.startedAt);
}
const oneLine = (text: string | null | undefined, max = 80) => (text ?? '').replace(/\s+/gu, ' ').trim().slice(0, max);
/** The row's title: the agent's name or task for a subagent, the command for a shell, the name for a Monitor. */
export function backgroundTitle(run: BackgroundRun): string {
  const kind = kindOf(run);
  if (kind === 'shell') return oneLine(run.command) || oneLine(run.title) || 'Команда';
  return oneLine(run.agentName) || oneLine(run.title) || (kind === 'monitor' ? 'Наблюдение' : 'Помощник');
}
const MINUTES = (from: number, now: number) => {const minutes = Math.max(0, Math.round((now - from) / 60000)); return minutes < 1 ? 'меньше минуты' : minutes < 60 ? `${minutes} мин` : `${Math.floor(minutes / 60)} ч`;};
/** The engine of a subagent row: «Kimi K2 · Глубоко»; the provider alone while the server sends no model; nothing for a shell or a Monitor. */
export const backgroundEngine = (run: BackgroundRun): string => kindOf(run) === 'subagent' ? engineLabel(run) : '';
/** «Подагент · Claude Sonnet 4.5 · 2 мин» / «Оболочка · 4 мин» / «Монитор · 1 мин»; a finished run says how it ended. */
export function backgroundLine(run: BackgroundRun, now = Date.now()): string {
  const kind = kindOf(run);
  const label = kind === 'shell' ? 'Оболочка' : kind === 'monitor' ? 'Монитор' : 'Подагент';
  if (isLive(run)) return [label, backgroundEngine(run), MINUTES(run.startedAt, now)].filter(Boolean).join(' · ');
  const end = run.status === 'succeeded' ? 'завершён' : run.status === 'failed' ? 'ошибка' : 'остановлен';
  return [label, end, run.finishedAt ? since(run.finishedAt, now) : ''].filter(Boolean).join(' · ');
}
/** The word of the status in the sheet. */
export function backgroundStatusText(run: BackgroundRun, now = Date.now()): string {
  if (run.status === 'running') return `Работает · ${MINUTES(run.startedAt, now)}`;
  if (run.status === 'stalled') return 'Не отвечает';
  if (run.status === 'succeeded') return 'Завершена';
  if (run.status === 'stopped') return 'Остановлена';
  if (run.status === 'failed') return 'Ошибка';
  return 'Прервана при перезапуске сервера';
}
/** Only a shell or a Monitor with a task id can be stopped by `runs.stopBackgroundTask`; a subagent is stopped by `subagents.cancel`. */
export const stopTarget = (run: BackgroundRun): {procedure: 'runs.stopBackgroundTask' | 'subagents.cancel'; input: Record<string, string>} | null => {
  if (!isLive(run)) return null;
  if (kindOf(run) === 'subagent') return {procedure: 'subagents.cancel', input: {runId: run.runId}};
  return run.taskId ? {procedure: 'runs.stopBackgroundTask', input: {runId: run.runId, taskId: run.taskId}} : null;
};

/** The chats whose runs the group lists: the project chat and the chats of the working tasks, at most twenty. */
export function backgroundChatIds(projectChatId: string | null | undefined, tasks: ProjectTask[]): string[] {
  const ids = [projectChatId, ...tasks.filter(isActive).map(task => task.taskChatId)].filter((id): id is string => !!id);
  return [...new Set(ids)].slice(0, BACKGROUND_CHATS_MAX);
}
/** Polls every 5 s only while the segment is visible and something runs; otherwise it loads on open and when the tasks change. */
export function useBackgroundRuns(chatIds: string[], active: boolean, running: boolean) {
  const key = chatIds.join(',');
  const path = useMemo(() => chatIds.length ? rpcPath('subagents.backgroundRuns', {chatIds, limit: 50}) : null, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return useResource<BackgroundRun[]>(path, {active, poll: active && running ? BACKGROUND_POLL_MS : undefined, topics: ['tasks'], cache: false});
}

/* ───────────── the queue ───────────── */
const ORDINAL = (n: number) => `${n}-я`;
/** «В очереди · 2-я», or «ждёт «Задача A»» (and «ещё N»), else just «В очереди»; the server's English `reason` is never shown. */
export function queueLine(info: TaskQueueInfo | null | undefined): string {
  if (!info) return 'В очереди';
  const blocked = info.blockedBy ?? [];
  if (blocked.length) {
    const first = oneLine(blocked[0].title, 40);
    return `В очереди · ждёт «${first}»${blocked.length > 1 ? ` и ещё ${blocked.length - 1}` : ''}`;
  }
  if (info.position) return `В очереди · ${ORDINAL(info.position)}`;
  return 'В очереди';
}
