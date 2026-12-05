import {useCallback, useEffect, useRef, useState} from 'react';
import {useResource} from '../api';
import {bridge, errorText, rpcPath} from '../native';
import {withDeadline} from './deadline';
import {cachedProjectChat, ensureProjectChat, type ProjectChatRef, type ProjectTask} from './projects';
import {taskPoll, useTaskEvents} from './task-events';

/**
 * A project's chat and its tasks. The chat comes from the cache the project list fills (no RPC on open); `ensure` runs only
 * when its sub-chat is still unknown. The task list reloads on `tasks` events, with a short poll only while the stream is down.
 */
/** How long the wait for a project's sub-chat id may take before the screen says so with «Повторить». */
export const ENSURE_DEADLINE_MS = 15000;
export function useProjectTasks(projectId: string, active: boolean) {
  const [chat, setChat] = useState<ProjectChatRef | null>(() => cachedProjectChat(projectId));
  const [error, setError] = useState<string | null>(null);
  const live = useTaskEvents(active);
  const known = useRef(chat); known.current = chat;
  const ensure = useCallback(async (force = false) => {
    setError(null);
    try {
      // The chat tab waits for the sub-chat id (one open at the sub-chat, D4): that wait ends in the error with «Повторить» after ENSURE_DEADLINE_MS, never in a skeleton for good (D8).
      const next = await withDeadline(ensureProjectChat(projectId, force), ENSURE_DEADLINE_MS, 'projectOrchestrator.ensure');
      setChat(previous => previous && previous.chatId === next.chatId && previous.subChatId === next.subChatId ? previous : next);
    } catch (failure) {setError(errorText(failure));}
  }, [projectId]);
  useEffect(() => {void ensure();}, [ensure]);
  // The session came back while the sub-chat id is still unknown (or its read failed): ask again by itself.
  useEffect(() => {
    let down = false;
    try {
      return bridge.on('sessionChanged', session => {
        if (!session) return;
        if (session.phase !== 'connected' || session.problem || session.offline || session.restoring) {down = true; return;}
        if (down) {down = false; if (!known.current?.subChatId) void ensure(true);}
      });
    } catch {return undefined;}
  }, [ensure]);
  const tasks = useResource<ProjectTask[]>(chat ? rpcPath('projectOrchestrator.tasks', {chatId: chat.chatId}) : null, {active, poll: taskPoll(live), topics: ['tasks'], cache: false});
  return {chat, error, ensure, tasks, live};
}
