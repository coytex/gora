import {useEffect, useRef} from 'react';
import {call} from '../native';

/**
 * D46 / D24: what «Спросить Gora» and «В проект…» leave for a composer. The share sheet (its own activity) or the file info sheet
 * names a target conversation, puts what was shared there and opens the app; the composer of that conversation takes it once when it
 * shows (the text goes into the field, the files become chips) and never sends anything by itself. It lives in memory only (the
 * share sheet and the app run in one JS runtime), and an unclaimed hand-off goes stale after two minutes.
 */
export type HandoffTarget = {kind: 'gora'; chatId: string} | {kind: 'project'; projectId: string; chatId: string; name: string};
export type HandoffFile = {id: string; name: string; size: number | null; mime: string};
export type Handoff = {
  target: HandoffTarget;
  /** typed into the composer (a shared text or link) */
  text?: string;
  /** phone files whose upload into the chat's inbox has already started (they show as chips) */
  uploading?: HandoffFile[];
  /** files that already lie on the server: only named in the message */
  server?: {path: string; name: string; size: number}[];
  at: number;
};
export const HANDOFF_TTL_MS = 2 * 60_000;

let pending: Handoff | null = null;
const listeners = new Set<() => void>();
export function setHandoff(value: Omit<Handoff, 'at'>) {pending = {...value, at: Date.now()}; listeners.forEach(listener => listener());}
export const clearHandoff = () => {pending = null;};
export const peekHandoff = (): Handoff | null => pending && Date.now() - pending.at < HANDOFF_TTL_MS ? pending : null;
/** The hand-off for this conversation, taken once; a hand-off for another conversation stays. */
export function takeHandoff(chatId: string | null | undefined): Handoff | null {
  const value = peekHandoff();
  if (!value || !chatId || value.target.chatId !== chatId) {if (!value) pending = null; return null;}
  pending = null;
  return value;
}
/** Where the app opens for a target: the Gora chat or the project's chat (read by App.tsx from the native open request). */
export const openRequestFor = (target: HandoffTarget) => target.kind === 'gora' ? 'hub' : `project/${target.projectId}`;
/** `project/<id>` back into the id (null for anything else). */
export const projectOfRequest = (request: string | null | undefined) => {const match = /^project\/([^/?#]+)$/u.exec(request ?? ''); return match ? decodeURIComponent(match[1]) : null;};

/** A conversation takes its hand-off when its chat is known and again whenever one arrives while it is open. */
export function useHandoff(chatId: string | null | undefined, apply: (handoff: Handoff) => void) {
  const latest = useRef(apply); latest.current = apply;
  useEffect(() => {
    const take = () => {const value = takeHandoff(chatId); if (value) latest.current(value);};
    take(); listeners.add(take);
    return () => {listeners.delete(take);};
  }, [chatId]);
}

/**
 * Inside the app a hand-off also has to show its conversation: App.tsx registers the one function that opens it (the Gora chat on Главная,
 * or the project's chat), so a sheet anywhere says «открой» without importing the screens.
 */
let opener: ((target: HandoffTarget) => void) | null = null;
export function setHandoffOpener(next: (target: HandoffTarget) => void) {opener = next; return () => {if (opener === next) opener = null;};}
export const openHandoff = (target: HandoffTarget) => opener?.(target);

/** The chat of a project (made when there is none yet): where «В проект…» and «Спросить Gora об этом файле» leave their hand-off. */
export async function projectChatId(projectId: string): Promise<string> {
  const result = await call<{chatId: string}>('projectOrchestrator.ensure', {projectId}, true);
  return result.chatId;
}
