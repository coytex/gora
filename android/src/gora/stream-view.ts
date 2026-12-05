import type {ChatView, TranscriptMessage} from './contracts';

/**
 * Smooth streaming (mobile/chat-flow). The native owner publishes the whole ChatView ~16 times a second while an answer streams, and each
 * event used to be a new object with a new `history` array. Three pure helpers keep the screen calm:
 *  - reuseHistory: the same history array when nothing in it changed, so memoized rows and the paging hooks see no change;
 *  - isStreamOnly: an event that only grew the live answer (text / tool steps), the only kind that may wait a few dozen ms;
 *  - createCoalescer: at most one render per `ms` for stream-only events, everything structural goes through at once.
 * And the scroll decision: `nextHold` (hysteresis) says whether the list must keep the reader's place (reader is away from the bottom)
 * or let the newest row grow freely at the bottom (reader is at the bottom).
 */
export const STREAM_MS = 80;
/** Within this many px of the bottom the reader follows the answer; beyond HOLD_PX the list keeps their place. */
export const BOTTOM_PX = 24;
export const HOLD_PX = 48;

/** Reader position in -> should the list hold the visible place. Hysteresis: back to following only when really at the bottom. */
export function nextHold(holding: boolean, offset: number): boolean {
  if (holding) return offset > BOTTOM_PX;
  return offset > HOLD_PX;
}

const sameMessage = (a: TranscriptMessage, b: TranscriptMessage) =>
  a === b || (a.id === b.id && a.role === b.role && a.text === b.text && a.at === b.at && a.details.length === b.details.length);

/** `next.history` when it differs from `previous.history`, otherwise the previous array itself. */
export function reuseHistory(previous: ChatView | null, next: ChatView): ChatView {
  const a = previous?.history, b = next.history;
  if (!a || a === b || a.length !== b.length) return next;
  if (previous!.historyRevision !== undefined && previous!.historyRevision === next.historyRevision && a.length && a[a.length - 1].id === b[b.length - 1].id) return {...next, history: a};
  for (let i = 0; i < a.length; i++) if (!sameMessage(a[i], b[i])) return next;
  return {...next, history: a};
}

/** True when only the live answer (`streamText`, `details`) differs from the last shown view. */
export function isStreamOnly(previous: ChatView | null, next: ChatView): boolean {
  if (!previous) return false;
  return previous.phase === next.phase && previous.pending === next.pending && previous.runId === next.runId && previous.problem === next.problem
    && previous.canSend === next.canSend && previous.chatId === next.chatId && previous.subChatId === next.subChatId
    && previous.pendingMessage?.id === next.pendingMessage?.id && previous.history.length === next.history.length
    && previous.history[previous.history.length - 1]?.id === next.history[next.history.length - 1]?.id
    && previous.chatName === next.chatName && previous.model === next.model && previous.level === next.level && previous.ultra === next.ultra
    && previous.draft?.revision === next.draft?.revision && previous.transferActive === next.transferActive
    && previous.subChats.length === next.subChats.length && previous.subChats.every((sub, i) => sub.id === next.subChats[i].id && sub.name === next.subChats[i].name);
}

export type Coalescer<T> = {push: (value: T, urgent: boolean) => void; flush: () => void; cancel: () => void};
/**
 * `push(value, urgent)`: an urgent value (or the first one after a quiet period) is applied now and drops anything waiting; others wait
 * for the trailing timer and only the newest of them is applied, at most once per `ms`.
 */
export function createCoalescer<T>(apply: (value: T) => void, ms = STREAM_MS, clock: {now: () => number; set: (fn: () => void, ms: number) => unknown; clear: (id: unknown) => void} =
  {now: Date.now, set: (fn, wait) => setTimeout(fn, wait), clear: id => clearTimeout(id as ReturnType<typeof setTimeout>)}): Coalescer<T> {
  let waiting: {value: T} | null = null, timer: unknown = null, last = -Infinity;
  const run = (value: T) => {last = clock.now(); apply(value);};
  const drop = () => {if (timer !== null) {clock.clear(timer); timer = null;} waiting = null;};
  return {
    push(value, urgent) {
      if (urgent || clock.now() - last >= ms) {drop(); run(value); return;}
      waiting = {value};
      if (timer === null) timer = clock.set(() => {timer = null; const w = waiting; waiting = null; if (w) run(w.value);}, Math.max(0, ms - (clock.now() - last)));
    },
    flush() {const w = waiting; drop(); if (w) run(w.value);},
    cancel: drop,
  };
}
