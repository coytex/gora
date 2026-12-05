import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {useInvalidation} from '../api';
import {call} from '../native';
import {callOptional, serverHas} from './capabilities';
import {useDeviceAccess} from './device-access';
import {engineLabel} from './engine-label';
import {isActive, since, statusOf, statusText, taskNow, toMs, lastActivity, useOverview, type ProjectOverview, type ProjectTask} from './projects';

/**
 * «Агенты в работе · N» (A30, A05): one number and one list for everything that works right now. N is the tasks in `running`,
 * `queued`, `needs_input` or `stalled`, plus the helpers of projects (`subagents.activeRuns`), plus the answers being written in free
 * conversations and in Gora (`runs.listActive`, `projectOrchestrator.headlessRuns`) — each run counted once, whichever list reports it.
 * A task's own run is the task, not a second agent. No server field is required: a server without the helper list counts none.
 */
export type RunLike = {id?: string | null; runId?: string | null; subChatId?: string | null; chatId?: string | null; projectId?: string | null; taskId?: string | null; status?: string | null; title?: string | null; name?: string | null; agentName?: string | null; provider?: string | null; model?: string | null; effort?: string | null; startedAt?: number | null};
const ENDED = ['done', 'succeeded', 'completed', 'complete', 'finished', 'failed', 'error', 'cancelled', 'canceled', 'stopped', 'aborted', 'interrupted'];
const runKey = (run: RunLike, fallback: string) => String(run.id ?? run.runId ?? run.subChatId ?? fallback);
const live = (run: RunLike) => !ENDED.includes(String(run.status ?? '').toLowerCase());

export type AgentRow = {
  key: string; kind: 'task' | 'chat' | 'helper'; title: string; /** «текущий шаг · 2 мин» or «Ждёт ответа» */ line: string; waiting: boolean; stoppable: boolean;
  task?: ProjectTask; projectId?: string; chatKey?: string | null; runId?: string | null; subChatId?: string | null;
  /** a helper row: its engine («Kimi K2 · Глубоко», or the provider alone) for the step sheet */
  engine?: string; provider?: string | null; model?: string | null; effort?: string | null;
};
export type AgentGroup = {id: string; /** the label of the group: «Ждут вас», a project, «Беседы» */ title: string; rows: AgentRow[]; /** «Помощники · 2» of a project group */ helpers: number; /** the helpers of the group (the line «Помощники · N» opens them) */ helperRows?: AgentRow[]; projectId?: string};
export type AgentsView = {count: number; groups: AgentGroup[]};
export type ChatNamer = (run: RunLike) => {key: string | null; title: string} | null;

export const EMPTY_AGENTS: AgentsView = {count: 0, groups: []};

/** The step a task is on, in words, with how long ago: «Проверяет страницу «Контакты» · 2 мин». A waiting task says so instead. */
export function agentLine(task: ProjectTask, now = Date.now()): string {
  if (statusOf(task) === 'needs_input') return 'Ждёт ответа';
  const step = taskNow(task) || statusText(task), at = lastActivity(task) ?? toMs(task.attention?.since);
  return [step, at ? since(at, now) : ''].filter(Boolean).join(' · ');
}

const sinceMinutes = (from: number | null | undefined, now: number) => {
  if (!from) return '';
  const minutes = Math.max(0, Math.round((now - from) / 60000));
  return minutes < 1 ? 'меньше минуты' : minutes < 60 ? `${minutes} мин` : `${Math.floor(minutes / 60)} ч`;
};
/** A helper of the list: its name, then «Kimi K2 · Глубоко · 2 мин» (the engine as far as the server tells it). */
function helperRow(run: RunLike, key: string, now: number): AgentRow {
  const engine = engineLabel(run), minutes = sinceMinutes(run.startedAt, now);
  return {key: `helper:${key}`, kind: 'helper', title: run.agentName?.trim() || run.title?.trim() || run.name?.trim() || 'Помощник', line: [engine, minutes].filter(Boolean).join(' · '), waiting: false, stoppable: false,
    runId: String(run.runId ?? run.id ?? '') || null, engine, provider: run.provider ?? null, model: run.model ?? null, effort: run.effort ?? null};
}

export function buildAgents({projects, runs = [], headless = [], helpers = [], name, now = Date.now()}: {projects: ProjectOverview[]; runs?: RunLike[]; headless?: RunLike[]; helpers?: RunLike[]; name?: ChatNamer; now?: number}): AgentsView {
  const taskSubChats = new Set<string>(), taskIds = new Set<string>();
  const waiting: AgentRow[] = [], byProject: AgentGroup[] = [];
  for (const project of projects) {
    const rows: AgentRow[] = [];
    for (const task of project.tasks.filter(isActive)) {
      if (task.taskSubChatId) taskSubChats.add(task.taskSubChatId);
      taskIds.add(task.id);
      const status = statusOf(task), row: AgentRow = {key: `task:${task.id}`, kind: 'task', title: task.title || 'Задача', line: agentLine(task, now), waiting: status === 'needs_input', stoppable: status !== 'needs_input', task, projectId: project.id};
      (row.waiting ? waiting : rows).push(row);
    }
    if (rows.length) byProject.push({id: `project:${project.id}`, title: project.name, rows, helpers: 0, projectId: project.id});
  }
  // Helpers: every distinct live run the helper list reports that is not a task's own run.
  const seen = new Set<string>();
  let helperCount = 0;
  const helperOf = new Map<string, number>();
  const helperRowsOf = new Map<string, AgentRow[]>(), loose: AgentRow[] = [];
  helpers.filter(live).forEach((run, index) => {
    const key = runKey(run, `helper${index}`);
    if (seen.has(key) || (run.subChatId && taskSubChats.has(run.subChatId)) || (run.taskId && taskIds.has(run.taskId))) return;
    seen.add(key); helperCount++;
    const row = helperRow(run, key, now);
    if (run.projectId) {helperOf.set(run.projectId, (helperOf.get(run.projectId) ?? 0) + 1); helperRowsOf.set(run.projectId, [...(helperRowsOf.get(run.projectId) ?? []), row]);}
    else loose.push(row);
  });
  for (const [projectId, count] of helperOf) {
    const group = byProject.find(item => item.projectId === projectId), project = projects.find(item => item.id === projectId);
    if (group) {group.helpers = count; group.helperRows = helperRowsOf.get(projectId);}
    else if (project) byProject.push({id: `project:${project.id}`, title: project.name, rows: [], helpers: count, helperRows: helperRowsOf.get(projectId), projectId: project.id});
  }
  // Answers being written in conversations: runs.listActive and headlessRuns together, each once, never a task's own run.
  const chats: AgentRow[] = [];
  [...runs, ...headless].filter(live).forEach((run, index) => {
    const key = runKey(run, `run${index}`);
    if (seen.has(key) || (run.subChatId && taskSubChats.has(run.subChatId))) return;
    seen.add(key);
    const named = name?.(run) ?? null;
    chats.push({key: `chat:${key}`, kind: 'chat', title: named?.title || run.title || run.name || 'Беседа', line: 'Gora отвечает', waiting: false, stoppable: true, chatKey: named?.key ?? run.chatId ?? null, runId: String(run.id ?? run.runId ?? '') || null, subChatId: run.subChatId ?? null});
  });
  const groups: AgentGroup[] = [];
  if (waiting.length) groups.push({id: 'waiting', title: 'Ждут вас', rows: waiting, helpers: 0});
  groups.push(...byProject);
  // Helpers the server does not tie to a project (subagents.activeRuns names none) are listed together, each opening its steps.
  if (loose.length) groups.push({id: 'helpers', title: 'Помощники', rows: loose, helpers: 0});
  if (chats.length) groups.push({id: 'chats', title: 'Беседы', rows: chats, helpers: 0});
  const count = waiting.length + byProject.reduce((sum, group) => sum + group.rows.length, 0) + helperCount + chats.length;
  return {count, groups};
}

/** Polls a list procedure that an older server may not have: a missing one is an empty list and is never asked again. */
function useListPoll(path: string, enabled: boolean, ms: number): RunLike[] {
  const [list, setList] = useState<RunLike[]>([]);
  const alive = useRef(true);
  useEffect(() => {alive.current = true; return () => {alive.current = false;};}, []);
  const load = useCallback(async () => {
    if (!serverHas(path)) return;
    const result = await callOptional(call, path, {}, false);
    if (!alive.current) return;
    if (result.ok) setList(Array.isArray(result.value) ? result.value as RunLike[] : []);
    else if (result.missing) setList([]);
  }, [path]);
  useEffect(() => {
    if (!enabled) {setList([]); return;}
    void load();
    const timer = setInterval(() => void load(), ms);
    return () => clearInterval(timer);
  }, [enabled, ms, load]);
  useInvalidation(['tasks'], () => {if (enabled) void load();});
  return list;
}

/**
 * The pill's data. `readable` false (the role does not read projects): nothing, so the pill is not there at all. While `watching`
 * (the sheet is open) the lists are polled every 5 s instead of 30 s.
 */
export function useAgentsWorking({watching = false, name}: {watching?: boolean; name?: ChatNamer} = {}) {
  const access = useDeviceAccess(), readable = access.canRead('projects');
  const overview = useOverview(readable, watching ? 5000 : 30000);
  const chatsReadable = access.canRead('chats');
  const runs = useListPoll('runs.listActive', readable && chatsReadable, watching ? 5000 : 15000);
  const headless = useListPoll('projectOrchestrator.headlessRuns', readable && chatsReadable, watching ? 5000 : 15000);
  const helpers = useListPoll('subagents.activeRuns', readable && chatsReadable, watching ? 5000 : 15000);
  const projects = overview.data;
  const view = useMemo(() => readable && projects ? buildAgents({projects, runs, headless, helpers, name}) : EMPTY_AGENTS, [readable, projects, runs, headless, helpers, name]);
  return {view, count: view.count, readable, overview, reload: overview.reload, canStop: access.canWrite('projects'), raw: {projects: projects ?? [], runs, headless, helpers}};
}
