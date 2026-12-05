import {draftKey, loadDraft, saveDraft, type DraftIo} from '../composer-drafts';

const fakeIo = () => {
  const store = new Map<string, string>();
  const io: DraftIo = {read: async key => store.get(key) ?? null, write: async (key, body) => {store.set(key, body);}, erase: async key => {store.delete(key);}};
  return {io, store};
};
describe('the composer draft is kept per conversation (A29 п. 5)', () => {
  it('keys by chat and sub-chat, and has none without a chat', () => {
    expect(draftKey('c1', 's1')).toBe('ui:draft:c1:s1');
    expect(draftKey('c1', null)).toBe('ui:draft:c1:');
    expect(draftKey(null, 's1')).toBeNull();
  });
  it('saves the text, brings it back, and an empty text erases the entry', async () => {
    const {io, store} = fakeIo();
    await saveDraft('k', 'недописанное сообщение', io);
    expect(await loadDraft('k', io)).toBe('недописанное сообщение');
    await saveDraft('k', '   ', io);
    expect(store.has('k')).toBe(false);
    expect(await loadDraft('k', io)).toBe('');
  });
  it('a locked or unreadable vault never throws: the text just stays in the field', async () => {
    const broken: DraftIo = {read: async () => {throw new Error('locked');}, write: async () => {throw new Error('locked');}, erase: async () => {throw new Error('locked');}};
    await expect(saveDraft('k', 'x', broken)).resolves.toBeUndefined();
    expect(await loadDraft('k', broken)).toBe('');
    expect(await loadDraft(null, broken)).toBe('');
  });
});
