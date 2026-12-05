import {ApiError} from '../contracts/errors';
import {SEGMENT_DEFS, classifyGitProbe, segmentDots, segmentLabel, uncommittedCount, visibleSegments} from '../project-workspace';

describe('the workspace of a project (spike (а): by the path of the project, not by getWorktreeStatus)', () => {
  it('a repository answers; any failure but a role refusal or a missing link means «not git»', () => {
    expect(classifyGitProbe(new ApiError('INTERNAL_SERVER_ERROR', 'changes.getStatus'))).toBe('not-git');
    expect(classifyGitProbe(new ApiError('RPC_ERROR'))).toBe('not-git');
    expect(classifyGitProbe(new ApiError('DEVICE_ROLE_FORBIDDEN', 'changes.getStatus', 'area=projects;reason=area;role=custom'))).toBe('unknown');
    expect(classifyGitProbe(new ApiError('NETWORK_UNCERTAIN'))).toBe('unknown');
    expect(classifyGitProbe(new ApiError('TUNNEL_CLOSED'))).toBe('unknown');
  });
  it('counts the files with uncommitted work, and nothing from a malformed answer', () => {
    expect(uncommittedCount({staged: [1], unstaged: [1, 2], untracked: [1]})).toBe(4);
    expect(uncommittedCount({staged: 'x' as never, unstaged: null as never})).toBe(0);
    expect(uncommittedCount(null)).toBe(0);
  });
  it('shows Превью and Изменения only with a folder (Изменения also git) and only once their panes exist', () => {
    const ready = {preview: true, changes: true};
    expect(visibleSegments({hasFolder: true, isGit: true}, ready)).toEqual(['chat', 'tasks', 'preview', 'changes', 'project']);
    expect(visibleSegments({hasFolder: true, isGit: false}, ready)).toEqual(['chat', 'tasks', 'preview', 'project']);
    expect(visibleSegments({hasFolder: false, isGit: false}, ready)).toEqual(['chat', 'tasks', 'project']);
    expect(visibleSegments({hasFolder: true, isGit: true}, {preview: false, changes: false})).toEqual(['chat', 'tasks', 'project']);
  });
  it('every segment has its own glyph and word', () => {
    const glyphs = Object.values(SEGMENT_DEFS).map(item => item.icon);
    expect(new Set(glyphs).size).toBe(5);
    expect(Object.values(SEGMENT_DEFS).map(item => item.label)).toEqual(['Чат', 'Задачи', 'Превью', 'Изменения', 'Проект']);
  });
  it('each dot speaks of its own thing: a waiting task, a version to decide, work left without a commit while nobody works', () => {
    expect(segmentDots({waitingTasks: 2, versionsWaiting: 0, uncommitted: 0, working: 0})).toEqual({chat: false, tasks: true, preview: false, project: false, changes: false});
    expect(segmentDots({waitingTasks: 0, versionsWaiting: 1, uncommitted: 0, working: 0}).project).toBe(true);
    expect(segmentDots({waitingTasks: 0, versionsWaiting: 0, uncommitted: 3, working: 0}).changes).toBe(true);
    expect(segmentDots({waitingTasks: 0, versionsWaiting: 0, uncommitted: 3, working: 1}).changes).toBe(false);
  });
  it('the accessible name carries the number: «Задачи, ждут вас: 2»', () => {
    const counts = {waitingTasks: 2, versionsWaiting: 1, uncommitted: 4};
    expect(segmentLabel('tasks', counts)).toBe('Задачи, ждут вас: 2');
    expect(segmentLabel('project', counts)).toBe('Проект, версии ждут решения: 1');
    expect(segmentLabel('changes', counts)).toBe('Изменения, есть правки без коммита');
    expect(segmentLabel('chat', counts)).toBe('Чат');
    expect(segmentLabel('tasks', {waitingTasks: 0, versionsWaiting: 0, uncommitted: 0})).toBe('Задачи');
  });
});
