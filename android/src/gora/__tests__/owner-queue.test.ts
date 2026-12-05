import {decodeOwnerQueue, ownerQueueText, watchesOwnerQueue} from '../owner-queue';
import type {ChatView} from '../contracts';

const view = (patch: Partial<ChatView>) => ({subChatId: 's', role: 'orchestrator', phase: 'ready', pending: false, ...patch}) as ChatView;

describe('the owner queue of a busy project chat', () => {
  it('is watched only for the project chat while a turn runs or one of ours waits', () => {
    expect(watchesOwnerQueue(view({phase: 'streaming'}))).toBe(true);
    expect(watchesOwnerQueue(view({phase: 'queued', pending: true}))).toBe(true);
    expect(watchesOwnerQueue(view({phase: 'ready'}))).toBe(false);
    expect(watchesOwnerQueue(view({phase: 'streaming', role: 'workspace'}))).toBe(false);
    expect(watchesOwnerQueue(null)).toBe(false);
  });
  it('reads the server entries and ignores odd ones', () => {
    expect(decodeOwnerQueue([{id: 'oq-1', preview: 'привет', at: 5}, {preview: 'без id'}, 3])).toEqual([{id: 'oq-1', preview: 'привет', at: 5}]);
    expect(decodeOwnerQueue(null)).toEqual([]);
  });
  it('says how many wait, in Russian plurals', () => {
    expect(ownerQueueText(0)).toBeNull();
    expect(ownerQueueText(1)).toContain('1 сообщение');
    expect(ownerQueueText(3)).toContain('3 сообщения');
    expect(ownerQueueText(5)).toContain('5 сообщений');
    expect(ownerQueueText(11)).toContain('11 сообщений');
  });
});
