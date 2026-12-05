import {planQueue, queueKeyOf} from '../chat';
import type {ChatView} from '../contracts';

const view = (patch: Partial<ChatView>) => ({phase: 'ready', pending: false, runId: null, canSend: true, unavailableReason: null, subChatId: 'sub', ...patch}) as ChatView;

describe('queued follow-up after the run (never lost)', () => {
  it('waits while the answer is running, reconnecting or detached', () => {
    for (const phase of ['sending', 'streaming', 'replaying', 'reconnecting', 'finishing', 'cancel-requested', 'queued']) expect(planQueue(view({phase}), 1)).toBe('wait');
    expect(planQueue(view({phase: 'paused', runId: 'run-a'}), 1)).toBe('wait');
    expect(planQueue(view({phase: 'ready', pending: true}), 1)).toBe('wait');
  });
  it('sends after a finished or stopped answer', () => {
    for (const phase of ['completed', 'ready', 'cancelled']) expect(planQueue(view({phase}), 1)).toBe('send');
  });
  it('gives the text back to the composer after a failed run instead of dropping it', () => {
    for (const phase of ['failed', 'interrupted', 'uncertain']) expect(planQueue(view({phase}), 2)).toBe('restore');
  });
  it('gives it back when the turn never got a run (paused without one) or the chat cannot send', () => {
    expect(planQueue(view({phase: 'paused'}), 1)).toBe('restore');
    expect(planQueue(view({phase: 'completed', canSend: false, unavailableReason: 'MODEL_UNAVAILABLE'}), 1)).toBe('restore');
    expect(planQueue(view({phase: 'completed', canSend: false}), 1)).toBe('wait');
  });
  it('does nothing for an empty queue or no chat', () => {
    expect(planQueue(view({phase: 'failed'}), 0)).toBe('wait');
    expect(planQueue(null, 3)).toBe('wait');
  });
});

describe('the follow-up queue is stored per account (B-02)', () => {
  it('the hub queue of server A is not the hub queue of server B', () => {
    expect(queueKeyOf('srvA/prof/dev', {kind: 'hub'})).not.toBe(queueKeyOf('srvB/prof/dev', {kind: 'hub'}));
    expect(queueKeyOf('srv/profA/dev', {kind: 'hub'})).not.toBe(queueKeyOf('srv/profB/dev', {kind: 'hub'}));
    expect(queueKeyOf('srv/prof/devA', {kind: 'hub'})).not.toBe(queueKeyOf('srv/prof/devB', {kind: 'hub'}));
  });
  it('the same account and chat always give the same key; another chat another key', () => {
    const chat = {kind: 'chat', chatId: 'c1', subChatId: 's1'} as const;
    expect(queueKeyOf('a', chat)).toBe(queueKeyOf('a', {...chat}));
    expect(queueKeyOf('a', chat)).not.toBe(queueKeyOf('a', {kind: 'chat', chatId: 'c1', subChatId: 's2'}));
    expect(queueKeyOf('a', chat)).not.toBe(queueKeyOf('a', {kind: 'hub'}));
  });
});
