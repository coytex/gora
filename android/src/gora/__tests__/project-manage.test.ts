import {archivedProjectLine, archivedProjectsTitle, chatActivity, groupChats, projectActivity, projectRowLine, projectRows, projectTimes} from '../chat-list';
import {createPinStore, pinKey} from '../pins';
import {archiveKey, archivedIds} from '../project-archive';
import {NAME_MAX, projectActions, renameProject, validateProjectName} from '../project-manage';
import {resetCapabilities, serverHas, PROCEDURE_MISSING} from '../capabilities';
import {call} from '../../native';
import type {ProjectOverview, ProjectTask} from '../projects';

jest.mock('../../api', () => ({invalidate: jest.fn(), useResource: jest.fn(), useInvalidation: jest.fn()}));
jest.mock('../../native', () => ({...jest.requireActual('../../native'), call: jest.fn()}));

const NOW = Date.UTC(2026, 10, 21, 12, 0, 0);
const min = (m: number) => NOW - m * 60000;
const task = (patch: Partial<ProjectTask>): ProjectTask => ({id: 't', projectId: 'p', taskChatId: 'c', status: 'done', provider: 'claude-code', model: null, title: 'Задача', ...patch});
const proj = (id: string, name: string, tasks: ProjectTask[] = []): ProjectOverview => ({id, name, path: '/' + id, projectChatId: 'pc-' + id, tasks});

describe('smart order of the projects', () => {
  const overview = [proj('a', 'Альфа'), proj('b', 'Бета'), proj('c', 'Вега', [task({id: 'x', status: 'running', updatedAt: min(1)})]), proj('d', 'Гамма', [task({id: 'y', status: 'needs_input', updatedAt: min(500), attention: {kind: 'needs_input', reason: 'r', since: min(500), error: null, modelUnavailable: false}})]), proj('e', 'Дельта')];
  const chats = [{id: 'c1', name: 'x', projectId: 'b', kind: 'workspace', updatedAt: min(10)}, {id: 'c2', name: 'y', projectId: 'a', kind: 'workspace', updatedAt: min(300)}, {id: 'h', name: 'Gora', projectId: 'e', kind: 'hub', updatedAt: min(0)}];
  it('not alphabetical: waiting, then running, then the freshest chat or project update; the hub is not a project activity', () => {
    const rows = groupChats({chats, overview, now: NOW, rowTimes: projectTimes([{id: 'e', updatedAt: min(60)}])}).projects;
    expect(rows.map(row => row.project.id)).toEqual(['d', 'c', 'b', 'e', 'a']);
  });
  it('pinned first, whatever the activity', () => {
    const rows = groupChats({chats, overview, now: NOW, pins: new Set([pinKey.project('a')])}).projects;
    expect(rows[0].project.id).toBe('a');
  });
  it('activity is the newest of tasks, chats and the project row', () => {
    expect(projectActivity(overview[0], chatActivity(chats), projectTimes([{id: 'a', updatedAt: min(5)}]))).toBe(min(5));
    expect(projectActivity(overview[0], chatActivity(chats))).toBe(min(300));
    expect(chatActivity(chats).has('e')).toBe(false);
    expect(projectTimes([{id: 'z', updatedAt: null}, {id: 'y', updatedAt: min(1)}]).size).toBe(1);
  });
  it('lines: last run, working agents, nothing yet', () => {
    expect(projectRowLine(overview[1], false, NOW, min(120)).line).toBe('Запускали 2 ч назад');
    expect(projectRowLine(proj('q', 'Q', [task({id: '1', status: 'running'}), task({id: '2', status: 'running'}), task({id: '3', status: 'queued'})]), false, NOW).line).toBe('Сейчас работают 3 агента');
    expect(projectRowLine(overview[4], false, NOW).line).toBe('Пока без задач');
    expect(projectRows(overview, new Set(), NOW, new Set(), chatActivity(chats))[2].line).toBe('Запускали 10 мин назад');
  });
});

describe('the archive of projects', () => {
  const overview = [proj('a', 'Альфа'), proj('b', 'Бета'), proj('c', 'Вега')];
  const rowTimes = projectTimes([{id: 'a', updatedAt: min(10)}, {id: 'b', updatedAt: min(50)}, {id: 'c', updatedAt: min(5)}]);
  it('archived projects leave the list and wait behind «Архив · N», freshest first', () => {
    const groups = groupChats({chats: [], overview, now: NOW, rowTimes, archived: new Set(['a', 'b'])});
    expect(groups.projects.map(row => row.project.id)).toEqual(['c']);
    expect(groups.archived.map(row => row.project.id)).toEqual(['a', 'b']);
    expect(archivedProjectsTitle(groups.archived.length)).toBe('Архив · 2');
    expect(archivedProjectLine(groups.archived[0], NOW)).toBe('Запускали 10 мин назад');
  });
  it('a search finds archived projects too (as on the desktop) and the archive row is not offered', () => {
    const groups = groupChats({chats: [], overview, query: 'альф', now: NOW, archived: new Set(['a'])});
    expect(groups.projects.map(row => row.project.id)).toEqual(['a']);
    expect(groups.projects[0].archived).toBe(true);
    expect(groups.archived).toEqual([]);
  });
  it('the store keeps project keys per account and survives a restart; ids come back without the prefix', async () => {
    let saved: string | null = null;
    const io = {read: async () => saved, write: async (body: string) => {saved = body;}};
    const store = createPinStore(io);
    await store.bind('acc');
    store.toggle(archiveKey('a')); store.toggle(archiveKey('b')); store.toggle(archiveKey('a'));
    await new Promise(resolve => setTimeout(resolve, 0));
    const again = createPinStore(io);
    await again.bind('acc');
    expect([...archivedIds(again.pins())]).toEqual(['b']);
    again.prune(new Set(), ['project']);
    expect(again.pins().size).toBe(0);
  });
});

describe('project actions', () => {
  const owner = {pinned: false, archived: false, canWrite: true, owner: true};
  it('an owner who writes: pin, rename, archive, settings, delete (danger, last)', () => {
    expect(projectActions(owner).map(a => a.id)).toEqual(['pin', 'rename', 'archive', 'settings', 'delete']);
    expect(projectActions(owner).at(-1)?.danger).toBe(true);
    expect(projectActions({...owner, pinned: true})[0].label).toBe('Открепить');
  });
  it('an archived project offers «Вернуть из архива» and no pin', () => {
    const list = projectActions({...owner, archived: true});
    expect(list.map(a => a.id)).not.toContain('pin');
    expect(list.find(a => a.id === 'archive')?.label).toBe('Вернуть из архива');
  });
  it('a role that cannot write sees only pin and settings; a non-owner never deletes', () => {
    expect(projectActions({...owner, canWrite: false, owner: false}).map(a => a.id)).toEqual(['pin', 'archive', 'settings']);
    expect(projectActions({...owner, owner: false}).map(a => a.id)).toEqual(['pin', 'rename', 'archive', 'settings']);
  });
  it('a server without the procedures hides rename and delete; the project screen has no pin when the list gives none', () => {
    expect(projectActions({...owner, server: {rename: false, delete: false}}).map(a => a.id)).toEqual(['pin', 'archive', 'settings']);
    expect(projectActions({...owner, pinnable: false, settings: false}).map(a => a.id)).toEqual(['rename', 'archive', 'delete']);
  });
});

describe('rename', () => {
  beforeEach(() => {resetCapabilities(); (call as jest.Mock).mockReset();});
  it('validates: empty, too long, unchanged; trims and collapses spaces', () => {
    expect(validateProjectName('   ')).toEqual({ok: false, problem: 'Название не может быть пустым'});
    expect(validateProjectName('x'.repeat(NAME_MAX + 1)).ok).toBe(false);
    expect(validateProjectName(' Новый  сайт ', 'Старый')).toEqual({ok: true, name: 'Новый сайт'});
    expect(validateProjectName('Сайт', ' Сайт ').ok).toBe(false);
  });
  it('sends projects.rename; a server without it is remembered as missing', async () => {
    (call as jest.Mock).mockResolvedValueOnce({id: 'p'});
    expect((await renameProject('p', 'Новое')).ok).toBe(true);
    expect(call).toHaveBeenCalledWith('projects.rename', {id: 'p', name: 'Новое'}, true);
    (call as jest.Mock).mockRejectedValueOnce(Object.assign(new Error('x'), {code: PROCEDURE_MISSING}));
    const result = await renameProject('p', 'Ещё');
    expect(result).toMatchObject({ok: false, missing: true});
    expect(serverHas('projects.rename')).toBe(false);
  });
});
