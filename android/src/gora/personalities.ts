import {useCallback, useEffect, useRef, useState} from 'react';
import {AppState} from 'react-native';
import {call} from '../native';
import type {Personality} from './contracts';

/**
 * 2.0.0-beta.37 «Личность» of the hub (server eeab150: personalities apply on Kimi/Codex too). The server's active personality
 * (`chatModes.getActive`, global, the one the next turn uses) is the only truth: the phone reads it on open and on return to the app,
 * and writes it only when the owner picks one here — never on open or mount, so a choice made on the Mac or in another window is
 * not overwritten. A pick takes effect from the next message. Same rules as the desktop's hub-mode-selection.ts.
 */
export const personalitiesApi = {
  list: () => call<Personality[]>('chatModes.list'),
  active: () => call<Personality | null>('chatModes.getActive'),
  setActive: (id: string | null) => call('chatModes.setActive', {id}, true),
};

/**
 * Which personality the hub shows: a pick still being saved wins (no flick back), then the server's active one; until the server
 * answered nothing is shown (never a guess that could look like «Основной»).
 */
export function resolveShownPersonality(input: {ids: readonly string[]; serverActiveId: string | null | undefined; pendingId?: string | null}): string | null {
  if (input.pendingId) return input.pendingId;
  if (input.serverActiveId !== undefined) return input.serverActiveId ?? input.ids[0] ?? null;
  return null;
}

type Row = {id: string; name: string; systemPrompt?: string | null};

/** The list plus the server's active personality when the list does not have it yet (just created on the Mac). */
export function personalityItems(list: readonly Row[] | null | undefined, active: Row | null | undefined): Array<{id: string; name: string}> {
  const items = (list ?? []).map(item => ({id: item.id, name: item.name}));
  if (active?.id && !items.some(item => item.id === active.id)) items.push({id: active.id, name: active.name});
  return items;
}

/** Reads the list and the active one — the only thing done on open (no `setActive`). */
export async function readPersonalities(): Promise<{list: Personality[]; active: Personality | null}> {
  const [list, active] = await Promise.all([personalitiesApi.list(), personalitiesApi.active()]);
  return {list: list ?? [], active: active ?? null};
}

/** Switches the server's active personality and reads back what the server now uses. */
export async function choosePersonality(id: string): Promise<Personality | null> {
  await personalitiesApi.setActive(id);
  return personalitiesApi.active();
}

export type HubPersonality = {
  items: Array<{id: string; name: string}>;
  shownId: string | null;
  shown: {id: string; name: string} | null;
  pendingId: string | null;
  error: unknown;
  reload: () => Promise<void>;
  choose: (id: string) => Promise<boolean>;
};

/** The hub's personality state: server-first, re-read on return to the app; `choose` is the only write. */
export function useHubPersonality(enabled = true): HubPersonality {
  const [list, setList] = useState<Personality[] | null>(null);
  const [active, setActive] = useState<Personality | null | undefined>(undefined);
  const [pendingId, setPendingId] = useState<string | null>(null), [error, setError] = useState<unknown>(null);
  const mounted = useRef(true);
  useEffect(() => () => {mounted.current = false;}, []);
  const reload = useCallback(async () => {
    if (!enabled) return;
    try {const next = await readPersonalities(); if (mounted.current) {setList(next.list); setActive(next.active); setError(null);}}
    catch (failure) {if (mounted.current) setError(failure);}
  }, [enabled]);
  useEffect(() => {void reload();}, [reload]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', next => {if (next === 'active') void reload();});
    return () => sub.remove();
  }, [reload]);
  const choose = useCallback(async (id: string) => {
    setPendingId(id);
    try {
      const now = await choosePersonality(id);
      if (mounted.current) setActive(now);
      // A personality the cached list does not know yet: read the list again once.
      if (now?.id && !(list ?? []).some(item => item.id === now.id)) void reload();
      return true;
    } catch (failure) {
      if (mounted.current) setError(failure);
      void reload();
      return false;
    } finally {
      if (mounted.current) setPendingId(current => (current === id ? null : current));
    }
  }, [list, reload]);
  const items = personalityItems(list, active);
  const shownId = resolveShownPersonality({ids: items.map(item => item.id), serverActiveId: active === undefined ? undefined : active?.id ?? null, pendingId});
  const shown = shownId ? items.find(item => item.id === shownId) ?? null : null;
  return {items, shownId, shown, pendingId, error, reload, choose};
}
