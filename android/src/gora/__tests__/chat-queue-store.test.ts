import {alreadySent, decodeQueue, encodeQueue, loadQueue, queueKey, restorable, saveQueue} from '../chat-queue';
import type {DraftIo} from '../composer-drafts';

const memory = (): DraftIo & {data: Map<string, string>} => {
  const data = new Map<string, string>();
  return {data, read: async key => data.get(key) ?? null, write: async (key, body) => {data.set(key, body);}, erase: async key => {data.delete(key);}};
};

describe('the persisted follow-up queue', () => {
  it('has a key per chat and sub-chat, none without a chat', () => {
    expect(queueKey('c1', 's1')).toBe('ui:queue:c1:s1');
    expect(queueKey('c1', null)).toBe('ui:queue:c1:');
    expect(queueKey(null, 's1')).toBeNull();
  });
  it('round-trips and ignores garbage', () => {
    const items = [{text: 'один', at: 1}, {text: 'два', at: 2}];
    expect(decodeQueue(encodeQueue(items))).toEqual(items);
    expect(decodeQueue('не json')).toEqual([]);
    expect(decodeQueue('{"items":[{"text":""},{"text":5},{"text":"ok"}]}')).toEqual([{text: 'ok', at: 0}]);
    expect(decodeQueue(null)).toEqual([]);
  });
  it('writes a queue, erases an empty one, and never throws when the store is locked', async () => {
    const io = memory();
    await saveQueue('k', [{text: 'a', at: 1}], io);
    expect(await loadQueue('k', io)).toEqual([{text: 'a', at: 1}]);
    await saveQueue('k', [], io);
    expect(io.data.has('k')).toBe(false);
    const locked: DraftIo = {read: async () => {throw new Error('LOCKED');}, write: async () => {throw new Error('LOCKED');}, erase: async () => {throw new Error('LOCKED');}};
    await expect(saveQueue('k', [{text: 'a', at: 1}], locked)).resolves.toBeUndefined();
    expect(await loadQueue('k', locked)).toEqual([]);
    expect(await loadQueue(null, io)).toEqual([]);
  });
  it('keeps the newest items when a queue would not fit', () => {
    const big = 'я'.repeat(60_000);
    const kept = decodeQueue(encodeQueue([{text: big, at: 1}, {text: big, at: 2}, {text: big, at: 3}, {text: 'новое', at: 4}]));
    expect(kept[kept.length - 1].text).toBe('новое');
    expect(kept.length).toBeLessThan(4);
  });
  it('tells an item the owner already took from one that still waits', () => {
    const view = {pendingMessage: null, history: [{id: 'a', role: 'user', text: 'привет', details: [], at: '1700000005000'}, {id: 'b', role: 'assistant', text: 'ответ', details: [], at: '1700000009000'}]};
    expect(alreadySent({text: 'привет', at: 1700000000000}, view as never)).toBe(true);          // written after it was queued
    expect(alreadySent({text: 'привет', at: 1700000050000}, view as never)).toBe(false);         // an older message with the same words
    expect(alreadySent({text: 'ответ', at: 1}, view as never)).toBe(false);                      // only user messages count
    expect(alreadySent({text: 'x', at: 1}, {pendingMessage: {id: 'p', role: 'user', text: ' x ', details: []}, history: []} as never)).toBe(true);
    expect(restorable([{text: 'привет', at: 1700000000000}, {text: 'другое', at: 1}], view as never)).toEqual([{text: 'другое', at: 1}]);
    expect(alreadySent({text: 'z', at: 1}, null)).toBe(false);
  });
});
