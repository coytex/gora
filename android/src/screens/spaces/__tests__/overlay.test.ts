import {overlayNotes} from '../spaces-logic';
import type {NoteSummary} from '../model';

const note = (over: Partial<NoteSummary> = {}): NoteSummary => ({id: 'n1', title: 'План', folderId: null, spaceId: 's1', revision: 3, isPinned: 0, ...over});

describe('C-11 optimistic overlay of note rows', () => {
  it('applies an in-flight patch (no revision yet)', () => {
    expect(overlayNotes([note()], [], {n1: {isPinned: true}})[0]).toMatchObject({isPinned: true, revision: 3});
  });
  it('applies an answered patch while the loaded list is still older', () => {
    expect(overlayNotes([note({revision: 3})], [], {n1: {isPinned: true, revision: 4}})[0]).toMatchObject({isPinned: true, revision: 4});
  });
  it('stops applying once the list has caught up or moved on: the server row wins, with its own revision', () => {
    const caughtUp = overlayNotes([note({revision: 4, isPinned: 1})], [], {n1: {isPinned: true, revision: 4}})[0];
    expect(caughtUp).toMatchObject({revision: 4, isPinned: 1});
    // unpinned elsewhere afterwards (revision 6): the stale «pinned, revision 4» must not come back and must not give move/delete revision 4
    const later = overlayNotes([note({revision: 6, isPinned: 0})], [], {n1: {isPinned: true, revision: 4}})[0];
    expect(later).toMatchObject({revision: 6, isPinned: 0});
  });
  it('hides hidden notes and leaves unpatched ones alone', () => {
    const list = [note(), note({id: 'n2'})];
    expect(overlayNotes(list, ['n1'], {}).map(item => item.id)).toEqual(['n2']);
    expect(overlayNotes(list, [], {})).toEqual(list);
  });
});
