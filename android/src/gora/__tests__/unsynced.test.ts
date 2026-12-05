type Stored = {title: string; body: string; fields: Record<string, string>; intent: string | null};
jest.mock('../../native', () => {
  const memory = new Map<string, Stored>();
  return {__store: memory, bridge: {
    readFormDraft: async (key: string) => memory.get(key) ?? null,
    writeFormDraft: async (key: string, value: Stored) => {memory.set(key, value);},
    eraseFormDraft: async (key: string) => {memory.delete(key);},
  }};
});
jest.mock('../device', () => ({notifications: {addLocal: jest.fn(async () => true), removeLocal: jest.fn(async () => undefined)}}));
import {unsynced} from '../unsynced';
import {notifications} from '../device';

const store = (jest.requireMock('../../native') as {__store: Map<string, Stored>}).__store;
beforeEach(() => {store.clear(); jest.clearAllMocks();});
const item = {title: 'Позвонить маме', notes: '', dueAt: Date.now() + 3600000, recurrence: 'none'};

describe('reminders made without a link («Не синхронизировано», ОП-9)', () => {
  it('a new one is kept, gets its local notification at once and survives a re-read', async () => {
    const saved = await unsynced.add(item);
    expect(saved.localId).toMatch(/^u/);
    expect(notifications.addLocal).toHaveBeenCalledWith({id: saved.localId, title: 'Позвонить маме', notes: '', at: item.dueAt});
    expect((await unsynced.list()).map(entry => entry.title)).toEqual(['Позвонить маме']);
  });
  it('flush sends every waiting one, drops the ones the server took and keeps the others for the next try', async () => {
    const first = await unsynced.add(item), second = await unsynced.add({...item, title: 'Купить хлеб'});
    const create = jest.fn(async (entry: {title: string}) => {if (entry.title === 'Купить хлеб') throw new Error('NETWORK_UNCERTAIN');});
    const result = await unsynced.flush(create);
    expect(result).toEqual({sent: 1, left: 1});
    expect((await unsynced.list()).map(entry => entry.localId)).toEqual([second.localId]);
    expect(notifications.removeLocal).toHaveBeenCalledWith(first.localId);
  });
  it('flush is single-flight: a second call during a run gets the same run and nothing is created twice', async () => {
    await unsynced.add(item);
    const created: string[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => {release = resolve;});
    const create = jest.fn(async (entry: {title: string}) => {await gate; created.push(entry.title);});
    const first = unsynced.flush(create), second = unsynced.flush(create);
    expect(second).toBe(first);
    release();
    expect(await first).toEqual({sent: 1, left: 0});
    expect(created).toEqual(['Позвонить маме']);
  });
  it('removing the last one empties the slot and takes its notification away', async () => {
    const saved = await unsynced.add(item);
    await unsynced.remove(saved.localId);
    expect(store.size).toBe(0);
    expect(notifications.removeLocal).toHaveBeenCalledWith(saved.localId);
  });
  it('a damaged slot reads as an empty list', async () => {
    store.set('draft:reminder-unsynced:list', {title: '', body: '{not json', fields: {}, intent: '1'});
    expect(await unsynced.list()).toEqual([]);
    store.set('draft:reminder-unsynced:list', {title: '', body: JSON.stringify([{localId: 5}, {localId: 'ok', title: 'a', dueAt: 1}]), fields: {}, intent: '1'});
    expect((await unsynced.list()).map(entry => entry.localId)).toEqual(['ok']);
  });
});
