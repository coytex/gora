import {isDetached, isRunning, pollWantsReattach} from '../src/gora/chat';
import type {ChatView} from '../src/gora/contracts';

const view = (patch: Partial<ChatView>) => ({phase: 'ready', pending: false, runId: null, subChatId: 'sub', ...patch}) as ChatView;

describe('stream phases', () => {
  it('a quiet reattach of a dropped stream is a running state, not the detached banner', () => {
    const reconnecting = view({phase: 'reconnecting', runId: 'run-a', pending: true});
    expect(isRunning(reconnecting)).toBe(true);
    expect(isDetached(reconnecting)).toBe(false);
  });
  it('the banner state is a paused view that still has a run', () => {
    expect(isDetached(view({phase: 'paused', runId: 'run-a'}))).toBe(true);
    expect(isDetached(view({phase: 'completed'}))).toBe(false);
  });
});

describe('idle poll', () => {
  it('reattaches for a run that is active on the server', () => {
    expect(pollWantsReattach(view({phase: 'completed'}), 1)).toBe(true);
    expect(pollWantsReattach(view({phase: 'ready'}), 1)).toBe(true);
  });
  it('never restarts attach for a detached run (tries used up or a hard error), even while the server lists it active', () => {
    expect(pollWantsReattach(view({phase: 'paused', runId: 'run-a'}), 1)).toBe(false);
    expect(pollWantsReattach(view({phase: 'paused', runId: 'run-a', pending: true}), 0)).toBe(false);
  });
  it('does not attach to a finished task: no run, no reconnect (history is caught by the revision check instead)', () => {
    for (const phase of ['ready', 'completed', 'cancelled', 'failed', 'interrupted', 'uncertain']) expect(pollWantsReattach(view({phase}), 0)).toBe(false);
  });
});
