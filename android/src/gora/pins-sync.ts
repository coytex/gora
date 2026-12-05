import {call, errorCode} from '../native';
import {callOptional} from './capabilities';

/**
 * Pins that agree between devices. What the server really keeps (checked in the server code, not assumed):
 *  - PROJECT pins: `projects.pinned` / `projects.setPinned` (hub_runtime key `projects.pinned`), the same list the desktop sidebar shows.
 *  - CHAT pins: nothing to read back. The desktop keeps them in its own storage and only tells the server which chats are pinned
 *    (`kanban.syncPins`) so the auto-archive spares them. The phone does the same for its own pins and never un-pins a chat it did not touch.
 * An older server lacks these procedures: the phone keeps its local pins, quietly. The first time a server answers, local project pins
 * are merged into the server list (a local pin is never lost); after that the server list is the truth for projects.
 */
export type PinKind = 'chat' | 'project';
/** What the sync needs from the store of keys `chat:<id>` / `project:<id>`. */
export type PinKeys = {idsOf: (kind: PinKind) => string[]; replace: (kind: PinKind, ids: string[]) => void};
/** `rejected`: the server refused this very pin (the project is gone or not visible): skip it. `null`: could not be done now (offline, old server). */
export type SetResult = string[] | 'rejected' | null;
export type PinApi = {
  projects: {get: () => Promise<string[] | null>; set: (id: string, pinned: boolean) => Promise<SetResult>};
  chats: {/** a desktop has already reported its pins, so the server may use ours too */ active: () => Promise<boolean>; sync: (pinned: string[], scope: string[]) => Promise<boolean>};
  migration: {done: () => Promise<boolean>; mark: () => Promise<void>};
};

const idList = (value: unknown): string[] | null => {
  const ids = (value as {ids?: unknown} | null)?.ids;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string' && !!id) : null;
};

/** The pins in the order to show: the server list first (its order is the pin order), then local ones the server does not have yet. */
export const mergeProjectPins = (server: readonly string[], local: readonly string[]) => ({ids: [...server, ...local.filter(id => !server.includes(id))], toPush: local.filter(id => !server.includes(id))});

export const pinApi: PinApi = {
  projects: {
    get: async () => {const result = await callOptional(call, 'projects.pinned', {}, false); return result.ok ? idList(result.value) : null;},
    set: async (id, pinned) => {
      const result = await callOptional(call, 'projects.setPinned', {id, pinned});
      if (result.ok) return idList(result.value);
      return !result.missing && errorCode(result.error) === 'NOT_FOUND' ? 'rejected' : null;
    },
  },
  chats: {
    active: async () => {const result = await callOptional(call, 'kanban.autoArchive', {}, false); return result.ok && (result.value as {active?: unknown} | null)?.active === true;},
    sync: async (pinned, scope) => (await callOptional(call, 'kanban.syncPins', {pinned, scope})).ok,
  },
  migration: {done: async () => false, mark: async () => {}},
};

export function createPinSync(store: PinKeys, api: PinApi) {
  let migrated: boolean | null = null, chatsActive: boolean | null = null, pulling: Promise<void> | null = null, queue: Promise<unknown> = Promise.resolve(), pending = 0;
  const run = async () => {
    const server = await api.projects.get();
    if (server === null) return; // an older server: local pins keep working
    if (migrated === null) migrated = await api.migration.done();
    if (!migrated) {
      let ids = [...server];
      for (const id of mergeProjectPins(server, store.idsOf('project')).toPush) {
        const next = await api.projects.set(id, true);
        if (next === null) return; // offline: keep the local list, merge again next time
        if (next !== 'rejected') ids = next;
      }
      store.replace('project', ids); migrated = true; await api.migration.mark();
    } else if (pending === 0) store.replace('project', server);
    chatsActive = await api.chats.active();
    const chats = store.idsOf('chat');
    if (chatsActive && chats.length) await api.chats.sync(chats, chats);
  };
  return {
    /** Reads the server pins (merging the local ones once) and reports the chat pins. Never throws; one run at a time. */
    pull(): Promise<void> {return pulling ??= run().catch(() => {}).finally(() => {pulling = null;});},
    /** A pin changed on this phone: the store already shows it; tell the server, in order. */
    changed(kind: PinKind, id: string, pinned: boolean): void {
      if (kind === 'project' ? migrated !== true : chatsActive !== true) return; // not merged yet: the next pull carries it
      pending += 1;
      queue = queue.then(async () => {
        try {
          if (kind === 'chat') {await api.chats.sync(pinned ? [id] : [], [id]); return;}
          const next = await api.projects.set(id, pinned);
          if (Array.isArray(next) && pending === 1) store.replace('project', next);
        } catch { /* local pin stays; the next pull settles it */ }
        finally {pending -= 1;}
      });
    },
    reset() {migrated = null; chatsActive = null; pulling = null;},
  };
}
