/**
 * P2 agents and helpers: the step view of a helper (one row per tool call), the engine on every row, the Task step's engine and «Открыть шаги»,
 * and an older server that has none of it.
 */
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import type {BackgroundRun} from '../../gora/contracts';
import type {ProjectOverview, ProjectTask} from '../../gora/projects';
import type {MessageDetail} from '../../gora/contracts';

const mockCall = jest.fn();
jest.mock('../AiMark', () => ({AiMarkTile: () => null}));
jest.mock('../../native', () => ({...jest.requireActual('../../native'), call: (...args: unknown[]) => mockCall(...args), Native: {haptic: jest.fn(), copyText: jest.fn()}}));
jest.mock('../../api', () => ({invalidate: jest.fn(), useInvalidation: jest.fn(), useResource: () => ({data: null, error: '', loading: false, refreshing: false, reload: jest.fn()})}));
jest.mock('../Toast', () => ({...jest.requireActual('../Toast'), useToast: () => ({show: jest.fn()})}));

import {HelperSteps, HelperStepsView, STEPS_EMPTY, STEPS_GONE, STEPS_LOADING, STEPS_MISSING, ToolLog, ToolRow, ToolSheet} from '../ToolStep';
import {AgentsSheet} from '../AgentsSheet';
import {BackgroundSheet} from '../../screens/project/BackgroundSheet';
import {buildAgents} from '../../gora/agents-working';
import {backoffMs, helperView, pickTaskRun, resetTaskRuns, seedTaskRuns, stepOfPart, TaskRunsContext, taskKeyOf, type HelperActivity, type TaskRun} from '../../gora/helper-steps';
import {resetCapabilities} from '../../gora/capabilities';
import {stepsOf, outputText, toolKind, toolTitle} from '../../gora/tool-steps';
import {resetProviderNames} from '../../gora/provider-names';
import {resetAccess} from '../../gora/device-access';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
beforeAll(() => {jest.useFakeTimers();});
afterAll(() => {jest.clearAllTimers(); jest.useRealTimers();});
const mounted: renderer.ReactTestRenderer[] = [];
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); resetAccess();});
beforeEach(() => {mockCall.mockReset(); resetCapabilities(); resetTaskRuns(); resetProviderNames();});
const render = async (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; await act(async () => {tree = renderer.create(element); mounted.push(tree);}); await act(async () => {await Promise.resolve();}); return tree;};
const flat = (node: unknown): string => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(flat).join('') : '';
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => flat(node.props.children));
const button = (tree: renderer.ReactTestRenderer, label: string) => tree.root.findAll(node => node.props.accessibilityLabel === label && typeof node.props.onPress === 'function')[0];
const press = async (tree: renderer.ReactTestRenderer, label: string) => {const target = button(tree, label); if (!target) throw new Error('no button ' + label + ' in ' + JSON.stringify(texts(tree))); await act(async () => {target.props.onPress();}); await act(async () => {await Promise.resolve();});};

const ev = (seq: number, e: Record<string, unknown>) => ({seq, at: 1000 + seq * 100, ...e}) as HelperActivity['events'][number];
const activity = (patch: Partial<HelperActivity> = {}): HelperActivity => ({
  runId: 'r1', agentName: 'Проверяющий', taskTitle: null, provider: 'kimi', model: 'kimi-k2', effort: 'high', status: 'running', finished: false,
  events: [
    ev(1, {type: 'thinking-delta', text: 'Смотрю структуру'}),
    ev(2, {type: 'tool-start', toolCallId: 'a', toolName: 'Glob'}),
    ev(3, {type: 'tool-start', toolCallId: 'a', toolName: 'Glob', input: {pattern: 'src/**/*.ts'}}),
    ev(4, {type: 'tool-end', toolCallId: 'a', toolName: 'Glob', output: {filenames: ['src/a.ts', 'src/b.ts'], truncated: false}}),
    ev(5, {type: 'tool-start', toolCallId: 'b', toolName: 'Bash', input: {command: 'npm test', description: 'Тесты'}}),
  ], ...patch,
});
const stateOf = (patch: Partial<React.ComponentProps<typeof HelperStepsView>['state']> = {}) => ({loading: false, activity: null as HelperActivity | null, missing: false, failed: false, ...patch});

describe('the rows of a helper', () => {
  it('one row per tool call: the call announced twice is one row, a running one is open, the thinking is one line', () => {
    const view = helperView(activity());
    expect(view.steps.map(step => [step.label, step.brief, step.status])).toEqual([['Поиск файлов', 'src/**/*.ts', 'done'], ['Команда', 'Тесты', 'running']]);
    expect(view.thinking).toBe('Смотрю структуру');
    expect(view.live).toBe(true);
  });
  it('a finished helper has no running row: a call without a result is «interrupted», and the closing text is what it wrote after the last call', () => {
    const view = helperView(activity({finished: true, events: [ev(1, {type: 'tool-start', toolCallId: 'x', toolName: 'Read', input: {file_path: '/a/b/c.ts'}}), ev(2, {type: 'text-delta', text: 'Готово, '}), ev(3, {type: 'text-delta', text: 'ошибок нет'})]}));
    expect(view.steps[0].status).toBe('interrupted');
    expect(view.answer).toBe('Готово, ошибок нет');
    expect(helperView(null)).toEqual({steps: [], thinking: '', answer: '', live: false});
  });
  it('a failed call is an error row with the engine text, the todo list is not a row', () => {
    const failed = stepOfPart({type: 'tool-Bash', toolCallId: 'f', state: 'output-error', input: {command: 'false'}, output: 'boom', errorText: 'boom'}, 0, false);
    expect(failed).toMatchObject({status: 'error', error: 'boom', label: 'Команда'});
    const view = helperView(activity({events: [ev(1, {type: 'tool-start', toolCallId: 't', toolName: 'TodoWrite', input: {todos: [{content: 'a', status: 'pending'}]}})]}));
    expect(view.steps).toHaveLength(0);
  });
});

describe('HelperStepsView states', () => {
  it('says what it is doing instead of a blank sheet', async () => {
    expect(texts(await render(<HelperStepsView state={stateOf({loading: true})}/>))).toContain(STEPS_LOADING);
    expect(texts(await render(<HelperStepsView state={stateOf({missing: true})}/>))).toContain(STEPS_MISSING);
    expect(texts(await render(<HelperStepsView state={stateOf()}/>))).toContain(STEPS_GONE);
    expect(texts(await render(<HelperStepsView state={stateOf({activity: activity({events: []})})}/>))).toContain(STEPS_EMPTY);
    expect(texts(await render(<HelperStepsView state={stateOf({activity: activity({events: [], finished: true})})}/>))).toContain('Шагов не было');
  });
  it('draws a row per call with the count, and a row opens the step sheet', async () => {
    const tree = await render(<HelperStepsView state={stateOf({activity: activity()})}/>);
    const all = texts(tree);
    expect(all).toContain('Идёт · 2 шага');
    expect(all).toContain('Поиск файлов');
    expect(all).toContain('Тесты');
    await press(tree, 'Поиск файлов. src/**/*.ts. Готово');
    expect(texts(tree).filter(text => text === 'Поиск файлов').length).toBeGreaterThan(1);
  });
});

describe('HelperSteps polling', () => {
  it('loads on open, refreshes every 5 s while the helper is live, and stops once it has finished', async () => {
    mockCall.mockResolvedValueOnce(activity()).mockResolvedValueOnce(activity({finished: true, status: 'succeeded'}));
    const tree = await render(<HelperSteps runId="r1"/>);
    expect(mockCall).toHaveBeenCalledWith('subagents.runActivity', {runId: 'r1', tail: 300}, false);
    expect(mockCall).toHaveBeenCalledTimes(1);
    expect(texts(tree)).toContain('Идёт · 2 шага');
    await act(async () => {jest.advanceTimersByTime(5000); await Promise.resolve();});
    expect(mockCall).toHaveBeenCalledTimes(2);
    await act(async () => {jest.advanceTimersByTime(20000); await Promise.resolve();});
    expect(mockCall).toHaveBeenCalledTimes(2);
    expect(texts(tree)).toContain('2 шага');
  });
  it('a run with no record (null) is read once and says the steps are gone', async () => {
    mockCall.mockResolvedValue(null);
    const tree = await render(<HelperSteps runId="r9"/>);
    await act(async () => {jest.advanceTimersByTime(15000); await Promise.resolve();});
    expect(mockCall).toHaveBeenCalledTimes(1);
    expect(texts(tree)).toContain(STEPS_GONE);
  });
  it('an older server without runActivity: one calm line, never asked again', async () => {
    mockCall.mockRejectedValue({code: 'PROCEDURE_MISSING'});
    const tree = await render(<HelperSteps runId="r1"/>);
    await act(async () => {jest.advanceTimersByTime(15000); await Promise.resolve();});
    expect(mockCall).toHaveBeenCalledTimes(1);
    expect(texts(tree)).not.toContain(STEPS_MISSING);
    expect(texts(tree)).toEqual([]);
  });
  it('asks for the last events only, and keeps no more than that', async () => {
    const many = Array.from({length: 450}, (_, i) => ev(i + 1, {type: 'tool-end', toolCallId: `c${i}`, toolName: 'Bash', input: {command: 'ls'}, output: 'ok'}));
    mockCall.mockResolvedValue(activity({finished: true, events: many}));
    const tree = await render(<HelperSteps runId="r1"/>);
    expect(mockCall).toHaveBeenCalledWith('subagents.runActivity', {runId: 'r1', tail: 300}, false);
    expect(texts(tree)).toContain('300 шагов');
  });
  it('a failed load backs off (5, 10, 20 s) and asks for less the next time', async () => {
    mockCall.mockRejectedValue({code: 'FRAME_TOO_LARGE'});
    await render(<HelperSteps runId="r1"/>);
    expect(mockCall).toHaveBeenCalledTimes(1);
    await act(async () => {jest.advanceTimersByTime(5000); await Promise.resolve();});
    expect(mockCall).toHaveBeenCalledTimes(2);
    expect(mockCall.mock.calls[1][1]).toEqual({runId: 'r1', tail: 60});
    await act(async () => {jest.advanceTimersByTime(5000); await Promise.resolve();});
    expect(mockCall).toHaveBeenCalledTimes(2);
    await act(async () => {jest.advanceTimersByTime(5000); await Promise.resolve();});
    expect(mockCall).toHaveBeenCalledTimes(3);
    await act(async () => {jest.advanceTimersByTime(15000); await Promise.resolve();});
    expect(mockCall).toHaveBeenCalledTimes(3);
    await act(async () => {jest.advanceTimersByTime(5000); await Promise.resolve();});
    expect(mockCall).toHaveBeenCalledTimes(4);
  });
  it('the wait is 5 s doubled per failure, up to a minute', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 9].map(backoffMs)).toEqual([5000, 5000, 10000, 20000, 40000, 60000, 60000, 60000]);
  });
  it('a network failure with nothing on screen says it could not load, with a live refresh retrying', async () => {
    mockCall.mockRejectedValueOnce({code: 'OFFLINE'}).mockResolvedValue(activity());
    const tree = await render(<HelperSteps runId="r1"/>);
    expect(texts(tree)).toContain('Не удалось загрузить шаги');
    await act(async () => {jest.advanceTimersByTime(5000); await Promise.resolve();});
    expect(texts(tree)).toContain('Идёт · 2 шага');
  });
});

describe('the engine of a Task step', () => {
  const taskDetail = (id: string, input: object, state = 'output-available'): MessageDetail => ({id, kind: 'tool', label: 'Task', state, part: 0, text: `Вход: ${JSON.stringify(input)}\n${state === 'output-available' ? 'Результат: "готово"' : ''}`.trim()});
  const run: TaskRun = {runId: 'run-7', taskKey: 'review-1', provider: 'kimi', model: 'kimi-k2', effort: 'high', startedAt: 1_700_000_000_000};
  const scope = {chatId: 'c1', subChatId: 's1'};
  const withScope = (child: React.ReactElement) => <TaskRunsContext.Provider value={scope}>{child}</TaskRunsContext.Provider>;
  const steps = () => stepsOf([taskDetail('t1', {description: 'Проверить ссылки', idempotencyKey: 'review-1'})]);
  it('the key is read from the Task input; another tool has none', () => {
    expect(taskKeyOf(steps()[0])).toBe('review-1');
    expect(taskKeyOf(stepsOf([taskDetail('t2', {description: 'x'})])[0])).toBeNull();
    expect(taskKeyOf(stepsOf([{id: 'b', kind: 'tool', label: 'Bash', state: 'output-available', part: 0, text: 'Вход: {"command":"ls","idempotencyKey":"k"}'}])[0])).toBeNull();
  });
  it('picks the run of the key; a key reused by two runs goes by the nearest start; two runs and no time: none', () => {
    const other = {...run, runId: 'run-8', startedAt: run.startedAt + 600000};
    expect(pickTaskRun([run], 'review-1', null)?.runId).toBe('run-7');
    expect(pickTaskRun([run, other], 'review-1', run.startedAt + 500000)?.runId).toBe('run-8');
    expect(pickTaskRun([run, other], 'review-1', null)).toBeNull();
    expect(pickTaskRun([run], 'nope', null)).toBeNull();
    expect(pickTaskRun(undefined, 'review-1', null)).toBeNull();
  });
  it('the row shows the engine under the task; without the server\'s answer (an older server) it shows nothing', async () => {
    mockCall.mockResolvedValue([run]);
    const tree = await render(withScope(<ToolRow step={steps()[0]} onOpen={jest.fn()}/>));
    expect(mockCall).toHaveBeenCalledWith('subagents.taskRuns', scope, false);
    expect(texts(tree)).toContain('Kimi K2 · Глубоко');
    resetTaskRuns(); resetCapabilities(); mockCall.mockReset(); mockCall.mockRejectedValue({code: 'PROCEDURE_MISSING'});
    const old = await render(withScope(<ToolRow step={steps()[0]} onOpen={jest.fn()}/>));
    expect(texts(old)).toEqual(['Подзадача', 'Проверить ссылки']);
    const bare = await render(<ToolRow step={steps()[0]} onOpen={jest.fn()}/>);
    expect(texts(bare)).toEqual(['Подзадача', 'Проверить ссылки']);
  });
  it('many Task rows of one chat ask once', async () => {
    mockCall.mockResolvedValue([run]);
    const list = stepsOf([taskDetail('t1', {description: 'A', idempotencyKey: 'review-1'}), taskDetail('t2', {description: 'B', idempotencyKey: 'review-1'}), taskDetail('t3', {description: 'C', idempotencyKey: 'other'})]);
    await render(withScope(<ToolLog steps={list}/>));
    expect(mockCall.mock.calls.filter(item => item[0] === 'subagents.taskRuns')).toHaveLength(1);
  });
  it('a Task that is still going asks again until its run exists', async () => {
    seedTaskRuns('c1', 's1', []);
    mockCall.mockResolvedValue([run]);
    const running = stepsOf([taskDetail('t1', {description: 'Проверить', idempotencyKey: 'review-1'}, 'input-available')], true);
    resetTaskRuns();
    const tree = await render(withScope(<ToolRow step={running[0]} onOpen={jest.fn()}/>));
    expect(texts(tree)).toContain('Kimi K2 · Глубоко');
  });
  it('the step sheet says the engine and offers «Открыть шаги»', async () => {
    mockCall.mockResolvedValue([run]);
    const onOpenSteps = jest.fn();
    const tree = await render(withScope(<ToolSheet step={steps()[0]} visible onClose={jest.fn()} onOpenSteps={onOpenSteps}/>));
    expect(texts(tree)).toContain('Kimi K2 · Глубоко');
    await press(tree, 'Открыть шаги');
    expect(onOpenSteps).toHaveBeenCalledWith(run, expect.objectContaining({label: 'Подзадача'}));
  });
  it('ToolLog opens the helper\'s steps from the step sheet', async () => {
    mockCall.mockImplementation(async (path: string) => path === 'subagents.taskRuns' ? [run] : path === 'subagents.runActivity' ? activity({runId: 'run-7'}) : null);
    const tree = await render(withScope(<ToolLog steps={steps()}/>));
    await press(tree, 'Подзадача. Проверить ссылки. Kimi K2 · Глубоко. Готово');
    await press(tree, 'Открыть шаги');
    await act(async () => {jest.advanceTimersByTime(400); await Promise.resolve();});
    await act(async () => {await Promise.resolve();});
    expect(mockCall).toHaveBeenCalledWith('subagents.runActivity', {runId: 'run-7', tail: 300}, false);
    expect(texts(tree)).toContain('Идёт · 2 шага');
  });
});

describe('helpers in the list of agents', () => {
  const now = 1_700_000_000_000;
  const task = (patch: Partial<ProjectTask>): ProjectTask => ({id: 't', projectId: 'p', taskChatId: 'c', status: 'running', provider: 'claude-code', model: null, title: 'Задача', ...patch});
  const projects: ProjectOverview[] = [{id: 'p1', name: 'Сайт', path: '/p', projectChatId: 'pc', tasks: [task({id: 'a', title: 'Собрать превью'})]}];
  it('a helper row says its engine and how long; the project\'s line «Помощники · N» keeps counting each helper once', () => {
    const view = buildAgents({projects, helpers: [{runId: 'h1', agentName: 'Проверяющий', provider: 'kimi', model: 'kimi-k2', effort: 'high', status: 'running', startedAt: now - 120000, projectId: 'p1'}, {runId: 'h2', provider: 'claude-code', status: 'running', startedAt: now - 10000}, {runId: 'h3', provider: 'kimi', status: 'succeeded'}], now});
    expect(view.count).toBe(3);
    const site = view.groups.find(group => group.id === 'project:p1')!;
    expect(site.helpers).toBe(1);
    expect(site.helperRows![0]).toMatchObject({kind: 'helper', title: 'Проверяющий', line: 'Kimi K2 · Глубоко · 2 мин', runId: 'h1'});
    const loose = view.groups.find(group => group.id === 'helpers')!;
    expect(loose.rows.map(row => [row.title, row.line])).toEqual([['Помощник', 'Claude · меньше минуты']]);
  });
  const sheet = (helpers: React.ComponentProps<typeof AgentsSheet>['helpers']) => render(<AgentsSheet visible onClose={jest.fn()} projects={projects} runs={[]} headless={[]} helpers={helpers} canStop onOpenRow={jest.fn()} onAllTasks={jest.fn()}/>);
  it('a helper of a project opens from the line (no second block), then its steps open in a sheet', async () => {
    mockCall.mockResolvedValue(activity());
    const tree = await sheet([{runId: 'h1', agentName: 'Проверяющий', provider: 'kimi', model: 'kimi-k2', effort: 'high', status: 'running', startedAt: Date.now() - 60000, projectId: 'p1'}]);
    expect(texts(tree)).toContain('Помощники · 1');
    expect(texts(tree)).not.toContain('Проверяющий');
    await press(tree, 'Помощники: 1. Показать');
    expect(texts(tree)).toContain('Проверяющий');
    await press(tree, 'Помощник: Проверяющий. Kimi K2 · Глубоко · 1 мин. Шаги');
    expect(mockCall).toHaveBeenCalledWith('subagents.runActivity', {runId: 'h1', tail: 300}, false);
    expect(texts(tree)).toContain('Идёт · 2 шага');
  });
  it('helpers with no project are listed under «Помощники» and open their steps', async () => {
    mockCall.mockResolvedValue(activity({runId: 'h2'}));
    const tree = await sheet([{runId: 'h2', provider: 'claude-code', status: 'running', startedAt: Date.now() - 60000}]);
    expect(texts(tree)).toContain('Помощники');
    await press(tree, 'Помощник: Помощник. Claude · 1 мин. Шаги');
    expect(mockCall).toHaveBeenCalledWith('subagents.runActivity', {runId: 'h2', tail: 300}, false);
  });
});

describe('the background sheet of a helper', () => {
  const run = (patch: Partial<BackgroundRun> = {}): BackgroundRun => ({runId: 'r1', chatId: 'c', provider: 'kimi', model: 'kimi-k2', effort: 'high', agentName: 'Проверяющий', title: 'Проверка ссылок', status: 'running', statusReason: null, startedAt: Date.now() - 120000, finishedAt: null, currentTool: null, outputTail: 'хвост вывода', ...patch});
  it('names the engine under the title and shows the steps instead of the tail', async () => {
    mockCall.mockResolvedValue(activity());
    const tree = await render(<BackgroundSheet run={run()} current={run()} onClose={jest.fn()} canAct onChanged={jest.fn()}/>);
    expect(texts(tree)).toContain('Подагент · Kimi K2 · Глубоко');
    expect(texts(tree)).toContain('Идёт · 2 шага');
    expect(texts(tree)).not.toContain('хвост вывода');
  });
  it('an older server: the tail of the output comes back in the same sheet once the first ask finds no step view, with no note', async () => {
    mockCall.mockRejectedValue({code: 'PROCEDURE_MISSING'});
    const bare = run({model: undefined, effort: undefined});
    const tree = await render(<BackgroundSheet run={bare} current={bare} onClose={jest.fn()} canAct onChanged={jest.fn()}/>);
    await act(async () => {await Promise.resolve();});
    expect(texts(tree)).toContain('Подагент · Kimi');
    expect(texts(tree)).toContain('хвост вывода');
    expect(texts(tree)).not.toContain(STEPS_MISSING);
  });
});

describe('entries to the steps on an older server', () => {
  it('the step sheet loses «Открыть шаги» once the server is known to lack the step view', async () => {
    mockCall.mockImplementation(async (path: string) => path === 'subagents.taskRuns' ? [{runId: 'run-7', taskKey: 'review-1', provider: 'kimi', startedAt: 1}] : Promise.reject({code: 'PROCEDURE_MISSING'}));
    const step = stepsOf([{id: 't1', kind: 'tool', label: 'Task', state: 'output-available', part: 0, text: 'Вход: {"description":"Проверить","idempotencyKey":"review-1"}\nРезультат: "ok"'}])[0];
    const tree = await render(<TaskRunsContext.Provider value={{chatId: 'c1', subChatId: 's1'}}><ToolSheet step={step} visible onClose={jest.fn()} onOpenSteps={jest.fn()}/></TaskRunsContext.Provider>);
    expect(button(tree, 'Открыть шаги')).toBeTruthy();
    await render(<HelperSteps runId="r1"/>);
    await act(async () => {await Promise.resolve();});
    expect(button(tree, 'Открыть шаги')).toBeUndefined();
  });
  it('a helper row of the agents sheet stops being a button, and a sheet opened on it closes by itself', async () => {
    mockCall.mockRejectedValue({code: 'PROCEDURE_MISSING'});
    const helpers = [{runId: 'h2', provider: 'claude-code', status: 'running', startedAt: Date.now() - 60000}] as React.ComponentProps<typeof AgentsSheet>['helpers'];
    const tree = await render(<AgentsSheet visible onClose={jest.fn()} projects={[]} runs={[]} headless={[]} helpers={helpers} canStop onOpenRow={jest.fn()} onAllTasks={jest.fn()}/>);
    await press(tree, 'Помощник: Помощник. Claude · 1 мин. Шаги');
    await act(async () => {await Promise.resolve();});
    expect(button(tree, 'Помощник: Помощник. Claude · 1 мин. Шаги')).toBeUndefined();
    expect(texts(tree)).not.toContain(STEPS_MISSING);
  });
});

describe('tools of the API agents (Kimi, local): Bash, Read, Write, Edit, Glob', () => {
  const detail = (label: string, input: object, output?: unknown): MessageDetail => ({id: label, kind: 'tool', label, state: output === undefined ? 'input-available' : 'output-available', part: 0, text: [`Вход: ${JSON.stringify(input)}`, output === undefined ? '' : `Результат: ${JSON.stringify(output)}`].filter(Boolean).join('\n')});
  it('names, kind, brief and state', () => {
    const list = stepsOf([
      detail('Bash', {command: 'npm test', description: 'Тесты'}, {stdout: 'ok', stderr: '', exitCode: 0}),
      detail('Read', {file_path: '/srv/app/src/index.ts'}, '     1\tconst a = 1'),
      detail('Write', {file_path: 'notes/a.md', content: 'x'}, {ok: true, path: 'notes/a.md', bytes: 1}),
      detail('Edit', {file_path: 'src/a.ts', old_string: 'a', new_string: 'b'}, {ok: true, path: 'src/a.ts', replacements: 1}),
      detail('Glob', {pattern: '**/*.ts', path: 'src'}, {filenames: ['src/a.ts', 'src/b.ts'], truncated: true}),
    ]);
    expect(list.map(step => [step.label, step.kind, step.brief, step.status])).toEqual([
      ['Команда', 'shell', 'Тесты', 'done'], ['Чтение файла', 'read', '…/src/index.ts', 'done'], ['Запись файла', 'edit', 'notes/a.md', 'done'],
      ['Правка файла', 'edit', 'src/a.ts', 'done'], ['Поиск файлов', 'search', '**/*.ts · src', 'done']]);
  });
  it('a Glob list is its lines, a Write or Edit result is the path, never raw JSON', () => {
    expect(outputText({filenames: ['src/a.ts', 'src/b.ts'], truncated: true}).text).toBe('src/a.ts\nsrc/b.ts\n…');
    expect(outputText({filenames: [], truncated: false}).text).toBe('Ничего не найдено');
    expect(outputText({ok: true, path: 'notes/a.md', bytes: 12}).text).toBe('notes/a.md · 12 Б');
    expect(outputText({ok: true, path: 'src/a.ts', replacements: 2}).text).toBe('src/a.ts · замен: 2');
    expect(outputText({stdout: 'a', stderr: 'b', exitCode: 2, timedOut: true})).toMatchObject({text: 'a\nb', exit: 2, failed: true});
  });
  it('the Kimi names of the same tools', () => {
    expect([toolKind('ReadFile'), toolKind('WriteFile'), toolKind('StrReplaceFile'), toolKind('SetTodoList'), toolKind('Shell'), toolKind('Glob')]).toEqual(['read', 'edit', 'edit', 'todo', 'shell', 'search']);
    expect([toolTitle('ReadFile'), toolTitle('WriteFile'), toolTitle('StrReplaceFile'), toolTitle('SetTodoList')]).toEqual(['Чтение файла', 'Запись файла', 'Правка файла', 'План работы']);
  });
  it('a failed Bash (non-zero exit) is an error step; an unfinished tool of a finished answer is interrupted', () => {
    expect(stepsOf([detail('Bash', {command: 'false'}, {stdout: '', stderr: 'no', exitCode: 1})])[0].status).toBe('error');
    expect(stepsOf([detail('Bash', {command: 'sleep 9'})], false)[0].status).toBe('interrupted');
    expect(stepsOf([detail('Bash', {command: 'sleep 9'})], true)[0].status).toBe('running');
  });
});
