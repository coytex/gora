import {
  isActive, isFailed, isRestarting, markRestarting, resetRestarting, clearRestarting, sameText, searchTasks, sortTasksBy, statusOf, statusText, taskCounts, taskNow,
  attentionReason, type ProjectOverview, type ProjectTask,
} from '../projects';
import {orchestratorWorking, runIsLive} from '../orchestrator-work';
import {isOpaqueId, localProviderName, rememberProviderNames, resetProviderNames, LOCAL_FALLBACK} from '../provider-names';
import {choiceText, isLocalProvider, providerLabel} from '../models';
import {modelLabel, providerName} from '../../screens/chat/models';
import {errorText} from '../../native';

jest.mock('../../native', () => ({...jest.requireActual('../../native'), call: jest.fn()}));

const NOW = Date.parse('2026-11-18T12:00:00Z');
const UUID = '7f3c2a10-5b1d-4e8a-9c3f-0123456789ab';
const task = (patch: Partial<ProjectTask>): ProjectTask => ({id: 't', projectId: 'p', taskChatId: 'c', status: 'running', provider: 'claude-code', model: null, title: 'Задача', ...patch});
const project = (id: string, tasks: ProjectTask[], patch: Partial<ProjectOverview> = {}): ProjectOverview => ({id, name: id.toUpperCase(), path: `/srv/${id}`, projectChatId: `chat-${id}`, tasks, ...patch});
const failedTask = (patch: Partial<ProjectTask> = {}) => task({id: 'f', status: 'failed', lastError: 'Движок: openai:abc\nstack', attention: {kind: 'failed', reason: 'ошибка: движок недоступен', since: NOW - 60000, error: 'x', modelUnavailable: false}, ...patch});

beforeEach(() => {resetRestarting(); resetProviderNames();});

describe('after «Повторить» the card answers at once', () => {
  it('a failed task that was just retried is «Запускается…», working, not an error', () => {
    const failed = failedTask();
    expect(isFailed(failed)).toBe(true);
    markRestarting(failedTask(), NOW);
    expect(isRestarting(failed, NOW + 1000)).toBe(true);
    // The server row still says failed (old last_error): the phone does not show it.
    const originalNow = Date.now; Date.now = () => NOW + 1000;
    try {
      expect(isFailed(failed)).toBe(false);
      expect(isActive(failed)).toBe(true);
      expect(statusText(failed)).toBe('Запускается…');
      expect(statusOf(failed)).toBe('queued');
      expect(taskNow(failed)).toBe('Агент запускается');
      expect(attentionReason(failed)).toBeNull();
    } finally {Date.now = originalNow;}
  });
  it('ends when the task is seen working, on a new failure, after 45 s, or when the retry failed', () => {
    markRestarting(failedTask(), NOW);
    expect(isRestarting(failedTask({status: 'running', attention: null, execution: {activeRunIds: ['r']}}), NOW + 2000)).toBe(false);
    expect(isRestarting(failedTask({status: 'needs_input', attention: null}), NOW + 2000)).toBe(false);
    // a failure stamped after the retry is a new one
    expect(isRestarting(failedTask({attention: {kind: 'failed', reason: 'ошибка: нет модели', since: NOW + 5000, error: null, modelUnavailable: false}}), NOW + 6000)).toBe(false);
    expect(isRestarting(failedTask(), NOW + 46000)).toBe(false);
    expect(isRestarting(failedTask(), NOW + 3000)).toBe(true);
    clearRestarting('f');
    expect(isRestarting(failedTask(), NOW + 3000)).toBe(false);
  });
  it('the current error is last_error, not the run text of an earlier attempt', () => {
    expect(attentionReason(task({status: 'failed', lastError: 'новая ошибка\nхвост', execution: {errorText: 'старая ошибка'}}))).toBe('Ошибка: новая ошибка');
    expect(attentionReason(task({status: 'failed', execution: {errorText: 'из запуска'}}))).toBe('Ошибка: из запуска');
  });
});

describe('search, sort, filters of the task list', () => {
  const list = [
    task({id: 'a', title: 'Свести расходы', status: 'done', report: {summary: 'Готов отчёт по налогам'}, updatedAt: NOW - 1000}),
    task({id: 'b', title: 'Починить сборку', status: 'running', updatedAt: NOW - 5000}),
    task({id: 'c', title: 'Аудит прав', status: 'cancelled', brief: {goal: 'проверить доступы'}, updatedAt: NOW - 9000}),
  ];
  it('finds by title, goal, summary, project and status word; every word must match', () => {
    const ids = (query: string) => searchTasks(list, query, item => (item.id === 'b' ? 'Gora Mobile' : undefined)).map(item => item.id);
    expect(ids('расходы')).toEqual(['a']);
    expect(ids('доступы')).toEqual(['c']);
    expect(ids('налогам')).toEqual(['a']);
    expect(ids('gora mobile')).toEqual(['b']);
    expect(ids('в работе')).toEqual(['b']);
    expect(ids('сборку аудит')).toEqual([]);
    expect(ids('')).toHaveLength(3);
  });
  it('sorts: urgent, fresh, old, by title', () => {
    const ids = (sort: Parameters<typeof sortTasksBy>[1]) => sortTasksBy(list, sort).map(item => item.id);
    expect(ids('urgent')).toEqual(['b', 'a', 'c']);
    expect(ids('fresh')).toEqual(['a', 'b', 'c']);
    expect(ids('old')).toEqual(['c', 'b', 'a']);
    expect(ids('title')).toEqual(['c', 'b', 'a']);
  });
  it('counts «Отменены» and keeps a zero count (every chip has a number)', () => {
    expect(taskCounts(list)).toEqual({all: 3, waiting: 0, running: 1, done: 1, failed: 0, cancelled: 1});
  });
});

describe('the task header says each thing once', () => {
  it('the same text, or one containing the other, is a duplicate', () => {
    expect(sameText('Сведено 42 операции. Расходы 118 400 ₽.', 'Сведено 42 операции.\n\nРасходы 118 400 ₽.')).toBe(true);
    expect(sameText('Сведено 42 операции', '**Итог:** Сведено 42 операции, расходы 118 400 ₽.')).toBe(true);
    expect(sameText('Сведено 42 операции', 'Совсем другой ответ агента о задаче')).toBe(false);
    expect(sameText('Готово', null)).toBe(false);
  });
});

describe('the assistant’s own turn is work', () => {
  const alpha = project('alpha', []), beta = project('beta', [task({id: 'x', status: 'running'})]);
  const sub = (id: string) => ({alpha: 'sub-a', beta: 'sub-b'} as Record<string, string>)[id] ?? null;
  it('a live run in the project chat marks the project; ended runs and task sub-chats do not', () => {
    expect([...orchestratorWorking([{id: 'r1', subChatId: 'sub-a', status: 'running'}], [alpha, beta], sub)]).toEqual(['alpha']);
    expect(orchestratorWorking([{id: 'r1', subChatId: 'sub-a', status: 'done'}], [alpha, beta], sub).size).toBe(0);
    expect(orchestratorWorking([{id: 'r2', subChatId: 'task-sub', status: 'running'}], [alpha, beta], sub).size).toBe(0);
    expect(orchestratorWorking([], [alpha], sub).size).toBe(0);
    expect(orchestratorWorking(null, [alpha], sub).size).toBe(0);
    expect(runIsLive({id: 'r', status: 'streaming'})).toBe(true);
  });
  it('never matches by chat id: runs.listActive sends no chat id, only the sub-chat counts', () => {
    expect([...orchestratorWorking([{id: 'r', chatId: 'chat-alpha', status: 'running'}], [alpha], () => null)]).toEqual([]);
  });
});

describe('models and connections in words, never an id', () => {
  it('a local connection with no known name is «Локальная модель», not its UUID', () => {
    expect(isOpaqueId(UUID)).toBe(true);
    expect(isOpaqueId(`local-${UUID}`)).toBe(true);
    expect(isOpaqueId('litellm')).toBe(false);
    expect(providerName(`acp:local-${UUID}`)).toBe(LOCAL_FALLBACK);
    expect(providerName(`openai:${UUID}`)).toBe(LOCAL_FALLBACK);
    expect(modelLabel(`acp:local-${UUID}`, null)).toBe(`${LOCAL_FALLBACK} · локально`);
    expect(modelLabel(`openai:${UUID}`, null)).toBe(`${LOCAL_FALLBACK} · локально`);
    expect(modelLabel('openai:litellm', null)).toBe('litellm · локально');
    expect(isLocalProvider(`acp:local-${UUID}`)).toBe(true);
  });
  it('the catalog name replaces it everywhere, with the same label in the header, the sheet and the picker', () => {
    rememberProviderNames([{id: `openai:${UUID}`, label: 'Домашний LM Studio'}]);
    expect(localProviderName(`acp:local-${UUID}`)).toBe('Домашний LM Studio');
    expect(modelLabel(`acp:local-${UUID}`, null)).toBe('Домашний LM Studio · локально');
    expect(modelLabel(`openai:${UUID}`, 'qwen3-8b')).toBe('qwen3-8b · локально');
    const catalog = {providers: [{id: `openai:${UUID}`, label: 'Домашний LM Studio', available: true, reason: null, models: [], purposes: ['hub'], kind: 'local', defaultModel: null}]} as never;
    expect(choiceText({provider: `openai:${UUID}`, model: null, effort: 'normal'}, catalog)).toBe('Домашний LM Studio · локально');
    expect(choiceText({provider: `openai:${UUID}`, model: null, effort: 'normal'}, null)).toBe('Домашний LM Studio · локально');
    expect(providerLabel(`openai:${UUID}`, null)).toBe('Домашний LM Studio');
  });
  it('a catalog entry whose label is a UUID is not remembered; the id never leaks', () => {
    rememberProviderNames([{id: `openai:${UUID}`, label: UUID}]);
    expect(choiceText({provider: `openai:${UUID}`, model: null, effort: 'normal'}, null)).toBe(`${LOCAL_FALLBACK} · локально`);
    expect(providerLabel(`openai:${UUID}`, {providers: [{id: `openai:${UUID}`, label: UUID}]} as never)).toBe(LOCAL_FALLBACK);
  });
});

describe('typed engine errors reach the user in Russian', () => {
  it('ENGINE_UNAVAILABLE and LIMIT have their own text', () => {
    expect(errorText('ENGINE_UNAVAILABLE')).toMatch(/недоступна/u);
    expect(errorText('LIMIT')).toMatch(/лимит/u);
    expect(errorText('ENGINE_UNAVAILABLE')).not.toMatch(/ENGINE_UNAVAILABLE/u);
  });
});
