import {useContext, useEffect, useState} from 'react';
import {AccountContext, bridge} from '../native';
import {createPinStore} from './pins';

/**
 * «В архив» for a project. The server has no archive for projects: on the desktop it is a sidebar preference kept on that computer
 * (`project-orchestrator:archived-projects`, never sent anywhere), so here it is the same: a list kept on this phone for this account,
 * nothing about the project changes. Same store as the pins (keys `project:<id>`), another storage slot.
 */
export const ARCHIVE_STORAGE_KEY = 'ui:archived-projects:v1';

export const archiveStore = createPinStore({
  read: async () => (await bridge.readFormDraft(ARCHIVE_STORAGE_KEY))?.body ?? null,
  write: async body => {await bridge.writeFormDraft(ARCHIVE_STORAGE_KEY, {title: '', body, fields: {}, intent: null});},
});

export const archiveKey = (projectId: string) => `project:${projectId}`;
/** The ids (not the keys) of the archived projects. */
const idCache = new WeakMap<ReadonlySet<string>, ReadonlySet<string>>();
export const archivedIds = (keys: ReadonlySet<string>): ReadonlySet<string> => {
  let ids = idCache.get(keys);
  if (!ids) {ids = new Set([...keys].map(key => key.replace(/^project:/, ''))); idCache.set(keys, ids);}
  return ids;
};

/** `const archive = useProjectArchive(); archive.ids.has(id); archive.set(id, true)`. Binds to the connected account. */
export function useProjectArchive() {
  const account = useContext(AccountContext);
  const [, tick] = useState(0);
  useEffect(() => {void archiveStore.bind(account); return archiveStore.subscribe(() => tick(value => value + 1));}, [account]);
  const keys = archiveStore.pins();
  return {
    ids: archivedIds(keys),
    isArchived: (id: string) => keys.has(archiveKey(id)),
    /** Puts a project away (`on`) or brings it back; a no-op when it is already so. */
    set: (id: string, on: boolean) => {if (archiveStore.isPinned(archiveKey(id)) !== on) archiveStore.toggle(archiveKey(id));},
    prune: archiveStore.prune,
  };
}
