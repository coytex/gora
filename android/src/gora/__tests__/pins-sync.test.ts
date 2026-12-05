import {createPinSync, mergeProjectPins, type PinApi} from '../pins-sync';
import {createPinStore} from '../pins';
import {projectRows} from '../chat-list';

jest.mock('../../native', () => ({...jest.requireActual('../../native'), call: jest.fn()}));

const memory = () => {let body: string | null = null; return createPinStore({read: async () => body, write: async value => {body = value;}});};
const wait = () => new Promise(resolve => setTimeout(resolve, 0));
const api = (over: {server?: string[] | null; active?: boolean; migrated?: boolean; set?: PinApi['projects']['set']} = {}) => {
  let server = over.server === undefined ? [] : over.server, migrated = !!over.migrated;
  const calls: string[] = [], synced: Array<[string[], string[]]> = [];
  const value: PinApi = {
    projects: {
      get: async () => server === null ? null : [...server],
      set: over.set ?? (async (id, pinned) => {calls.push(`${pinned ? '+' : '-'}${id}`); server = pinned ? [...(server ?? []).filter(x => x !== id), id] : (server ?? []).filter(x => x !== id); return [...server];}),
    },
    chats: {active: async () => over.active ?? true, sync: async (pinned, scope) => {synced.push([pinned, scope]); return true;}},
    migration: {done: async () => migrated, mark: async () => {migrated = true; calls.push('marked');}},
  };
  return {value, calls, synced, server: () => server};
};

describe('merging project pins', () => {
  it('keeps the server order and appends local pins the server lacks', () => {
    expect(mergeProjectPins(['b', 'a'], ['a', 'c', 'd'])).toEqual({ids: ['b', 'a', 'c', 'd'], toPush: ['c', 'd']});
    expect(mergeProjectPins([], [])).toEqual({ids: [], toPush: []});
  });
});

describe('pin sync with the server', () => {
  it('first contact: local project pins are pushed in order, none is lost, the migration is marked once', async () => {
    const store = memory(); store.toggle('project:p1'); store.toggle('chat:c1'); store.toggle('project:p2');
    const fake = api({server: ['p9']}); const sync = createPinSync(store, fake.value);
    await sync.pull();
    expect(fake.calls).toEqual(['+p1', '+p2', 'marked']);
    expect(store.idsOf('project')).toEqual(['p9', 'p1', 'p2']);
    expect(store.idsOf('chat')).toEqual(['c1']);
  });
  it('after the merge the server list is the truth: a pin removed on the desktop disappears here', async () => {
    const store = memory(); store.toggle('project:p1'); store.toggle('project:p2');
    const fake = api({server: ['p2'], migrated: true}); await createPinSync(store, fake.value).pull();
    expect(store.idsOf('project')).toEqual(['p2']);
    expect(fake.calls).toEqual([]);
  });
  it('a project the server refuses (gone) is skipped; an offline server leaves the local list untouched and unmarked', async () => {
    const store = memory(); store.toggle('project:gone'); store.toggle('project:p2');
    const fake = api({server: [], set: async id => id === 'gone' ? 'rejected' : ['p2']}); await createPinSync(store, fake.value).pull();
    expect(store.idsOf('project')).toEqual(['p2']);
    const offline = memory(); offline.toggle('project:p1');
    const down = api({server: [], set: async () => null}); await createPinSync(offline, down.value).pull();
    expect(offline.idsOf('project')).toEqual(['p1']); expect(down.calls).not.toContain('marked');
  });
  it('an older server (no procedures): nothing changes, nothing is sent', async () => {
    const store = memory(); store.toggle('project:p1'); store.toggle('chat:c1');
    const fake = api({server: null}); await createPinSync(store, fake.value).pull();
    expect(store.idsOf('project')).toEqual(['p1']); expect(fake.synced).toEqual([]);
  });
  it('a pin made on the phone goes to the server; the answer is the new list; unpin too', async () => {
    const store = memory(); const fake = api({server: [], migrated: true}); const sync = createPinSync(store, fake.value);
    await sync.pull();
    store.toggle('project:a'); sync.changed('project', 'a', true);
    store.toggle('project:b'); sync.changed('project', 'b', true);
    await wait(); await wait();
    expect(fake.server()).toEqual(['a', 'b']); expect(store.idsOf('project')).toEqual(['a', 'b']);
    store.toggle('project:a'); sync.changed('project', 'a', false); await wait();
    expect(fake.server()).toEqual(['b']);
  });
  it('chat pins are reported only for the chat touched (the desktop pins stay), and only once a desktop has reported', async () => {
    const store = memory(); const fake = api({server: [], migrated: true, active: true}); const sync = createPinSync(store, fake.value);
    await sync.pull();
    sync.changed('chat', 'c1', true); sync.changed('chat', 'c1', false); await wait();
    expect(fake.synced).toEqual([[['c1'], ['c1']], [[], ['c1']]]);
    const cold = api({server: [], migrated: true, active: false}); const quiet = createPinSync(memory(), cold.value);
    await quiet.pull(); quiet.changed('chat', 'c2', true); await wait();
    expect(cold.synced).toEqual([]);
  });
  it('existing local chat pins are reported at the first pull', async () => {
    const store = memory(); store.toggle('chat:c1'); store.toggle('chat:c2');
    const fake = api({server: [], migrated: true}); await createPinSync(store, fake.value).pull();
    expect(fake.synced).toEqual([[['c1', 'c2'], ['c1', 'c2']]]);
  });
});

describe('pin order', () => {
  it('pinned projects keep the pin order, not the activity order', () => {
    const task = {id: 't', status: 'done'} as never;
    const overview = ['p1', 'p2', 'p3'].map((id, i) => ({id, name: id, tasks: [task], updatedAt: i} as never));
    const rows = projectRows(overview, new Set(), 1000, new Set(['project:p3', 'project:p1']), new Map([['p1', 900], ['p3', 100], ['p2', 999]]));
    expect(rows.map(row => row.project.id)).toEqual(['p3', 'p1', 'p2']);
  });
});
