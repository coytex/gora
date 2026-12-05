import {useEffect, useRef} from 'react';
import type {ChatView} from './contracts';
import {HUB_KEY, dropUnconfirmed, setChatLive} from './live-chats';
import {retriesQuietly, retryDelay} from './reconnect';

/** The chat lost its stream only because the link is gone (not a protocol problem): worth retrying without asking. */
export const waitsForNetwork = (view: ChatView | null): boolean => !!view && !!view.problem && retriesQuietly(view.problem) && (view.phase === 'paused' || view.pending || !!view.runId);

/**
 * 2.0.0-beta.41: while an answer's stream is cut by a network drop, re-attach by itself with a growing delay (the native side
 * rebuilds the tunnel; this brings the stream back). Also keeps the «Идёт ответ» mark of the chats list in step with this chat.
 */
export function useChatResilience(view: ChatView | null, active: boolean, retry: () => Promise<unknown>, running: boolean, detached: boolean) {
  const attempt = useRef(0);
  const retryRef = useRef(retry); retryRef.current = retry;
  const waiting = waitsForNetwork(view);
  useEffect(() => {
    if (!waiting) {attempt.current = 0; return;}
    if (!active) return;
    const timer = setTimeout(() => {attempt.current++; void retryRef.current().catch(() => {});}, retryDelay(attempt.current));
    return () => clearTimeout(timer);
  }, [view, waiting, active]);
  const key = view?.chatId ? (view.role === 'hub' ? HUB_KEY : view.chatId) : null, sub = view?.subChatId ?? null;
  useEffect(() => {if (key) setChatLive(key, sub, running || detached);}, [key, sub, running, detached]);
  // Closing the chat while it runs: a mark without a sub-chat could never be confirmed by the list.
  useEffect(() => () => {if (key) dropUnconfirmed(key);}, [key]);
}
