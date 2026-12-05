import {BLIND_REFRESH_TICKS, historyStale, metaRevision, olderStillValid} from '../history-sync';
import type {ChatView, TranscriptMessage} from '../contracts';

const msg = (n: number): TranscriptMessage => ({id: `m${n}`, role: n % 2 ? 'assistant' : 'user', text: `t${n}`, details: []});
const run = (from: number, to: number) => Array.from({length: to - from}, (_, i) => msg(from + i));
const view = (patch: Partial<ChatView>) => ({subChatId: 's1', pending: false, runId: null, historyRevision: 5, ...patch}) as ChatView;

describe('metaRevision', () => {
  it('reads the revision of the one sub-chat from a getMeta row', () => {
    const meta = {subChats: [{id: 'a', messageRevision: 3}, {id: 's1', messageRevision: 9}]};
    expect(metaRevision(meta, 's1')).toBe(9);
    expect(metaRevision(meta, 'gone')).toBeNull();
    expect(metaRevision({subChats: [{id: 's1'}]}, 's1')).toBeNull();
    expect(metaRevision(null, 's1')).toBeNull();
  });
});

describe('historyStale: one source of truth, the server revision', () => {
  it('is stale exactly when the server revision differs from the page on screen', () => {
    expect(historyStale(view({}), 5, 1)).toBe(false);
    expect(historyStale(view({}), 7, 1)).toBe(true);
  });
  it('never touches a chat that has its own turn or run', () => {
    expect(historyStale(view({pending: true}), 7, 1)).toBe(false);
    expect(historyStale(view({runId: 'r'}), 7, 1)).toBe(false);
    expect(historyStale(view({subChatId: null}), 7, 1)).toBe(false);
  });
  it('without a known revision (old server) it re-reads blindly every few polls only', () => {
    expect(historyStale(view({}), null, BLIND_REFRESH_TICKS)).toBe(true);
    expect(historyStale(view({}), null, 3)).toBe(false);
    expect(historyStale(view({historyRevision: undefined}), 7, 0)).toBe(true);
  });
});

describe('olderStillValid: appends keep the loaded pages, rewrites drop them', () => {
  it('keeps them when new turns only appended (the newest page moved forward)', () => {
    expect(olderStillValid(run(6, 10), 6, run(16, 18), 16)).toBe(true);     // gap to fill, nothing overlaps
    expect(olderStillValid(run(6, 12), 6, run(10, 14), 10)).toBe(true);     // overlap with the same ids
  });
  it('drops them after a rewind that shortened the transcript', () => {
    expect(olderStillValid(run(6, 12), 6, run(2, 8), 2)).toBe(false);
  });
  it('drops them when a rewrite changed the messages where the pages meet', () => {
    const rewritten = [{...msg(10), id: 'other'}, msg(11), msg(12)];
    expect(olderStillValid(run(6, 12), 6, rewritten, 10)).toBe(false);
  });
  it('has nothing to keep without loaded pages, and cannot judge without the newest start', () => {
    expect(olderStillValid([], 0, run(0, 2), 0)).toBe(true);
    expect(olderStillValid(run(6, 8), 6, run(8, 10), undefined)).toBe(false);
  });
});
