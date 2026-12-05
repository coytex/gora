import {BOTTOM_PX, HOLD_PX, createCoalescer, isStreamOnly, nextHold, reuseHistory} from '../stream-view';
import type {ChatView, TranscriptMessage} from '../contracts';

const msg = (id: string, text = id): TranscriptMessage => ({id, role: 'assistant', text, details: [], at: 1} as unknown as TranscriptMessage);
const view = (over: Partial<ChatView> = {}): ChatView => ({chatId: 'c', subChatId: 's', chatName: 'n', phase: 'streaming', pending: false, runId: 'r', problem: null, canSend: true,
  streamText: '', history: [msg('a'), msg('b')], pendingMessage: null, details: [], draft: null, subChats: [], model: 'm', ...over} as unknown as ChatView);

describe('nextHold (stick to bottom only while at the bottom)', () => {
  it('follows at the bottom and near it', () => {
    expect(nextHold(false, 0)).toBe(false);
    expect(nextHold(false, HOLD_PX)).toBe(false);
  });
  it('holds the reader\'s place once they scrolled away', () => {
    expect(nextHold(false, HOLD_PX + 1)).toBe(true);
    expect(nextHold(true, 500)).toBe(true);
  });
  it('has hysteresis: back to following only at the very bottom', () => {
    expect(nextHold(true, BOTTOM_PX + 1)).toBe(true);
    expect(nextHold(true, BOTTOM_PX)).toBe(false);
  });
});

describe('reuseHistory', () => {
  it('keeps the previous array when the content is the same', () => {
    const a = view(), b = view({streamText: 'more', history: [msg('a'), msg('b')]});
    expect(reuseHistory(a, b).history).toBe(a.history);
    expect(reuseHistory(a, b).streamText).toBe('more');
  });
  it('takes the new array when a message changed or arrived', () => {
    const a = view();
    const edited = view({history: [msg('a'), msg('b', 'edited')]}), added = view({history: [msg('a'), msg('b'), msg('c')]});
    expect(reuseHistory(a, edited).history).toBe(edited.history);
    expect(reuseHistory(a, added).history).toBe(added.history);
    expect(reuseHistory(null, added)).toBe(added);
  });
});

describe('isStreamOnly', () => {
  it('is true when only the live text or steps grew', () => {
    expect(isStreamOnly(view(), view({streamText: 'x', details: [{} as never]}))).toBe(true);
  });
  it('is false for a phase change, a new message, a problem or no earlier view', () => {
    expect(isStreamOnly(view(), view({phase: 'ready'}))).toBe(false);
    expect(isStreamOnly(view(), view({history: [msg('a'), msg('b'), msg('c')]}))).toBe(false);
    expect(isStreamOnly(view(), view({problem: 'HTTP_413' as never}))).toBe(false);
    expect(isStreamOnly(null, view())).toBe(false);
  });
});

describe('createCoalescer', () => {
  const setup = (ms = 80) => {
    let t = 0, id = 0; const timers = new Map<number, {at: number; fn: () => void}>(), got: number[] = [];
    const c = createCoalescer<number>(v => got.push(v), ms, {now: () => t, set: (fn, wait) => {timers.set(++id, {at: t + wait, fn}); return id;}, clear: i => {timers.delete(i as number);}});
    const advance = (to: number) => {t = to; for (const [k, v] of [...timers]) if (v.at <= t) {timers.delete(k); v.fn();}};
    return {c, got, advance, tick: (n: number) => {t = n;}};
  };
  it('applies the first value at once and merges the burst after it into one trailing render', () => {
    const {c, got, advance} = setup();
    c.push(1, false); c.push(2, false); c.push(3, false); c.push(4, false);
    expect(got).toEqual([1]);
    advance(80);
    expect(got).toEqual([1, 4]);
  });
  it('applies an urgent value immediately and drops the waiting one', () => {
    const {c, got, advance} = setup();
    c.push(1, false); c.push(2, false); c.push(3, true);
    expect(got).toEqual([1, 3]);
    advance(500);
    expect(got).toEqual([1, 3]);
  });
  it('flush applies the waiting value now; cancel drops it', () => {
    const a = setup(); a.c.push(1, false); a.c.push(2, false); a.c.flush(); expect(a.got).toEqual([1, 2]);
    const b = setup(); b.c.push(1, false); b.c.push(2, false); b.c.cancel(); b.advance(500); expect(b.got).toEqual([1]);
  });
  it('applies immediately again after a quiet period', () => {
    const {c, got, advance, tick} = setup();
    c.push(1, false); advance(10); tick(200); c.push(2, false);
    expect(got).toEqual([1, 2]);
  });
});
