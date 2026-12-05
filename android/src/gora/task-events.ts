import {useEffect, useState} from 'react';
import {invalidate} from '../api';
import {bridge} from '../native';
import {subscribeTo, type SubscribeBridge} from './rpc';

/**
 * 2.0.0-beta.40: task lists follow the server's `projectOrchestrator.onEvent` stream instead of polling every 5 s. Any event
 * invalidates the `tasks`/`projects` topics (throttled, so a burst of run-status events is one reload); while the stream is down
 * the screens fall back to a short poll (15 s: the 500 KB task lists made the old 5 s one a storm of its own). One shared subscription for all screens (reference counted).
 */
export const POLL_FALLBACK = 15000;
/** With a live stream only a slow safety net is left. */
export const POLL_SAFETY = 60000;
export const taskPoll = (live: boolean) => live ? POLL_SAFETY : POLL_FALLBACK;

type Listener = (live: boolean) => void;
export type TaskEventsOptions = {throttleMs?: number; retryMs?: number; onChange?: () => void; /** subscription path; `waiting.onChange` reuses this loop */ path?: string};

/** Starts the subscription; returns stop(). Exposed with an injectable bridge for tests. */
export function startTaskEvents(source: SubscribeBridge, setLive: Listener, {throttleMs = 400, retryMs = 8000, onChange = () => invalidate('tasks', 'projects'), path = 'projectOrchestrator.onEvent'}: TaskEventsOptions = {}): () => void {
  let stopped = false, off: (() => void) | null = null, throttle: ReturnType<typeof setTimeout> | null = null, retry: ReturnType<typeof setTimeout> | null = null;
  const touch = () => {
    if (throttle) return;
    throttle = setTimeout(() => {throttle = null; if (!stopped) onChange();}, throttleMs);
  };
  const connect = () => {
    if (stopped) return;
    subscribeTo(source, path, {}, {
      onData: touch,
      onClosed: () => {off = null; setLive(false); if (!stopped) retry = setTimeout(connect, retryMs);},
    }).then(unsubscribe => {
      if (stopped) {unsubscribe(); return;}
      off = unsubscribe; setLive(true); onChange(); // events between the last poll and now
    }).catch(() => {setLive(false); if (!stopped) retry = setTimeout(connect, retryMs);});
  };
  connect();
  return () => {
    stopped = true; setLive(false);
    if (throttle) clearTimeout(throttle);
    if (retry) clearTimeout(retry);
    off?.();
  };
}

let users = 0, live = false, stop: (() => void) | null = null;
const listeners = new Set<Listener>();
const setLive = (value: boolean) => {if (live === value) return; live = value; listeners.forEach(listener => listener(value));};
function acquire(): () => void {
  if (users++ === 0) stop = startTaskEvents(bridge as unknown as SubscribeBridge, setLive);
  let released = false;
  return () => {
    if (released) return; released = true;
    if (--users === 0) {stop?.(); stop = null;}
  };
}

/** True while the event stream is up (then `taskPoll(live)` is the slow safety poll). `active` false releases the stream for hidden screens. */
export function useTaskEvents(active = true): boolean {
  const [value, setValue] = useState(live);
  useEffect(() => {
    if (!active) return;
    listeners.add(setValue); setValue(live);
    const release = acquire();
    return () => {listeners.delete(setValue); release();};
  }, [active]);
  return active && value;
}
