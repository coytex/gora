import React from 'react';
import renderer, {act} from 'react-test-renderer';
import type {ProjectTask} from '../../../gora/projects';

const mockToast = {show: jest.fn()};
const mockPush = jest.fn(), mockPop = jest.fn();
let mockData: Record<string, unknown> = {};
const mockCall = jest.fn();
const mockApprove = jest.fn();
jest.mock('../../../api', () => ({
  invalidate: jest.fn(), useInvalidation: jest.fn(),
  useResource: (path: string | null) => {
    const name = path ? path.split('?')[0] : '';
    return {data: name && name in mockData ? mockData[name] : null, error: '', loading: false, refreshing: false, stale: false, status: 0, code: '', forbidden: null, reload: jest.fn().mockResolvedValue(undefined), setData: jest.fn()};
  },
}));
jest.mock('../../../native', () => ({...jest.requireActual('../../../native'), call: (...args: unknown[]) => mockCall(...args), Native: {copyText: jest.fn()}}));
jest.mock('../../../nav', () => ({useNav: () => ({push: mockPush, pop: mockPop}), useScreenActive: () => true}));
jest.mock('../../../tabs', () => ({...jest.requireActual('../../../tabs'), useTabs: () => ({openProfile: jest.fn()})}));
jest.mock('../../../components/Toast', () => ({...jest.requireActual('../../../components/Toast'), useToast: () => mockToast}));
jest.mock('../../chat/ChatScreens', () => ({TaskChatScreen: () => null, ChatScreen: () => null}));
jest.mock('../../settings/ModelsScreen', () => ({ModelPickerScreen: () => null}));
jest.mock('../../../components/AiMarkdown', () => ({AiMarkdown: ({text}: {text: string}) => {const {Text: T} = jest.requireActual('react-native'); return <T>{text}</T>;}}));
jest.mock('../../../components/ResultCard', () => ({ResultCard: ({item}: {item: {chatName: string}}) => {const {Text: T} = jest.requireActual('react-native'); return <T>{`карточка ${item.chatName}`}</T>;}}));
jest.mock('../../../gora/plan-actions', () => ({approvePlan: (...args: unknown[]) => mockApprove(...args), changePlan: jest.fn()}));
jest.mock('../../../gora/waiting', () => ({...jest.requireActual('../../../gora/waiting'), useWaitingEvents: () => false, waitingApi: {hideResults: jest.fn(), unhideResults: jest.fn(), probeUnhide: jest.fn().mockResolvedValue(true), reopen: jest.fn()}}));

import {TasksPane, TASKS_EMPTY, doneShown} from '../TasksPane';
import {McpSheet, MCP_EMPTY, MCP_MISSING} from '../McpSheet';
import {PassportScreen, STUB_NOTE} from '../PassportScreen';
import {ProjectSettings} from '../ProjectSettings';
import {GoalScreen} from '../GoalScreen';
import {PlanScreen, PLAN_BUILT_TOAST} from '../PlanScreen';
import {ResultsScreen} from '../ResultsScreen';
import {BackgroundSheet, GONE_TEXT} from '../BackgroundSheet';
import {taskGroups} from '../../../gora/attention';
import {PRESET_AREAS, resetAccess, setRole} from '../../../gora/device-access';
import {ROLE_WRITE_DENIED} from '../../../components/NoAccess';
import type {BackgroundRun, McpServerRow} from '../../../gora/contracts';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); resetAccess(); mockData = {};});
beforeEach(() => {mockToast.show.mockReset(); mockPush.mockReset(); mockPop.mockReset(); mockCall.mockReset(); mockApprove.mockReset(); mockCall.mockResolvedValue(null);});
const render = async (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; await act(async () => {tree = renderer.create(element); mounted.push(tree);}); await act(async () => {await Promise.resolve();}); return tree;};
const flat = (node: unknown): string => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(flat).join('') : node && typeof node === 'object' && 'props' in node ? flat((node as {props: {children?: unknown}}).props.children) : '';
/** The text of every Text on screen (a nested Text, like the count of a section, is part of its parent's text and listed on its own too). */
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => flat(node.props.children));
const head = (all: string[], word: string) => all.some(text => text.startsWith(word));
const button = (tree: renderer.ReactTestRenderer, label: string) => tree.root.findAll(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === label && typeof node.props.onPress === 'function')[0];
const task = (patch: Partial<ProjectTask>): ProjectTask => ({id: 't1', projectId: 'p1', taskChatId: 'tc1', status: 'running', provider: 'claude-code', model: null, title: 'Собрать превью', ...patch} as ProjectTask);
const NOW = Date.now();
const run = (patch: Partial<BackgroundRun>): BackgroundRun => ({runId: 'r1', chatId: 'c', provider: 'claude-code', agentName: 'Проверяющий', title: 'Проверка', status: 'running', statusReason: null, startedAt: NOW - 120000, finishedAt: null, currentTool: null, outputTail: null, ...patch});

describe('B03 «Задачи»', () => {
  const pane = (tasks: ProjectTask[], patch: Partial<React.ComponentProps<typeof TasksPane>> = {}) => render(<TasksPane projectId="p1" groups={taskGroups(tasks)} background={[]} queue={{}} loading={false} error="" refreshing={false} onReload={jest.fn()} onOpen={jest.fn()} onOpenBackground={jest.fn()} onChanged={jest.fn()} onOpenChat={jest.fn()} canAct topSignal={0} {...patch}/>);
  const waiting = task({id: 't2', taskChatId: 'tc2', status: 'needs_input', title: 'Вопрос', attention: {kind: 'needs_input', reason: 'ждёт ответа', since: 1, error: null, modelUnavailable: false}});
  it('the groups are Ждут вас, Работают and Готово with their counts; «Остановить» is a visible word on every working row, not on a waiting one', async () => {
    const tree = await pane([waiting, task({}), task({id: 't3', taskChatId: 'tc3', status: 'queued', title: 'В очереди'}), task({id: 't4', taskChatId: 'tc4', status: 'done', title: 'Готовая'})]);
    const all = texts(tree);
    expect(['Ждут тебя', 'Работают', 'Готово'].map(word => head(all, word))).toEqual([true, true, true]);
    expect(head(all, 'Фоновые')).toBe(false);
    expect(button(tree, 'Остановить: Собрать превью')).toBeTruthy();
    expect(button(tree, 'Остановить: В очереди')).toBeTruthy();
    expect(button(tree, 'Остановить: Вопрос')).toBeUndefined();
  });
  it('«Остановить» works at once, without a dialog, and says so', async () => {
    const tree = await pane([task({})]);
    await act(async () => {button(tree, 'Остановить: Собрать превью').props.onPress();});
    expect(mockCall).toHaveBeenCalledWith('projectOrchestrator.cancelTask', {taskId: 't1'}, true);
    expect(mockToast.show).toHaveBeenCalledWith('Задача остановлена');
  });
  it('a phone that only reads sees the word dimmed and gets the calm refusal, no call', async () => {
    const tree = await pane([task({})], {canAct: false});
    await act(async () => {button(tree, 'Остановить: Собрать превью').props.onPress();});
    expect(mockCall).not.toHaveBeenCalled();
    expect(mockToast.show).toHaveBeenCalledWith(ROLE_WRITE_DENIED, 'error');
  });
  it('«Фоновые» appears only when something runs in the background, with its word for the kind', async () => {
    const tree = await pane([task({})], {background: [run({}), run({runId: 'r2', kind: 'shell', command: 'npm run dev', agentName: null, startedAt: NOW - 240000})]});
    expect(head(texts(tree), 'Фоновые')).toBe(true);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Проверяющий', 'npm run dev', 'Подагент · Claude · 2 мин', 'Оболочка · 4 мин']));
  });
  it('the queue line comes from queueInfo, not from the server sentence', async () => {
    const tree = await pane([task({id: 't3', taskChatId: 'tc3', status: 'queued', title: 'Вторая'})], {queue: {t3: {position: 2, reason: 'a slot is free', blockedBy: [], projectRunning: 1, projectLimit: 1, engine: null}}});
    expect(texts(tree)).toContain('В очереди · 2-я');
  });
  it('an empty project says what a task is and offers the chat', async () => {
    const onOpenChat = jest.fn();
    const tree = await pane([], {onOpenChat});
    expect(texts(tree)).toEqual(expect.arrayContaining([TASKS_EMPTY.title, TASKS_EMPTY.text]));
    act(() => {button(tree, 'Открыть чат').props.onPress();});
    expect(onOpenChat).toHaveBeenCalled();
  });
  it('«Готово» shows five rows, then thirty more at a time, then «Свернуть»', async () => {
    expect([doneShown(7, 0), doneShown(100, 0), doneShown(100, 1), doneShown(20, 1)]).toEqual([5, 5, 35, 20]);
    const done = Array.from({length: 7}, (_, index) => task({id: 'd' + index, taskChatId: 'dc' + index, status: 'done', title: 'Дело ' + index, updatedAt: 1000 - index}));
    const tree = await pane(done);
    expect(texts(tree).filter(text => text.startsWith('Дело '))).toHaveLength(5);
    await act(async () => {button(tree, 'Показать ещё 2').props.onPress();});
    expect(texts(tree).filter(text => text.startsWith('Дело '))).toHaveLength(7);
    expect(texts(tree)).toContain('Свернуть');
  });
  it('a load error with data on screen is one thin line with «Повторить»; with nothing to show it is the state of the page', async () => {
    const withData = await pane([task({})], {error: 'Нет связи'});
    expect(texts(withData)).toContain('Не удалось обновить');
    const empty = await pane([], {error: 'Нет связи'});
    expect(texts(empty)).toContain('Не удалось загрузить задачи');
  });
});

describe('B04 the sheet of a background run', () => {
  const sheet = (current: BackgroundRun | null, runValue: BackgroundRun = run({})) => render(<BackgroundSheet run={runValue} current={current} onClose={jest.fn()} canAct onChanged={jest.fn()}/>);
  it('a live subagent has «Остановить» (subagents.cancel); an ended run has none; a run the list lost says the server was restarted', async () => {
    const live = await sheet(run({}));
    await act(async () => {button(live, 'Остановить').props.onPress();});
    expect(mockCall).toHaveBeenCalledWith('subagents.cancel', {runId: 'r1'}, true);
    const ended = await sheet(run({status: 'succeeded', finishedAt: NOW}));
    expect(button(ended, 'Остановить')).toBeUndefined();
    const gone = await sheet(null);
    expect(texts(gone)).toContain(GONE_TEXT);
    expect(button(gone, 'Остановить')).toBeUndefined();
  });
  it('a shell is stopped with its task id; the tail of the output only when the server sent it', async () => {
    const shell = run({kind: 'shell', taskId: 'bg9', command: 'npm run dev', outputTail: 'ready in 300 ms', agentName: null});
    const tree = await sheet(shell, shell);
    expect(texts(tree)).toEqual(expect.arrayContaining(['npm run dev', 'ready in 300 ms']));
    await act(async () => {button(tree, 'Остановить').props.onPress();});
    expect(mockCall).toHaveBeenCalledWith('runs.stopBackgroundTask', {runId: 'r1', taskId: 'bg9'}, true);
    const quiet = await sheet(run({kind: 'shell', taskId: 'bg9', command: 'ls', agentName: null}));
    expect(texts(quiet).join('|')).not.toMatch(/ready in/u);
  });
});

describe('B20 «MCP этого проекта»', () => {
  const server = (patch: Partial<McpServerRow>): McpServerRow => ({transport: 'stdio', ref: {engine: 'claude', origin: '__global__', name: 'blender'}, source: 'global', status: 'connected', toolsCount: 12, ...patch});
  const sheet = (mcp: React.ComponentProps<typeof McpSheet>['mcp'], patch: Partial<React.ComponentProps<typeof McpSheet>> = {}) => render(<McpSheet visible onClose={jest.fn()} mcp={mcp} onRetry={jest.fn()} onOpenServer={jest.fn()} onLogin={jest.fn()} onAll={jest.fn()} canLogin {...patch}/>);
  it('lists servers by the configuration («по настройкам»), with tools and whose they are, «Войти» for the one that needs it', async () => {
    const onLogin = jest.fn(), onOpenServer = jest.fn(), onAll = jest.fn();
    const tree = await sheet({state: 'ok', overview: {servers: [server({}), server({ref: {engine: 'claude', origin: '/p', name: 'db'}, source: 'project', status: 'needs-auth'})]}}, {onLogin, onOpenServer, onAll});
    const all = texts(tree);
    expect(all).toEqual(expect.arrayContaining(['MCP этого проекта', '2 сервера · 1 требует входа · по настройкам', 'blender', '12 инструментов · общий', 'db', 'Нужен вход', 'Этого проекта', 'Общие']));
    act(() => {button(tree, 'Войти: db').props.onPress();});
    expect(onLogin).toHaveBeenCalled();
    act(() => {button(tree, 'blender. 12 инструментов · общий').props.onPress();});
    expect(onOpenServer).toHaveBeenCalled();
    act(() => {button(tree, 'Все серверы MCP').props.onPress();});
    expect(onAll).toHaveBeenCalled();
    expect(all).not.toContain('Добавить сервер');
  });
  it('groups are shown only when there is more than one', async () => {
    const tree = await sheet({state: 'ok', overview: {servers: [server({}), server({ref: {engine: 'claude', origin: '__global__', name: 'b'}})]}});
    expect(texts(tree)).not.toContain('Общие');
  });
  it('a viewer sees the list and «Войти» is disabled', async () => {
    const tree = await sheet({state: 'ok', overview: {servers: [server({status: 'needs-auth'})]}}, {canLogin: false});
    expect(tree.root.findAll(node => node.props.accessibilityLabel === 'Войти: blender' && node.props.accessibilityState?.disabled === true).length).toBeGreaterThan(0);
  });
  it('empty, a server without S1, and an error each say so calmly; «Все серверы MCP» stays for the first two', async () => {
    expect(texts(await sheet({state: 'ok', overview: {servers: []}}))).toContain(MCP_EMPTY);
    const missing = await sheet({state: 'missing'});
    expect(texts(missing)).toContain(MCP_MISSING);
    expect(button(missing, 'Все серверы MCP')).toBeTruthy();
    const failed = await sheet({state: 'error', code: 'RPC_ERROR'});
    expect(texts(failed)).toContain('Не удалось загрузить список MCP');
    expect(button(failed, 'Повторить')).toBeTruthy();
  });
});

describe('B25 «Паспорт проекта»', () => {
  it('draws the fields the server sends, by its schema; the phone names none of them', async () => {
    mockData = {'passport.get': {schema: {fields: [{key: 'x1', label: 'Первое поле'}, {key: 'x2', label: 'Второе поле'}]}, x1: 'значение', x2: '', updatedAt: 3}, 'results.list': {cards: [], live: [], questions: []}};
    const tree = await render(<PassportScreen projectId="p1" name="Сайт"/>);
    const all = texts(tree);
    expect(all).toEqual(expect.arrayContaining(['Паспорт проекта', 'Первое поле', 'значение', 'Второе поле', 'Не указано']));
    expect(all).not.toContain('Вопросы агента');
  });
  it('a question of an agent: «Ответить» waits for text, «Подставить заглушку» says what the agent will write', async () => {
    const need = {id: 'n1', chatId: 'c', chatName: 'Шапка', what: 'Нужен телефон для подвала', placeholder: '[телефон подвала]', where: 'страница «Контакты»', createdAt: 1};
    mockData = {'passport.get': {a: ''}, 'results.list': {cards: [], live: [], questions: [need]}};
    mockCall.mockResolvedValue({ok: true});
    const tree = await render(<PassportScreen projectId="p1" name="Сайт"/>);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Нужен телефон для подвала', 'страница «Контакты»', STUB_NOTE(need)]));
    expect(button(tree, 'Ответить').props.accessibilityState.disabled).toBe(true);
    await act(async () => {tree.root.findAll(node => node.props.accessibilityLabel === 'Ваш ответ' && typeof node.props.onChangeText === 'function')[0].props.onChangeText('+7 000 000-00-00');});
    await act(async () => {button(tree, 'Ответить').props.onPress();});
    expect(mockCall).toHaveBeenCalledWith('passport.answerNeed', {needId: 'n1', value: '+7 000 000-00-00'}, true);
    expect(texts(tree).join('|')).not.toMatch(/заглушк[аи]\b(?!.)/u);
  });
  it('a phone that only reads sees the values and a locked line', async () => {
    setRole({preset: 'viewer', areas: PRESET_AREAS.viewer});
    mockData = {'passport.get': {a: 'x'}, 'results.list': {cards: [], live: [], questions: []}};
    expect(texts(await render(<PassportScreen projectId="p1" name="Сайт"/>))).toContain('Этот телефон только читает');
  });
});

describe('B27 «Настройки проекта»', () => {
  const rowData = () => {mockData = {'projects.get': {id: 'p1', name: 'Сайт', path: '/srv/p1', gitRemoteUrl: 'https://git.invalid/site.git'}, 'projects.missingPaths': {ids: []}, 'skills.list': [1, 2], 'commands.list': [1], 'agents.list': []};};
  it('name, folder, repository, engine, the project\'s skills and agents, and «Удалить проект» at the very end', async () => {
    rowData();
    const tree = await render(<ProjectSettings projectId="p1" name="Сайт" chatId="pc" engine="Claude · Opus" tasksCount={4}/>);
    const all = texts(tree);
    expect(all).toEqual(expect.arrayContaining(['Название', 'Сайт', 'Папка на сервере', '/srv/p1', 'Репозиторий', 'https://git.invalid/site.git', 'Движок проекта', 'Claude · Opus', 'Навыки и команды', '3', 'Агенты', 'Нет', 'Удалить проект']));
    expect(all).not.toContain('Параллельных задач');
    expect(all.filter(text => text.startsWith('MCP'))).toHaveLength(0);
    expect(all[all.length - 1]).toBe('Удалить проект');
  });
  it('the switch «Архивировать завершённые чаты через N дней» follows kanban.autoArchive, saves through setAutoArchive and is hidden on an older server', async () => {
    rowData();
    mockCall.mockImplementation(async (procedure: string, input: {days?: number | null}) => procedure === 'kanban.autoArchive' ? {days: 7, last: null, upcoming: null, active: true} : procedure === 'kanban.setAutoArchive' ? {days: input.days} : null);
    const tree = await render(<ProjectSettings projectId="p1" name="Сайт"/>);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Архивировать завершённые чаты через 7 дней', 'Через сколько дней', '7 дней']));
    const toggle = tree.root.findAll(node => node.props.accessibilityLabel === 'Архивировать завершённые чаты через 7 дней' && typeof node.props.onValueChange === 'function')[0];
    await act(async () => {toggle.props.onValueChange(false);});
    expect(mockCall).toHaveBeenCalledWith('kanban.setAutoArchive', {days: null}, true);
    expect(texts(tree)).toContain('Архивировать завершённые чаты');
    expect(texts(tree)).not.toContain('Через сколько дней');
    mockCall.mockReset(); mockCall.mockRejectedValue({code: 'PROCEDURE_MISSING'});
    expect(texts(await render(<ProjectSettings projectId="p1" name="Сайт"/>)).filter(text => text.startsWith('Архивировать'))).toHaveLength(0);
  });
  it('a missing folder is a red line; the repository can be «Не подключён»', async () => {
    mockData = {'projects.get': {id: 'p1', name: 'Сайт', path: '/srv/p1'}, 'projects.missingPaths': {ids: ['p1']}};
    const all = texts(await render(<ProjectSettings projectId="p1" name="Сайт"/>));
    expect(all).toEqual(expect.arrayContaining(['Папки нет на сервере', 'Не подключён']));
  });
  it('deleting asks with the plan of the server and the verb on the button; then it deletes the project and keeps the folder, and the screen closes', async () => {
    rowData();
    mockCall.mockImplementation(async (procedure: string) => procedure === 'projects.deletePlan' ? [{id: 'p1', name: 'Сайт', path: '/srv/p1', folder: {state: 'trash', path: '/srv/p1', drivePath: '/d'}, worktrees: [], busy: {tasks: [], chats: []}}] : null);
    const tree = await render(<ProjectSettings projectId="p1" name="Сайт" chatId="pc" tasksCount={4}/>);
    await act(async () => {button(tree, 'Удалить проект').props.onPress();});
    expect(texts(tree)).toEqual(expect.arrayContaining(['Удалить проект «Сайт»?', 'Будут удалены беседы и задачи проекта: 4. Папка на сервере останется.']));
    await act(async () => {tree.root.findAll(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === 'Удалить проект' && typeof node.props.onPress === 'function').pop()!.props.onPress();});
    expect(mockCall).toHaveBeenCalledWith('projects.delete', {id: 'p1', deleteFolders: false}, true);
    expect(mockToast.show).toHaveBeenCalledWith('Проект удалён', 'success');
    expect(mockPop).toHaveBeenCalledTimes(2);
  });
  it('a project that has running tasks is not deleted: the sheet says which ones', async () => {
    rowData();
    mockCall.mockImplementation(async (procedure: string) => procedure === 'projects.deletePlan' ? [{id: 'p1', name: 'Сайт', path: '/srv/p1', folder: {state: 'trash', path: '/srv/p1', drivePath: '/d'}, worktrees: [], busy: {tasks: ['Шапка'], chats: []}}] : null);
    const tree = await render(<ProjectSettings projectId="p1" name="Сайт"/>);
    await act(async () => {button(tree, 'Удалить проект').props.onPress();});
    expect(mockToast.show).toHaveBeenCalledWith('Сейчас работают: «Шапка». Остановите их и повторите.', 'info');
    expect(mockCall.mock.calls.map(item => item[0])).not.toContain('projects.delete');
  });
  it('a phone that only reads changes nothing: «Удалить проект» and the name are not pressable', async () => {
    setRole({preset: 'viewer', areas: PRESET_AREAS.viewer});
    rowData();
    const tree = await render(<ProjectSettings projectId="p1" name="Сайт" chatId="pc"/>);
    expect(button(tree, 'Удалить проект').props.accessibilityState.disabled).toBe(true);
    expect(button(tree, 'Название: Сайт')).toBeUndefined();
    expect(texts(tree)).toContain(ROLE_WRITE_DENIED);
  });
});

describe('B26 «Цель проекта»', () => {
  const board = (patch: object) => ({goal: 'Довести до релиза', phase: 'ready', chatId: 'pc', questions: [], answered: true, items: [{id: 'i1', title: 'Шапка', why: 'Не видна на телефоне', state: 'you', chatId: 'c1', chatName: 'Шапка', cardId: null, waitsFor: [], problem: false}, {id: 'i2', title: 'Футер', why: '', state: 'waiting', chatId: null, chatName: '', cardId: null, waitsFor: ['Шапка'], problem: false}], total: 2, done: 0, needYou: 1, working: 0, startable: 1, ...patch});
  it('not set: a field «Какая цель?» and «Начать», which waits for text and starts the goal', async () => {
    mockData = {'goalBoard.get': board({phase: 'none', items: [], total: 0, startable: 0})};
    const tree = await render(<GoalScreen projectId="p1" name="Сайт"/>);
    expect(texts(tree)).toContain('Какая цель?');
    expect(button(tree, 'Начать').props.accessibilityState.disabled).toBe(true);
    await act(async () => {tree.root.findAll(node => node.props.accessibilityLabel === 'Какая цель?' && typeof node.props.onChangeText === 'function')[0].props.onChangeText('Выпустить сайт');});
    await act(async () => {button(tree, 'Начать').props.onPress();});
    expect(mockCall).toHaveBeenCalledWith('goalBoard.start', {projectId: 'p1', goal: 'Выпустить сайт'}, true);
  });
  it('inspecting: one line and a way to the chat', async () => {
    mockData = {'goalBoard.get': board({phase: 'inspecting', items: []})};
    const onOpenChat = jest.fn();
    const tree = await render(<GoalScreen projectId="p1" name="Сайт" onOpenChat={onOpenChat}/>);
    expect(texts(tree)).toContain('Агент осматривает проект…');
    act(() => {button(tree, 'Открыть чат').props.onPress();});
    expect(onOpenChat).toHaveBeenCalled();
  });
  it('ready: the goal, «Изменить цель», the items with state words and dependencies, the summary and «Запустить всё» / «Проверить ещё раз»', async () => {
    mockData = {'goalBoard.get': board({})};
    const tree = await render(<GoalScreen projectId="p1" name="Сайт"/>);
    const all = texts(tree);
    expect(all).toEqual(expect.arrayContaining(['Довести до релиза', 'Шапка', 'Ждёт тебя\nНе видна на телефоне', 'Футер', 'Ждёт запуска · после «Шапка»', '0 из 2 · 1 ждёт тебя']));
    expect(button(tree, 'Изменить цель')).toBeTruthy();
    await act(async () => {button(tree, 'Запустить всё').props.onPress();});
    expect(mockCall).toHaveBeenCalledWith('goalBoard.launch', {projectId: 'p1'}, true);
    await act(async () => {button(tree, 'Проверить ещё раз').props.onPress();});
    expect(mockCall).toHaveBeenCalledWith('goalBoard.recheck', {projectId: 'p1'}, true);
  });
  it('a question that is not answered has a field; «Сохранить ответы» sends only the filled ones', async () => {
    mockData = {'goalBoard.get': board({answered: false, questions: [{id: 'q1', label: 'Какой домен?', hint: 'без http', field: null, answer: ''}, {id: 'q2', label: 'Есть ли логотип?', hint: '', field: null, answer: ''}]})};
    const tree = await render(<GoalScreen projectId="p1" name="Сайт"/>);
    await act(async () => {tree.root.findAll(node => node.props.accessibilityLabel === 'Какой домен?' && typeof node.props.onChangeText === 'function')[0].props.onChangeText('site.invalid');});
    await act(async () => {button(tree, 'Сохранить ответы').props.onPress();});
    expect(mockCall).toHaveBeenCalledWith('goalBoard.answer', {projectId: 'p1', answers: {q1: 'site.invalid'}}, true);
  });
  it('changing the goal of a board with items asks first: the board will be cleared', async () => {
    mockData = {'goalBoard.get': board({})};
    const tree = await render(<GoalScreen projectId="p1" name="Сайт"/>);
    act(() => {button(tree, 'Изменить цель').props.onPress();});
    await act(async () => {button(tree, 'Начать заново').props.onPress();});
    expect(texts(tree)).toEqual(expect.arrayContaining(['Начать заново?', 'Доска дел будет очищена.']));
    expect(mockCall.mock.calls.map(item => item[0])).not.toContain('goalBoard.start');
  });
  it('a viewer reads the board; every button is disabled', async () => {
    setRole({preset: 'viewer', areas: PRESET_AREAS.viewer});
    mockData = {'goalBoard.get': board({})};
    const tree = await render(<GoalScreen projectId="p1" name="Сайт"/>);
    expect(button(tree, 'Запустить всё').props.accessibilityState.disabled).toBe(true);
    expect(button(tree, 'Изменить цель')).toBeUndefined();
  });
});

describe('B19 «План»', () => {
  const planChat = (answered = false) => ({messages: [{role: 'assistant', parts: [{type: 'tool-ExitPlanMode', input: {plan: '# План сборки\n\n- шаг 1'}, output: {}}]}, ...(answered ? [{role: 'user', parts: []}] : [])]});
  it('shows the plan whole with «Собрать по плану» and «Изменить»; building approves it, closes the page and says so', async () => {
    mockData = {'chats.getSubChatMessagesPage': planChat()};
    const onBuilt = jest.fn();
    const tree = await render(<PlanScreen projectId="p1" name="Сайт" chatId="pc" subChatId="sub" onBuilt={onBuilt}/>);
    expect(texts(tree)).toContain('# План сборки\n\n- шаг 1');
    await act(async () => {button(tree, 'Собрать по плану').props.onPress();});
    expect(mockApprove).toHaveBeenCalledWith('pc', 'sub');
    expect(mockToast.show).toHaveBeenCalledWith(PLAN_BUILT_TOAST, 'success');
    expect(mockPop).toHaveBeenCalled();
    expect(onBuilt).toHaveBeenCalled();
    expect(button(tree, 'Изменить')).toBeTruthy();
  });
  it('a plan that is already built shows «План собран» and no buttons; a missing plan is «Плана нет»', async () => {
    mockData = {'chats.getSubChatMessagesPage': planChat(true)};
    const built = await render(<PlanScreen name="Сайт" chatId="pc" subChatId="sub"/>);
    expect(texts(built)).toContain('План собран');
    expect(button(built, 'Собрать по плану')).toBeUndefined();
    mockData = {'chats.getSubChatMessagesPage': {messages: []}};
    expect(texts(await render(<PlanScreen name="Сайт" chatId="pc" subChatId="sub"/>))).toContain('Плана нет');
  });
  it('a phone that only reads sees «Решения принимает владелец» instead of the buttons', async () => {
    setRole({preset: 'viewer', areas: PRESET_AREAS.viewer});
    mockData = {'chats.getSubChatMessagesPage': planChat()};
    const tree = await render(<PlanScreen name="Сайт" chatId="pc" subChatId="sub"/>);
    expect(texts(tree)).toContain('Решения принимает владелец');
    expect(button(tree, 'Собрать по плану')).toBeUndefined();
  });
});

describe('B24 «Результаты»', () => {
  const card = (patch: object) => ({id: 'c1', chatId: 'ch1', chatName: 'Шапка', projectId: 'p1', createdAt: NOW, summary: '', files: 1, added: 1, removed: 0, state: 'waiting', sizes: [], overlaps: [], shotsAt: 0, shotsFailed: false, retaking: false, madeUp: [], madeUpPending: 0, ...patch});
  it('«Паспорт проекта» first (with the number of questions), then the waiting versions, the decided ones collapsed', async () => {
    mockData = {'results.list': {cards: [card({}), card({id: 'c2', chatName: 'Футер', state: 'accepted'}), card({id: 'c3', chatName: 'Меню', state: 'rejected'})], live: [], questions: [{id: 'n', chatId: 'c', chatName: '', what: 'x', placeholder: '', where: '', createdAt: 1}, {id: 'm', chatId: 'c', chatName: '', what: 'y', placeholder: '', where: '', createdAt: 1}]}};
    const tree = await render(<ResultsScreen projectId="p1" name="Сайт"/>);
    const all = texts(tree);
    expect(all.indexOf('Паспорт проекта')).toBeLessThan(all.findIndex(text => text.startsWith('Ждут решения')));
    expect(all).toEqual(expect.arrayContaining(['Результаты', '2 вопроса', 'карточка Шапка']));
    expect(head(all, 'Решённые')).toBe(true);
    expect(all).not.toContain('Футер');
    await act(async () => {tree.root.findAll(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === 'Показать')[0].props.onPress();});
    expect(texts(tree)).toEqual(expect.arrayContaining(['Футер', 'Принято', 'Меню', 'Отклонено']));
  });
  it('the switch «Добавлять готовую работу в сайт сразу» follows the feed, saves through results.setAutoApply and has its hint', async () => {
    mockData = {'results.list': {autoApply: true, cards: [], live: [], questions: []}};
    mockCall.mockImplementation(async (path: string) => path === 'results.setAutoApply' ? {on: false} : null);
    const tree = await render(<ResultsScreen projectId="p1" name="Сайт"/>);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Добавлять готовую работу в сайт сразу', 'Выключите, чтобы принимать изменения вручную']));
    const toggle = tree.root.findAll(node => node.props.accessibilityLabel === 'Добавлять готовую работу в сайт сразу' && typeof node.props.onValueChange === 'function')[0];
    expect(toggle.props.value).toBe(true);
    await act(async () => {toggle.props.onValueChange(false);});
    expect(mockCall).toHaveBeenCalledWith('results.setAutoApply', {projectId: 'p1', on: false}, true);
  });
  it('an older server (no flag in the feed, no procedure) shows no switch', async () => {
    mockData = {'results.list': {cards: [], live: [], questions: []}};
    expect(texts(await render(<ResultsScreen projectId="p1" name="Сайт"/>))).not.toContain('Добавлять готовую работу в сайт сразу');
  });
  it('no results: one line of what will be here', async () => {
    mockData = {'results.list': {cards: [], live: [], questions: []}};
    expect(texts(await render(<ResultsScreen projectId="p1" name="Сайт"/>))).toEqual(expect.arrayContaining(['Результатов нет', 'Когда агент закончит работу над версией, она появится здесь.']));
  });
  it('«Скрыть старые» is in the header only when a waiting card is older than a day', async () => {
    mockData = {'results.list': {cards: [card({})], live: [], questions: []}};
    expect(button(await render(<ResultsScreen projectId="p1" name="Сайт"/>), 'Скрыть старые')).toBeUndefined();
    mockData = {'results.list': {cards: [card({createdAt: NOW - 3 * 86400000})], live: [], questions: []}};
    expect(button(await render(<ResultsScreen projectId="p1" name="Сайт"/>), 'Скрыть старые')).toBeTruthy();
  });
});
