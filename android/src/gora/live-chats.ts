import {useEffect, useRef, useState} from 'react';

/**
 * 2.0.0-beta.41: chats where an answer is being produced right now (or was when the app last looked), for the «Идёт ответ» mark in
 * «Беседы». The key is the chat id ('hub' for the main chat). Fed by the open chat (chat.ts) and by the saved screen state after a cold
 * start; the list screen confirms every entry with `runs.listActive` and drops the ones whose run is over.
 */
export const HUB_KEY = 'hub';
export type LiveEntry = {subChatId: string | null; at: number};
const entries = new Map<string, LiveEntry>();
const listeners = new Set<() => void>();
/** chat key -> its sub-chat, remembered for chats this phone opened, so a run started elsewhere (the desktop) can be matched to them. */
const known = new Map<string, string>();
let version = 0;
let cached: {version: number; map: ReadonlyMap<string, LiveEntry>} | null = null;
const emit = () => {version++; cached = null; listeners.forEach(listener => listener());};
/** An entry that never learned its sub-chat cannot be confirmed by the server: it is dropped after this long. */
export const UNCONFIRMED_TTL_MS = 2 * 60 * 1000;
export const LIVE_POLL_MS = 6000;

export function setChatLive(key: string, subChatId: string | null, on: boolean, now = Date.now()) {
  if (!key) return;
  if (subChatId) known.set(key, subChatId);
  const had = entries.get(key);
  if (!on) {if (had) {entries.delete(key); emit();} return;}
  entries.set(key, {subChatId: subChatId ?? had?.subChatId ?? null, at: now});
  if (!had || had.subChatId !== (subChatId ?? had.subChatId)) emit();
}
/** The same Map object until something changes, so a screen can depend on it without re-running effects on every render. */
export const liveSnapshot = (): ReadonlyMap<string, LiveEntry> => {
  if (!cached || cached.version !== version) cached = {version, map: new Map(entries)};
  return cached.map;
};
export const isChatLive = (key: string) => entries.has(key);
/** The chat key ('hub' or a chat id) this phone knows a sub-chat of, for naming a run that `runs.listActive` reports by sub-chat. */
export const chatKeyOfSub = (subChatId: string): string | null => {for (const [key, sub] of known) if (sub === subChatId) return key; return null;};
export function restoreLive(list: {key: string; subChatId: string}[], now = Date.now()) {
  let changed = false;
  for (const item of list) if (!entries.has(item.key)) {entries.set(item.key, {subChatId: item.subChatId, at: now}); changed = true;}
  if (changed) emit();
}
export function clearLive() {known.clear(); if (entries.size) {entries.clear(); emit();}}
/** The chat view went away: a mark that never got a sub-chat can no longer be confirmed, so it goes with the view. */
export function dropUnconfirmed(key: string) {const entry = entries.get(key); if (entry && !entry.subChatId) {entries.delete(key); emit();}}
export function onLiveChange(listener: () => void) {listeners.add(listener); return () => {listeners.delete(listener);};}
/** The entries that have a sub-chat to ask the server about. */
export const liveRefs = () => [...entries].filter(([, entry]) => !!entry.subChatId).map(([key, entry]) => ({key, subChatId: entry.subChatId as string}));

export function useLiveChats(): ReadonlyMap<string, LiveEntry> {
  const [, setTick] = useState(version);
  useEffect(() => {
    const update = () => setTick(version);
    listeners.add(update); update();
    return () => {listeners.delete(update);};
  }, []);
  return liveSnapshot();
}

/** Drops marks that have no sub-chat and were not refreshed for [UNCONFIRMED_TTL_MS]. */
export function pruneLive(now = Date.now()) {
  let changed = false;
  for (const [key, entry] of [...entries]) if (!entry.subChatId && now - entry.at > UNCONFIRMED_TTL_MS) {entries.delete(key); changed = true;}
  if (changed) emit();
}
/**
 * Applies the server's list of active runs (all of them): marks the known chats that are answering, wherever the run was started
 * (the desktop included), and unmarks the ones whose run is over.
 */
export function applyActive(runs: ReadonlyArray<{subChatId?: string | null}>, now = Date.now()) {
  const activeSubs = new Set(runs.map(run => run.subChatId).filter((id): id is string => !!id));
  for (const [key, entry] of [...entries]) if (entry.subChatId && !activeSubs.has(entry.subChatId)) setChatLive(key, null, false);
  for (const [key, subChatId] of known) if (activeSubs.has(subChatId) && !entries.has(key)) setChatLive(key, subChatId, true, now);
}
/**
 * One check of the chats list: the server's active runs (one question for every chat), or, for a server that cannot answer without
 * a sub-chat, one question per marked chat. A failed question (offline) changes nothing: the marks stay until it can be checked.
 */
export async function checkLive(listActive: (subChatId?: string) => Promise<unknown[] | null | undefined>) {
  pruneLive();
  try {
    const runs = await listActive();
    if (Array.isArray(runs)) {applyActive(runs as {subChatId?: string | null}[]); return;}
  } catch { /* offline, or an older server: fall back to asking per chat */ }
  await confirmLive(listActive);
}
/** Polls [checkLive] every [LIVE_POLL_MS] while [active]; re-renders of the screen never restart it or add a request. */
export function useLiveCheck(active: boolean, listActive: (subChatId?: string) => Promise<unknown[] | null | undefined>) {
  const ref = useRef(listActive); ref.current = listActive;
  useEffect(() => {
    if (!active) return;
    // One check at a time: a slow tunnel must not pile up requests behind a call that has not answered yet.
    let checking = false;
    const check = () => {if (checking) return; checking = true; void checkLive(subChatId => ref.current(subChatId)).finally(() => {checking = false;});};
    check();
    const timer = setInterval(check, LIVE_POLL_MS);
    return () => clearInterval(timer);
  }, [active]);
}

/**
 * Asks the server which of the marked chats still have an active run and unmarks the rest. A failed question (offline) changes
 * nothing: the mark stays until the answer can be checked.
 */
export async function confirmLive(listActive: (subChatId: string) => Promise<unknown[] | null | undefined>) {
  await Promise.all(liveRefs().map(async ({key, subChatId}) => {
    try {
      const runs = await listActive(subChatId);
      if (Array.isArray(runs) && runs.length === 0) setChatLive(key, null, false);
    } catch { /* offline: keep the mark */ }
  }));
}
