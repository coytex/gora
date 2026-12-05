import {useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore} from 'react';
import {AccountContext, errorText, useCrm} from './native';
import {useScreenActive} from './screen-active';
import type {RoleForbidden} from './gora/device-access';
import {attach, dropAll, dropResponse, editEntry, emptySnap, entryData, entryOf, httpStatus, invalidateTopics, peekEntry, readShared, reloadEntry, snapOf, storeResponse, subscribeEntry, sync, DENIED, type Snap} from './gora/resource-store';

export {httpStatus, DENIED, readShared};

/**
 * Last good response per account+path for instant screen revisits (stale-while-revalidate). The data lives in the shared store
 * (gora/resource-store.ts): one entry per account+path, shared by every screen that reads it.
 */
export function rememberResponse(account: string, path: string, value: unknown) {storeResponse(account, path, value);}
export function recallResponse<T>(account: string, path: string): T | undefined {return entryData<T>(peekEntry(account, path));}
export function forgetResponses() {dropAll();}
export function forgetResponse(account: string, path: string) {dropResponse(account, path);}

/** Lightweight invalidation bus: screens reload when a topic they depend on changes. */
type Listener = () => void;
const topics = new Map<string, Set<Listener>>();
/** Plain listeners fire at once; the shared resources of these topics are marked stale and reload once per burst (one read per entry). */
export function invalidate(...names: string[]) {
  for (const name of names) topics.get(name)?.forEach(listener => listener());
  invalidateTopics(names);
}
export function useInvalidation(names: string[], listener: Listener) {
  const ref = useRef(listener); ref.current = listener;
  const key = names.join('|');
  useEffect(() => {
    const call = () => ref.current();
    const list = key.split('|');
    for (const name of list) {const set = topics.get(name) || new Set<Listener>(); set.add(call); topics.set(name, set);}
    return () => {for (const name of list) topics.get(name)?.delete(call);};
  }, [key]);
}

type Options = {topics?: string[]; poll?: number; active?: boolean; cache?: boolean};
/** `code`: the error code of the last failure ('' when none). `forbidden`: the last failure was a role refusal (NoAccess instead of a retry). */
export type Resource<T> = {data: T | null; error: string; status: number; code?: string; forbidden?: RoleForbidden | null; loading: boolean; refreshing: boolean; stale: boolean; reload: () => Promise<void>; setData: (update: (previous: T | null) => T | null) => void};

const NO_TOPICS: string[] = [];
const noop = () => {};
/**
 * Reads a CRM API path through the shared store (gora/resource-store.ts): screens that read the same path share one request, one result
 * and one poll; the last good data stays on failure; a screen below another one, a hidden tab and an app in the background neither poll
 * nor reload on `invalidate` (they refresh when they are shown again). `cache` is kept for the old call sites (Gora keeps no disk copy).
 */
export function useResource<T>(path: string | null, {topics: names = NO_TOPICS, poll, active = true}: Options = {}): Resource<T> {
  const {request} = useCrm(), account = useContext(AccountContext), onTop = useScreenActive();
  const entry = path ? entryOf(account, path) : null;
  const snap = useSyncExternalStore(useCallback((listener: () => void) => entry ? subscribeEntry(entry, listener) : noop, [entry]), () => snapOf<T>(entry), () => emptySnap as Snap<T>);
  const latest = useRef({active, onTop, poll, request}); latest.current = {active, onTop, poll, request};
  const key = names.join('|');
  useEffect(() => {
    if (!entry) return;
    return attach(entry, {active: () => latest.current.active && latest.current.onTop, poll: () => latest.current.poll, topics: key ? key.split('|') : NO_TOPICS},
      (target: string) => latest.current.request(target));
  }, [entry, key]);
  // Becoming active (a screen is shown again, a sheet opens) or a changed interval retunes the entry's single poll.
  useEffect(() => {if (entry) sync(entry);}, [entry, active, onTop, poll]);
  const reload = useCallback(() => reloadEntry(entry), [entry]);
  const setData = useCallback((update: (previous: T | null) => T | null) => editEntry<T>(entry, update), [entry]);
  return {data: snap.data, error: snap.error, status: snap.status, code: snap.code, forbidden: snap.forbidden, loading: snap.loading, refreshing: snap.refreshing && !snap.loading, stale: snap.stale, reload, setData};
}

/** Wraps a write: tracks busy state and reports failures through the provided callback. */
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  const run = useCallback(async <T,>(key: string, action: () => Promise<T>, onError?: (message: string) => void): Promise<T | undefined> => {
    setBusy(key);
    try {return await action();}
    catch (failure) {onError?.(errorText(failure)); return undefined;}
    finally {if (mounted.current) setBusy(null);}
  }, []);
  return {busy, run};
}
