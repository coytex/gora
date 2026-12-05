import type {BackgroundRun} from '../contracts';
import type {ProjectTask} from '../projects';
import {backgroundChatIds, backgroundLine, backgroundStatusText, backgroundTitle, kindOf, queueLine, stopTarget, visibleBackground} from '../project-background';

const NOW = 1_700_000_000_000;
const run = (patch: Partial<BackgroundRun>): BackgroundRun => ({runId: 'r1', chatId: 'c', provider: 'claude-code', agentName: 'Проверяющий', title: 'Проверка ссылок', status: 'running', statusReason: null, startedAt: NOW - 2 * 60000, finishedAt: null, currentTool: null, outputTail: null, ...patch});
const task = (patch: Partial<ProjectTask>): ProjectTask => ({id: 't1', projectId: 'p', taskChatId: 'tc1', status: 'running', provider: 'claude-code', model: null, title: 'Задача', ...patch} as ProjectTask);

describe('B03 «Фоновые»', () => {
  it('live runs stay, finished ones leave after ten minutes, live first then newest', () => {
    const rows = visibleBackground([run({runId: 'old', status: 'succeeded', finishedAt: NOW - 11 * 60000}), run({runId: 'fresh', status: 'succeeded', finishedAt: NOW - 5 * 60000, startedAt: NOW - 9 * 60000}), run({runId: 'live', startedAt: NOW - 60000}), run({runId: 'live2', startedAt: NOW - 3 * 60000})], NOW);
    expect(rows.map(item => item.runId)).toEqual(['live', 'live2', 'fresh']);
    expect(visibleBackground(null, NOW)).toEqual([]);
  });
  it('a row without kind is a subagent; shell and Monitor rows are worded by the phone', () => {
    expect(kindOf(run({}))).toBe('subagent');
    expect(backgroundTitle(run({}))).toBe('Проверяющий');
    expect(backgroundLine(run({}), NOW)).toBe('Подагент · Claude · 2 мин');
    const shell = run({kind: 'shell', command: 'npm run   dev', agentName: null, taskId: 'bg1', startedAt: NOW - 4 * 60000});
    expect(backgroundTitle(shell)).toBe('npm run dev');
    expect(backgroundLine(shell, NOW)).toBe('Оболочка · 4 мин');
    expect(backgroundLine(run({kind: 'monitor', agentName: null, title: 'Следит за сборкой', startedAt: NOW - 20000}), NOW)).toBe('Монитор · меньше минуты');
  });
  it('a finished run says how it ended', () => {
    expect(backgroundLine(run({status: 'failed', finishedAt: NOW - 60000}), NOW)).toBe('Подагент · ошибка · 1 мин назад');
    expect(backgroundStatusText(run({}), NOW)).toBe('Работает · 2 мин');
    expect(backgroundStatusText(run({status: 'interrupted'}), NOW)).toBe('Прервана при перезапуске сервера');
  });
  it('a subagent is stopped by subagents.cancel, a shell by stopBackgroundTask with its task id; an ended run or a shell without an id cannot be stopped', () => {
    expect(stopTarget(run({}))).toEqual({procedure: 'subagents.cancel', input: {runId: 'r1'}});
    expect(stopTarget(run({kind: 'shell', taskId: 'bg1'}))).toEqual({procedure: 'runs.stopBackgroundTask', input: {runId: 'r1', taskId: 'bg1'}});
    expect(stopTarget(run({kind: 'shell'}))).toBeNull();
    expect(stopTarget(run({status: 'succeeded', finishedAt: NOW}))).toBeNull();
  });
  it('asks for the project chat and the chats of the working tasks, at most twenty', () => {
    expect(backgroundChatIds('pc', [task({}), task({id: 't2', taskChatId: 'tc2', status: 'done'})])).toEqual(['pc', 'tc1']);
    const many = Array.from({length: 40}, (_, index) => task({id: 't' + index, taskChatId: 'tc' + index}));
    expect(backgroundChatIds('pc', many)).toHaveLength(20);
    expect(backgroundChatIds(null, [])).toEqual([]);
  });
});

describe('the queue line of a task', () => {
  const info = (patch: object) => ({position: null, reason: 'waiting for "x"; it starts by itself when that is done', blockedBy: [], projectRunning: 1, projectLimit: 3, engine: null, ...patch});
  it('says the place in line, or what it waits for, never the server sentence', () => {
    expect(queueLine(info({position: 2}))).toBe('В очереди · 2-я');
    expect(queueLine(info({blockedBy: [{taskId: 'a', title: 'Задача A', status: 'running', implicit: false}]}))).toBe('В очереди · ждёт «Задача A»');
    expect(queueLine(info({blockedBy: [{taskId: 'a', title: 'A', status: 'running', implicit: false}, {taskId: 'b', title: 'B', status: 'running', implicit: true}]}))).toBe('В очереди · ждёт «A» и ещё 1');
    expect(queueLine(info({}))).toBe('В очереди');
    expect(queueLine(null)).toBe('В очереди');
    expect(queueLine(info({position: 1}))).not.toMatch(/waiting|starts/u);
  });
});
