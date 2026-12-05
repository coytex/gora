import {buildRecent, cachedProjectChat, canRetry, canStop, ensureProjectChat, forgetProjectChats, lastActivity, matchesFilter, primeProjectChats, reportSummary, sortTasks, taskCounts, taskNow, type ProjectOverview, type ProjectTask} from '../projects';

jest.mock('../../native', () => ({...jest.requireActual('../../native'), call: jest.fn()}));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const native = require('../../native') as {call: jest.Mock};

const NOW = Date.parse('2026-11-18T12:00:00Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60000).toISOString();
const task = (patch: Partial<ProjectTask>): ProjectTask => ({id: 't', projectId: 'p', taskChatId: 'c', status: 'running', provider: 'claude-code', model: null, title: 'Задача', ...patch});
const attention = (kind: 'failed' | 'stalled' | 'needs_input', reason: string) => ({kind, reason, since: 1, error: null, modelUnavailable: false});

const all = [
  task({id: 'run', status: 'running', execution: {lastActivityAt: ago(2)}}),
  task({id: 'wait', status: 'needs_input', attention: attention('needs_input', 'ждёт ответа владельца'), execution: {lastActivityAt: ago(10)}}),
  task({id: 'stuck', status: 'stalled', execution: {lastActivityAt: ago(95)}}),
  task({id: 'queue', status: 'queued'}),
  task({id: 'done', status: 'done', report: {summary: '  Сведено 42 операции.\n\nРасходы 118 400 ₽.  '}, updatedAt: ago(30)}),
  task({id: 'bad', status: 'failed', lastError: 'boom'}),
  task({id: 'off', status: 'cancelled'}),
  task({id: 'hid', status: 'done', dismissed: true}),
];

describe('task filters', () => {
  it('puts each task under its chip; hidden ones nowhere; stopped ones also under «Отменены»', () => {
    const ids = (filter: Parameters<typeof matchesFilter>[1]) => all.filter(item => matchesFilter(item, filter)).map(item => item.id);
    expect(ids('all')).toEqual(['run', 'wait', 'stuck', 'queue', 'done', 'bad', 'off']);
    expect(ids('cancelled')).toEqual(['off']);
    expect(ids('waiting')).toEqual(['wait', 'stuck']);
    expect(ids('running')).toEqual(['run', 'queue']);
    expect(ids('done')).toEqual(['done']);
    expect(ids('failed')).toEqual(['bad']);
    expect(taskCounts(all)).toEqual({all: 7, waiting: 2, running: 2, done: 1, failed: 1, cancelled: 1});
  });
  it('a failed task with a stale running status is an error, not work', () => {
    const odd = task({status: 'running', attention: attention('failed', 'ошибка: модель недоступна')});
    expect(matchesFilter(odd, 'failed')).toBe(true);
    expect(matchesFilter(odd, 'running')).toBe(false);
    expect(canRetry(odd)).toBe(true);
    expect(canStop(odd)).toBe(false);
  });
  it('only working or waiting tasks can be stopped', () => {
    expect(all.filter(canStop).map(item => item.id)).toEqual(['run', 'wait', 'stuck', 'queue']);
    expect(all.filter(canRetry).map(item => item.id)).toEqual(['bad']);
  });
});

describe('task ordering and lines', () => {
  it('sorts the owner-first groups, freshest first inside a group', () => {
    const two = [task({id: 'a', status: 'running', execution: {lastActivityAt: ago(30)}}), task({id: 'b', status: 'running', execution: {lastActivityAt: ago(1)}}), task({id: 'w', status: 'needs_input'})];
    expect(sortTasks(two).map(item => item.id)).toEqual(['w', 'b', 'a']);
  });
  it('last activity falls back to the update, then creation time', () => {
    expect(lastActivity(task({execution: {lastActivityAt: ago(5)}, updatedAt: ago(50)}))).toBe(NOW - 5 * 60000);
    expect(lastActivity(task({updatedAt: ago(50), createdAt: ago(90)}))).toBe(NOW - 50 * 60000);
    expect(lastActivity(task({createdAt: ago(90)}))).toBe(NOW - 90 * 60000);
    expect(lastActivity(task({}))).toBeNull();
  });
  it('the result summary is collapsed to one line; a plain-string report works too', () => {
    expect(reportSummary(all[4])).toBe('Сведено 42 операции. Расходы 118 400 ₽.');
    expect(reportSummary(task({report: 'Готово.'}))).toBe('Готово.');
    expect(reportSummary(task({report: {summary: '   '}}))).toBeNull();
  });
  it('«now»: the owner reason first, then the current step, never the goal', () => {
    expect(taskNow(all[1])).toBe('Ждёт ответа владельца');
    expect(taskNow(all[5])).toBe('Ошибка: boom');
    expect(taskNow(task({execution: {currentStep: 'Запускает тесты'}, brief: {goal: 'Цель'}}))).toBe('Запускает тесты');
    expect(taskNow(task({status: 'running', brief: {goal: 'Починить   сборку'}}))).toBeNull();
    expect(taskNow(task({status: 'queued'}))).toBe('Ждёт очереди');
    expect(taskNow(all[4])).toBeNull();
  });
  // JSON as the server code produces it (execution-view.ts newestToolStep): `currentStep` / `lastStep` sit at the TOP of the task, not in `execution`.
  it('«now» from the server step objects: label, else the tool name in Russian; current beats last', () => {
    const live = JSON.parse('{"id":"t","projectId":"p","taskChatId":"c","status":"running","provider":"claude-code","model":null,"title":"Т","execution":{"activeRunIds":["r1"]},"currentStep":{"tool":"Bash","label":"npm test","at":202000},"lastStep":{"tool":"Bash","label":"npm test","at":202000}}') as ProjectTask;
    expect(taskNow(live)).toBe('npm test');
    expect(taskNow({...live, currentStep: {tool: 'Read', label: null, at: 1}})).toBe('Чтение файла');
    expect(taskNow({...live, currentStep: null, lastStep: {tool: 'Grep', label: 'TODO', at: 1}})).toBe('TODO');
    expect(taskNow({...live, currentStep: null, lastStep: {tool: 'mcp__gora__send_file', label: null, at: 1}})).toBe('Отправка файла');
    expect(taskNow({...live, currentStep: null, lastStep: null})).toBeNull();
    expect(taskNow({...live, status: 'done', currentStep: null, lastStep: {tool: 'Bash', label: 'x', at: 1}})).toBeNull();
    expect(taskNow({...live, currentStep: {tool: 'Bash', label: 'a'.repeat(300), at: 1}})?.length).toBe(120);
  });
});

describe('the project chat cache', () => {
  beforeEach(() => {forgetProjectChats(); native.call.mockReset();});
  const project = (id: string, chat: string | null): ProjectOverview => ({id, name: id, path: '/' + id, projectChatId: chat, tasks: []});
  it('the overview primes it, so opening needs no ensure call once the sub-chat is known', async () => {
    primeProjectChats([project('a', 'chat-a'), project('b', null)]);
    expect(cachedProjectChat('a')).toEqual({chatId: 'chat-a', subChatId: null});
    expect(cachedProjectChat('b')).toBeNull();
    native.call.mockResolvedValue({chatId: 'chat-a', subChatId: 'sub-a', created: false});
    expect(await ensureProjectChat('a')).toEqual({chatId: 'chat-a', subChatId: 'sub-a'});
    expect(native.call).toHaveBeenCalledTimes(1);
    expect(await ensureProjectChat('a')).toEqual({chatId: 'chat-a', subChatId: 'sub-a'});
    expect(native.call).toHaveBeenCalledTimes(1);
    primeProjectChats([project('a', 'chat-a')]); // a refreshed overview keeps what ensure learnt
    expect(cachedProjectChat('a')?.subChatId).toBe('sub-a');
    primeProjectChats([project('a', 'chat-new')]);
    expect(cachedProjectChat('a')).toEqual({chatId: 'chat-new', subChatId: null});
  });
  it('a project without a chat creates it through ensure; force asks again', async () => {
    native.call.mockResolvedValue({chatId: 'c1', subChatId: 's1', created: true});
    await ensureProjectChat('b');
    await ensureProjectChat('b', true);
    expect(native.call).toHaveBeenCalledTimes(2);
    expect(native.call).toHaveBeenCalledWith('projectOrchestrator.ensure', {projectId: 'b'}, true);
  });
});

describe('the chat list', () => {
  const chats = [
    {id: 'hub', name: 'Gora', projectId: '', kind: 'hub', updatedAt: ago(1)},
    {id: 'pc', name: 'Проект', projectId: 'p', kind: 'project', updatedAt: ago(300)},
    {id: 'tc1', name: 'Старая запись', projectId: 'p', kind: 'task', updatedAt: ago(600)},
    {id: 'ws', name: 'Заметки', projectId: 'p', kind: 'workspace', updatedAt: ago(100)},
    {id: 'tc2', name: 'Остановлена', projectId: 'p', kind: 'task', updatedAt: ago(200)},
  ];
  const overview: ProjectOverview[] = [{id: 'p', name: 'Проект', path: '/p', projectChatId: 'pc', tasks: [task({id: 't1', taskChatId: 'tc1', execution: {lastActivityAt: ago(2)}}), task({id: 't2', taskChatId: 'tc2', status: 'cancelled', updatedAt: ago(500)})]}];
  it('one list by activity: the hub is left out, a task chat takes its task\'s fresher time and status', () => {
    const recent = buildRecent(chats, overview);
    expect(recent.map(item => item.chat.id)).toEqual(['tc1', 'ws', 'tc2', 'pc']);
    expect(recent[0].task?.id).toBe('t1');
    expect(recent.find(item => item.chat.id === 'ws')?.task).toBeNull();
  });
});
