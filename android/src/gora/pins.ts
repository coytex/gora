import {useContext, useEffect, useState} from 'react';
import {AccountContext, bridge} from '../native';
import {createPinSync, pinApi, type PinKind} from './pins-sync';

/**
 * Pins of the «Чаты» list (area A07, A13): a project or a conversation the owner pinned rises to the top of its group, pinned projects
 * in the order they were pinned. They are kept on this phone for this account and, when the server knows the procedures, shared:
 * project pins with the desktop (`projects.pinned`), chat pins reported to the server so its auto-archive spares them (see
 * pins-sync.ts). A pin is an ordinary reversible choice: no toast, the row flying up is the feedback. Keys are `chat:<id>` and `project:<id>`.
 */
export const PIN_STORAGE_KEY = 'ui:pins:v1';
/** More pins than this make no sense on a phone; the oldest ones are dropped first. */
export const MAX_PINS = 200;
export const pinKey = {chat: (id: string) => `chat:${id}`, project: (id: string) => `project:${id}`};

/** How a store reads and writes its one string (the native vault in the app, a fake in tests). */
export type PinIo = {read: () => Promise<string | null>; write: (body: string) => Promise<void>};

export function parsePins(body: string | null | undefined): string[] {
  if (!body) return [];
  try {
    const value = JSON.parse(body) as unknown;
    const list = Array.isArray(value) ? value : (value as {keys?: unknown} | null)?.keys;
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string' && /^(chat|project):.+/.test(item)).slice(-MAX_PINS) : [];
  } catch {return [];}
}

export function createPinStore(io: PinIo) {
  let account = '', keys: string[] = [], snapshot: ReadonlySet<string> = new Set(), writing = Promise.resolve();
  const listeners = new Set<() => void>();
  const publish = () => {snapshot = new Set(keys); listeners.forEach(listener => listener());};
  const persist = () => {const body = JSON.stringify({v: 1, keys}); writing = writing.then(() => io.write(body)).catch(() => { /* locked or offline: the memory copy still works */ });};
  return {
    /** The pins as one immutable set: the same object until something changes. */
    pins: (): ReadonlySet<string> => snapshot,
    isPinned: (key: string) => snapshot.has(key),
    /** Switches to an account (another account starts clean) and reads its saved pins once; a failed read leaves them empty. */
    async bind(forAccount: string): Promise<void> {
      if (account === forAccount) return;
      account = forAccount; keys = []; publish();
      try {
        const saved = parsePins(await io.read());
        if (account === forAccount) {keys = [...saved, ...keys.filter(key => !saved.includes(key))].slice(-MAX_PINS); publish();}
      } catch { /* locked or unreadable: no pins */ }
    },
    /** Pins or unpins; true when the key is pinned now. */
    toggle(key: string): boolean {
      const was = keys.includes(key);
      keys = was ? keys.filter(item => item !== key) : [...keys, key].slice(-MAX_PINS);
      publish(); persist();
      return !was;
    },
    /** The ids pinned of one kind, in pin order. */
    idsOf: (kind: PinKind): string[] => keys.filter(key => key.startsWith(kind + ':')).map(key => key.slice(kind.length + 1)),
    /** Sets the pins of one kind to exactly `ids` (in that order); the other kind stays. */
    replace(kind: PinKind, ids: string[]) {
      const next = [...keys.filter(key => !key.startsWith(kind + ':')), ...ids.map(id => `${kind}:${id}`)].slice(-MAX_PINS);
      if (next.length === keys.length && next.every((key, index) => key === keys[index])) return;
      keys = next; publish(); persist();
    },
    /** Forgets pins of things that no longer exist. `alive` lists the live keys of the kinds that loaded (a kind that did not load is not touched). */
    prune(alive: ReadonlySet<string>, kinds: ReadonlyArray<'chat' | 'project'>) {
      const next = keys.filter(key => !kinds.some(kind => key.startsWith(kind + ':')) || alive.has(key));
      if (next.length === keys.length) return;
      keys = next; publish(); persist();
    },
    reset() {account = ''; keys = []; publish();},
    subscribe(listener: () => void) {listeners.add(listener); return () => {listeners.delete(listener);};},
  };
}

export const pinStore = createPinStore({
  read: async () => (await bridge.readFormDraft(PIN_STORAGE_KEY))?.body ?? null,
  write: async body => {await bridge.writeFormDraft(PIN_STORAGE_KEY, {title: '', body, fields: {}, intent: null});},
});

const MIGRATED_KEY = 'ui:pins:server-merged:v1';
/** Server sync of the pins of the connected account (a no-op against a server that lacks the procedures). */
export const pinSync = createPinSync(pinStore, {
  ...pinApi,
  migration: {
    done: async () => (await bridge.readFormDraft(MIGRATED_KEY))?.body === 'done',
    mark: async () => {await bridge.writeFormDraft(MIGRATED_KEY, {title: '', body: 'done', fields: {}, intent: null});},
  },
});
const SYNC_EVERY_MS = 15000;
let lastPull = 0;
/** Reads the shared pins again, at most every 15 s unless `force`. */
export function refreshPins(force = false) {
  const now = Date.now();
  if (!force && now - lastPull < SYNC_EVERY_MS) return;
  lastPull = now; void pinSync.pull();
}
const toggleAndShare = (key: string): boolean => {
  const now = pinStore.toggle(key), [kind, ...rest] = key.split(':');
  if (kind === 'chat' || kind === 'project') pinSync.changed(kind, rest.join(':'), now);
  return now;
};

/** `const pins = usePins(); pins.isPinned(pinKey.chat(id)); pins.toggle(pinKey.chat(id))`. Binds the store to the connected account. */
export function usePins() {
  const account = useContext(AccountContext);
  const [, tick] = useState(0);
  useEffect(() => {
    pinSync.reset(); lastPull = 0;
    void pinStore.bind(account).then(() => refreshPins(true));
    return pinStore.subscribe(() => tick(value => value + 1));
  }, [account]);
  return {pins: pinStore.pins(), isPinned: pinStore.isPinned, toggle: toggleAndShare, prune: pinStore.prune, refresh: refreshPins};
}
