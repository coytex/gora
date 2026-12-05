import {useCallback, useEffect, useRef, useState} from 'react';
import type {ChatView} from './contracts';
import {call} from '../native';
import {callOptional, serverHas} from './capabilities';

/**
 * The owner's messages waiting on the server behind the turn in flight of a project's main chat (`runs.ownerQueue`, server owner-queue.ts): a new
 * message does not cancel that turn, it waits and starts the next one. The phone shows how many wait and offers «Отправить сейчас»
 * (`runs.sendQueuedNow`: the waiting messages replace the turn in flight). Nothing here for any other chat, or for a server without the route.
 */
export type OwnerQueueEntry = {id: string; preview: string; at: number};
export const OWNER_QUEUE_POLL_MS = 4000;
/** Only the project's main chat holds a busy turn's followers, and only while a turn runs or a message of ours waits to start. */
export const watchesOwnerQueue = (view: ChatView | null): boolean => !!view && !!view.subChatId && view.role === 'orchestrator' && (view.phase === 'queued' || view.pending || ['sending', 'streaming', 'replaying', 'finishing', 'reconnecting', 'cancel-requested'].includes(view.phase));
export function decodeOwnerQueue(value: unknown): OwnerQueueEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    const o = item as {id?: unknown; preview?: unknown; at?: unknown};
    return typeof o?.id === 'string' ? [{id: o.id, preview: typeof o.preview === 'string' ? o.preview : '', at: typeof o.at === 'number' ? o.at : 0}] : [];
  });
}
/** «В очереди у агента: 2 сообщения»; null when nothing waits. */
export function ownerQueueText(count: number): string | null {
  if (count <= 0) return null;
  const word = count % 10 === 1 && count % 100 !== 11 ? 'сообщение' : count % 10 >= 2 && count % 10 <= 4 && (count % 100 < 12 || count % 100 > 14) ? 'сообщения' : 'сообщений';
  return `В очереди у агента проекта: ${count} ${word}. Они начнутся, когда закончится текущий ответ.`;
}
export function useOwnerQueue(view: ChatView | null, active: boolean) {
  const [items, setItems] = useState<OwnerQueueEntry[]>([]);
  const sub = view?.subChatId ?? null, watching = active && watchesOwnerQueue(view) && serverHas('runs.ownerQueue');
  const alive = useRef(true);
  useEffect(() => {alive.current = true; return () => {alive.current = false;};}, []);
  useEffect(() => {
    if (!watching || !sub) {setItems(previous => previous.length ? [] : previous); return;}
    let stop = false, inflight = false;
    const tick = async () => {
      if (inflight) return;
      inflight = true;
      const result = await callOptional(call, 'runs.ownerQueue', {subChatId: sub}, false);
      inflight = false;
      if (stop || !alive.current) return;
      setItems(result.ok ? decodeOwnerQueue(result.value) : []);
    };
    void tick();
    const timer = setInterval(() => void tick(), OWNER_QUEUE_POLL_MS);
    return () => {stop = true; clearInterval(timer);};
  }, [watching, sub]);
  /** «Отправить сейчас»: the waiting messages replace the turn in flight. */
  const sendNow = useCallback(async (): Promise<boolean> => {
    if (!sub) return false;
    const result = await callOptional(call, 'runs.sendQueuedNow', {subChatId: sub}, true);
    return result.ok;
  }, [sub]);
  return {items, sendNow};
}
