import {attentionReason, isActive, isFailed, isVisible, needsOwner, statusOf, type ProjectTask} from '../projects';

const task = (patch: Partial<ProjectTask>): ProjectTask => ({id: 't', projectId: 'p', taskChatId: 'c', status: 'running', provider: 'claude-code', model: null, title: 'Задача', ...patch});

describe('task attention (2.0.0-beta.14, server tasks-ux)', () => {
  it('a failed task is never active and never waits for the owner', () => {
    const failed = task({status: 'running', attention: {kind: 'failed', reason: 'ошибка: модель недоступна', since: 1, error: 'x', modelUnavailable: true}});
    expect(isActive(failed)).toBe(false);
    expect(needsOwner(failed)).toBe(false);
    expect(isFailed(failed)).toBe(true);
    expect(statusOf(failed)).toBe('failed');
    expect(attentionReason(failed)).toBe('Ошибка: модель недоступна');
    expect(isActive(task({status: 'failed'}))).toBe(false);
  });
  it('dismissed tasks are final and hidden', () => {
    const dismissed = task({status: 'needs_input', dismissed: true});
    expect(isActive(dismissed)).toBe(false);
    expect(needsOwner(dismissed)).toBe(false);
    expect(isVisible(dismissed)).toBe(false);
    expect(isFailed(task({status: 'failed', dismissed: true}))).toBe(false);
  });
  it('needs-input and stalled tasks carry the server reason, with a fallback for older servers', () => {
    const waiting = task({status: 'needs_input', attention: {kind: 'needs_input', reason: 'ждёт ответа владельца', since: 1, error: null, modelUnavailable: false}});
    expect(needsOwner(waiting)).toBe(true);
    expect(isActive(waiting)).toBe(true);
    expect(attentionReason(task({status: 'stalled'}))).toBe('Нет активности');
    expect(attentionReason(task({status: 'failed', lastError: 'boom\nstack'}))).toBe('Ошибка: boom');
    expect(attentionReason(task({status: 'running'}))).toBeNull();
    expect(needsOwner(task({status: 'needs_input', attention: null}))).toBe(false);
  });
});
