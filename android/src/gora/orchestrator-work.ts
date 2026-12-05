import {useEffect, useMemo, useState} from 'react';
import {useResource} from '../api';
import {call, rpcPath} from '../native';
import {cachedProjectChat, rememberProjectChat, type ProjectOverview} from './projects';

/**
 * 2.0.0-beta.41: a project assistant's chat turn (the orchestrator answering in the project chat, planning, reacting to a finished
 * task) is work too — before this the «Агенты» tab said «никто не работает» and the project row «Нет активных задач» while it ran.
 * The data is what the server already sends: `runs.listActive` (every live run with its sub-chat), the project's chat from the
 * overview, and its sub-chat (cached by `ensure`, else read once with `chats.get`).
 *
 * Server fields that would make this exact (not needed to work): `projectOrchestrator.overview[].orchestratorRunning: boolean` and
 * `projectSubChatId: string`.
 */
export type ActiveRun = {id: string; subChatId?: string | null; chatId?: string | null; status?: string | null};
const ENDED = ['done', 'completed', 'complete', 'finished', 'failed', 'error', 'cancelled', 'canceled', 'stopped', 'aborted', 'interrupted'];
export const runIsLive = (run: ActiveRun) => !ENDED.includes(String(run.status ?? '').toLowerCase());

/** Projects whose own chat has a live run: matched by sub-chat (`subChatOf`): `runs.listActive` sends `{id, subChatId, status}`, never a chat id. */
export function orchestratorWorking(runs: ActiveRun[] | null | undefined, projects: ProjectOverview[], subChatOf: (projectId: string) => string | null): Set<string> {
  const live = (runs ?? []).filter(runIsLive);
  const result = new Set<string>();
  if (!live.length) return result;
  for (const project of projects) {
    const sub = subChatOf(project.id);
    if (sub && live.some(run => run.subChatId === sub)) result.add(project.id);
  }
  return result;
}

export function useOrchestratorWork(projects: ProjectOverview[], active: boolean, poll = 10000): Set<string> {
  const runs = useResource<ActiveRun[]>(rpcPath('runs.listActive', {}), {active, poll, topics: ['tasks'], cache: false});
  const [learnt, setLearnt] = useState<Record<string, string>>({});
  const liveRuns = useMemo(() => (runs.data ?? []).filter(runIsLive), [runs.data]);
  // Sub-chats the cache does not know yet: read once (only while something runs, so an idle phone asks nothing).
  useEffect(() => {
    if (!liveRuns.length) return;
    const unknown = projects.filter(project => project.projectChatId && !cachedProjectChat(project.id)?.subChatId && !learnt[project.id]);
    if (!unknown.length) return;
    let cancelled = false;
    void (async () => {
      const found: Record<string, string> = {};
      for (const project of unknown.slice(0, 12)) {
        try {
          const chat = await call<{subChats?: Array<{id: string}>} | null>('chats.get', {id: project.projectChatId, includeMessages: false});
          const sub = chat?.subChats?.[0]?.id;
          if (sub) {found[project.id] = sub; rememberProjectChat(project.id, {chatId: project.projectChatId!, subChatId: sub});}
        } catch { /* the next poll tries again */ }
      }
      if (!cancelled && Object.keys(found).length) setLearnt(previous => ({...previous, ...found}));
    })();
    return () => {cancelled = true;};
  }, [liveRuns, projects, learnt]);
  return useMemo(() => orchestratorWorking(liveRuns, projects, id => cachedProjectChat(id)?.subChatId ?? learnt[id] ?? null), [liveRuns, projects, learnt]);
}
