import {Keyboard} from 'react-native';
import {BACK_LAYERS, backDepth, dispatchBack, openLayers, registerBack, resetBack} from '../back';
import {BANNER_TEXT, avatarLabel, avatarSignal, connectionBanner} from '../shell-state';
import {EMPTY_UPDATE, type UpdateState} from '../update';
import {buildAgents, agentLine, type RunLike} from '../agents-working';
import {ALL_FILTERS, SEARCH_FROM, countsOf, effectiveFilter, groupTasks, rowLine, visibleFilters} from '../all-tasks';
import {WAITING_EXPANDED, WAITING_SHOWN, dateLine, taskRowLine, visibleWaiting} from '../home';
import {chatsBadge, waitingItems} from '../attention';
import {approvalsOf, isDecision, waitingCount} from '../waiting';
import type {ProjectOverview, ProjectTask} from '../projects';
import type {Reminder} from '../life';

const NOW = Date.parse('2026-11-20T12:00:00Z');
const task = (patch: Partial<ProjectTask>): ProjectTask => ({id: 't', projectId: 'p', taskChatId: 'c', status: 'running', provider: 'claude-code', model: null, title: 'Задача', ...patch});
const asking = (patch: Partial<ProjectTask> = {}) => task({status: 'needs_input', attention: {kind: 'needs_input', reason: 'ждёт ответа владельца', since: NOW - 60000, error: null, modelUnavailable: false}, ...patch});
const failed = (patch: Partial<ProjectTask> = {}) => task({status: 'failed', lastError: 'boom', attention: {kind: 'failed', reason: 'ошибка: boom', since: NOW - 60000, error: 'boom', modelUnavailable: false}, ...patch});
const project = (id: string, name: string, tasks: ProjectTask[]): ProjectOverview => ({id, name, path: '/p/' + id, projectChatId: 'pc-' + id, tasks});
const reminder = (id: string, at: number): Reminder => ({id, title: 'Напоминание ' + id, notes: '', dueAt: at, at, snoozedUntil: null, timeZone: null, rrule: null, status: 'open', completedAt: null, source: 'user', personId: null, projectId: null, chatId: null});

describe('the order of the system Back (A30)', () => {
  beforeEach(() => resetBack());
  it('names the layers from the innermost out: keyboard is handled first, then sheet, viewer, segment', () => {
    expect([...BACK_LAYERS]).toEqual(['keyboard', 'sheet', 'viewer', 'segment']);
    const log: string[] = [];
    registerBack('segment', () => {log.push('segment');});
    registerBack('viewer', () => {log.push('viewer');});
    registerBack('sheet', () => {log.push('sheet');});
    const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
    expect(dispatchBack(true)).toBe(true);
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(log).toEqual([]);
    expect(dispatchBack(false)).toBe(true); expect(log).toEqual(['sheet']);
    resetBack();
    registerBack('segment', () => {log.push('segment');});
    registerBack('viewer', () => {log.push('viewer');});
    dispatchBack(false); expect(log).toEqual(['sheet', 'viewer']);
    dispatchBack(false); expect(log).toEqual(['sheet', 'viewer', 'viewer']);
    dismiss.mockRestore();
  });
  it('a layer that declines (returns false) hands Back to the next one; nothing registered hands it on to the page and the tab', () => {
    const log: string[] = [];
    registerBack('sheet', () => {log.push('sheet'); return false;});
    registerBack('segment', () => {log.push('segment'); return true;});
    expect(dispatchBack(false)).toBe(true);
    expect(log).toEqual(['sheet', 'segment']);
    resetBack();
    expect(dispatchBack(false)).toBe(false);
  });
  it('the latest registration of a layer goes first and an unregistered one is gone', () => {
    const log: string[] = [];
    registerBack('sheet', () => {log.push('first');});
    const off = registerBack('sheet', () => {log.push('second');});
    dispatchBack(false); off(); dispatchBack(false);
    expect(log).toEqual(['second', 'first']);
    expect(backDepth()).toBe(1);
  });
  it('counts what is open, so the floating pill can step aside for a sheet', () => {
    expect(openLayers('sheet')).toBe(0);
    const off = registerBack('sheet', () => true);
    expect(openLayers('sheet')).toBe(1);
    off();
    expect(openLayers('sheet')).toBe(0);
  });
});

describe('the connection strip and the avatar dot (A30)', () => {
  const live = {phase: 'connected' as const, problem: null, busy: false, restoring: false};
  it('says nothing while the link is good; each trouble has its own words and a button with a word', () => {
    expect(connectionBanner(live)).toBeNull();
    expect(connectionBanner({...live, problem: 'NETWORK_UNCERTAIN'})).toEqual({kind: 'offline', text: BANNER_TEXT.offline, action: 'Повторить'});
    expect(connectionBanner({...live, offline: true})?.kind).toBe('offline');
    expect(connectionBanner({...live, problem: 'TUNNEL_CLOSED'})).toEqual({kind: 'server', text: BANNER_TEXT.server, action: 'Повторить'});
    expect(connectionBanner({...live, problem: 'UNAUTHORIZED'})?.kind).toBe('server');
    expect(BANNER_TEXT.offline).toBe('Нет связи — показаны сохранённые данные');
    expect(BANNER_TEXT.server).toBe('Сервер не отвечает — показаны сохранённые данные');
  });
  it('reconnecting is «Подключаемся…» without a button; a revoked phone is not a strip at all (the reconnect page takes over)', () => {
    expect(connectionBanner({...live, phase: 'connecting'})).toEqual({kind: 'connecting', text: 'Подключаемся…', action: null});
    expect(connectionBanner({...live, restoring: true})?.action).toBeNull();
    expect(connectionBanner({...live, phase: 'denied', problem: 'DEVICE_REVOKED_REMOVE_SSH_PUBLIC_KEY_WITH_OWNER'})).toBeNull();
  });
  const update = (patch: Partial<UpdateState>): UpdateState => ({...EMPTY_UPDATE, ...patch});
  const available = update({state: 'available', available: {version: '2.0.0-beta.49', build: 49, size: 1, publishedAt: null, notesRu: [], notesEn: []}});
  it('the dot: warning for a connection problem, accent for an update when there is none, nothing otherwise; a problem wins', () => {
    expect(avatarSignal(live, EMPTY_UPDATE)).toBeNull();
    expect(avatarSignal({...live, problem: 'TUNNEL_CLOSED'}, EMPTY_UPDATE)).toBe('warning');
    expect(avatarSignal(live, available)).toBe('accent');
    expect(avatarSignal({...live, problem: 'NETWORK_UNCERTAIN'}, available)).toBe('warning');
    expect(avatarSignal({...live, phase: 'connecting'}, EMPTY_UPDATE)).toBeNull();
    expect(avatarSignal({...live, problem: 'BUSY'}, EMPTY_UPDATE)).toBeNull();
  });
  it('the avatar tells a screen reader why the dot is there', () => {
    expect(avatarLabel(null)).toBe('Настройки');
    expect(avatarLabel('warning')).toMatch(/подключением/);
    expect(avatarLabel('accent')).toMatch(/обновление/);
  });
});

describe('«Агенты в работе · N» counts each thing once (A30)', () => {
  const projects = [
    project('p1', 'Сайт', [task({id: 'run', taskSubChatId: 'sub-run'}), asking({id: 'ask'}), task({id: 'q', status: 'queued'}), failed({id: 'bad'}), task({id: 'done', status: 'done'}), task({id: 'hid', status: 'running', dismissed: true})]),
    project('p2', 'Бюджет', [task({id: 'run2', projectId: 'p2', status: 'stalled'})]),
  ];
  it('running, queued, waiting and stuck tasks; never a failed, finished or hidden one', () => {
    const view = buildAgents({projects, now: NOW});
    expect(view.count).toBe(4);
    expect(view.groups.map(group => group.id)).toEqual(['waiting', 'project:p1', 'project:p2']);
  });
  it('the first group is «Ждут вас» (an answer is needed); only the ones that work or queue have «Остановить»', () => {
    const view = buildAgents({projects, now: NOW});
    expect(view.groups[0].title).toBe('Ждут вас');
    expect(view.groups[0].rows.map(row => [row.task?.id, row.waiting, row.stoppable])).toEqual([['ask', true, false]]);
    expect(view.groups[1].rows.every(row => row.stoppable)).toBe(true);
    expect(agentLine(asking(), NOW)).toBe('Ждёт ответа');
  });
  it('a task\'s own run is the task: the run list adds nothing for it, and the same run in two lists counts once', () => {
    const runs: RunLike[] = [{id: 'r1', subChatId: 'sub-run', status: 'running'}, {id: 'r2', subChatId: 'free-chat', status: 'running'}, {id: 'r3', subChatId: 'old', status: 'completed'}];
    const headless: RunLike[] = [{id: 'r2', subChatId: 'free-chat', status: 'running'}, {id: 'r4', subChatId: 'gora', status: 'running'}];
    const view = buildAgents({projects, runs, headless, now: NOW});
    expect(view.count).toBe(4 + 2);
    expect(view.groups[view.groups.length - 1].id).toBe('chats');
    expect(view.groups[view.groups.length - 1].rows.map(row => row.runId)).toEqual(['r2', 'r4']);
  });
  it('helpers of a project add to the number and to its group, once each; a helper of a task is not a second agent', () => {
    const helpers: RunLike[] = [{id: 'h1', projectId: 'p1', status: 'running'}, {id: 'h1', projectId: 'p1', status: 'running'}, {id: 'h2', projectId: 'p2', status: 'running'}, {id: 'h3', projectId: 'p1', subChatId: 'sub-run', status: 'running'}];
    const view = buildAgents({projects, helpers, now: NOW});
    expect(view.count).toBe(4 + 2);
    expect(view.groups.find(group => group.id === 'project:p1')?.helpers).toBe(1);
    expect(view.groups.find(group => group.id === 'project:p2')?.helpers).toBe(1);
  });
  it('nothing works: no groups and no number (the pill is not there)', () => {
    expect(buildAgents({projects: [project('p', 'P', [task({status: 'done'})])]}).count).toBe(0);
    expect(buildAgents({projects: []}).groups).toEqual([]);
  });
  it('a conversation run is named by the namer, «Беседа» without one', () => {
    const runs: RunLike[] = [{id: 'r1', subChatId: 'a', status: 'running'}, {id: 'r2', subChatId: 'b', status: 'running'}];
    const view = buildAgents({projects: [], runs, name: run => run.subChatId === 'a' ? {key: 'hub', title: 'Gora'} : null});
    expect(view.groups[0].rows.map(row => [row.title, row.chatKey])).toEqual([['Gora', 'hub'], ['Беседа', null]]);
  });
});

describe('Главная «Ждёт вас» (A01)', () => {
  const projects = [project('p1', 'Сайт', [asking({id: 'q1'}), asking({id: 'q2', attention: {kind: 'needs_input', reason: 'ждёт ответа владельца', since: NOW - 3600000, error: null, modelUnavailable: false}}), failed({id: 'f1'}), task({id: 'run'})])];
  const approval = {kind: 'approval' as const, id: 'ap', projectId: 'p1', projectName: 'Сайт', chatId: 'c1', chatName: 'Шапка', createdAt: NOW - 7200000};
  it('the urgent come first, the longest wait first; failures next; then the decisions row; then today\'s reminders', () => {
    const items = waitingItems({projects, approvals: [approval], decisions: 2, reminders: [reminder('late', NOW - 10800000), reminder('soon', NOW + 3600000)], now: NOW});
    expect(items.map(item => item.key)).toEqual(['reminder:late', 'approval:ap', 'task:q2', 'task:q1', 'task:f1', 'decisions', 'reminder:soon']);
  });
  it('an approval is its own row and does not count into the decisions number', () => {
    const list = {items: [approval, {kind: 'question' as const, id: 'n', projectId: 'p', projectName: 'P', chatId: 'c', chatName: 'C', what: '?', placeholder: '', where: '', createdAt: 1, blocks: 0}], blocked: 0};
    expect(waitingCount(list)).toBe(1);
    expect(approvalsOf(list).map(item => item.id)).toEqual(['ap']);
    expect(list.items.filter(isDecision)).toHaveLength(1);
    expect(approvalsOf(null)).toEqual([]);
  });
  it('the badge on Чаты: questions, stuck and failed tasks of two days, plus approvals; not the number of running agents', () => {
    expect(chatsBadge(projects, NOW)).toBe(3);
    expect(chatsBadge(projects, NOW, 2)).toBe(5);
    expect(chatsBadge(null, NOW, 1)).toBe(1);
    expect(chatsBadge(projects, NOW, -4)).toBe(3);
  });
  it('three rows, «Все N» opens up to eight, the rest is one line to «Все задачи»', () => {
    const many = Array.from({length: 11}, (_, index) => index);
    expect(visibleWaiting(many, false)).toEqual({rows: [0, 1, 2], more: 0});
    expect(visibleWaiting(many, true).rows).toHaveLength(WAITING_EXPANDED);
    expect(visibleWaiting(many, true).more).toBe(3);
    expect(visibleWaiting(many.slice(0, 5), true)).toEqual({rows: [0, 1, 2, 3, 4], more: 0});
    expect(WAITING_SHOWN).toBe(3);
  });
  it('the date line and the reason under a task row are words', () => {
    expect(dateLine(new Date(2026, 10, 20))).toBe('Пятница, 20 ноября');
    expect(taskRowLine(asking(), 'Сайт')).toBe('Сайт · Ждёт ответа владельца');
    expect(taskRowLine(task({}), 'Сайт')).toBe('Сайт');
  });
});

describe('A03 «Все задачи»', () => {
  const projects = [
    project('quiet', 'Тихий', [task({id: 'a', status: 'done', title: 'Готовая'})]),
    project('busy', 'Занятый', [task({id: 'b', status: 'running', title: 'Идёт'}), asking({id: 'c', title: 'Спрашивает'}), failed({id: 'd', title: 'Упала'}), task({id: 'e', status: 'cancelled', title: 'Отменена'}), task({id: 'h', status: 'done', dismissed: true})]),
  ];
  it('the chips: «Все» always; the others only while they have tasks (no «Отменено 0»)', () => {
    const counts = countsOf(projects);
    expect(counts).toMatchObject({all: 5, waiting: 1, running: 1, done: 1, failed: 1, cancelled: 1});
    expect(visibleFilters(counts).map(item => item.label)).toEqual(['Все', 'Ждут ответа', 'В работе', 'Готово', 'Ошибки', 'Отменено']);
    expect(visibleFilters(countsOf([projects[0]])).map(item => item.label)).toEqual(['Все', 'Готово']);
    expect(ALL_FILTERS.map(item => item.label)).toEqual(['Все', 'Ждут ответа', 'В работе', 'Готово', 'Ошибки', 'Отменено']);
  });
  it('a chip whose tasks are gone falls back to «Все»', () => {
    expect(effectiveFilter('failed', countsOf(projects))).toBe('failed');
    expect(effectiveFilter('failed', countsOf([projects[0]]))).toBe('all');
    expect(effectiveFilter('all', countsOf([]))).toBe('all');
  });
  it('grouped by project, the group that needs the owner first, the urgent task first inside; search narrows; hidden tasks are nowhere', () => {
    const groups = groupTasks(projects, 'all', '');
    expect(groups.map(group => group.project.id)).toEqual(['busy', 'quiet']);
    expect(groups[0].tasks.map(item => item.id)).toEqual(['c', 'b', 'd', 'e']);
    expect(groupTasks(projects, 'all', 'спрашив').flatMap(group => group.tasks.map(item => item.id))).toEqual(['c']);
    expect(groupTasks(projects, 'failed', '').map(group => group.project.id)).toEqual(['busy']);
    expect(groups.flatMap(group => group.tasks).some(item => item.id === 'h')).toBe(false);
  });
  it('the search appears from seven tasks and a row says the state in words', () => {
    expect(SEARCH_FROM).toBe(7);
    expect(rowLine(asking())).toMatch(/^Ждёт ответа/);
    expect(rowLine(failed())).toMatch(/^Ошибка/);
    expect(rowLine(task({status: 'running'}))).toMatch(/^В работе/);
  });
});
