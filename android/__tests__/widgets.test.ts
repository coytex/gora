import {buildRuns, buildToday, runTransitions, splitPending, type WidgetPendingOp, type WidgetRun} from '../src/gora/widgets';
import type {ProjectOverview, ProjectTask} from '../src/gora/projects';

const now = new Date(2026, 9, 24, 12, 0).getTime();
const task = (patch: Partial<ProjectTask>): ProjectTask => ({id: 't', projectId: 'p', taskChatId: 'c', status: 'running', provider: 'claude-code', model: null, title: 'Задача', ...patch});

describe('widget runs', () => {
  const overview: ProjectOverview[] = [{id: 'p', name: 'gora', path: '/srv/app', projectChatId: null, tasks: [
    task({id: 'a', status: 'running', createdAt: now - 600000, brief: {goal: 'Обновить зависимости\nи тесты'}}),
    task({id: 'b', status: 'needs_input', provider: 'codex', taskChatId: 'cb'}),
    task({id: 'c', status: 'done', updatedAt: new Date(now - 5 * 60000).toISOString(), report: {summary: 'Готово, 3 файла'}}),
    task({id: 'd', status: 'failed', updatedAt: now - 3 * 3600000, lastError: 'boom'}),
    task({id: 'e', status: 'failed', updatedAt: now - 60000, lastError: 'Нет доступа к репозиторию'}),
  ]}];
  it('keeps active runs and the ones finished within 30 minutes', () => {
    const runs = buildRuns(overview, now);
    expect(runs.map(run => run.id)).toEqual(['a', 'b', 'c', 'e']);
    expect(runs[0]).toMatchObject({project: 'gora', provider: 'Claude', startedAt: now - 600000, finishedAt: null, step: 'Обновить зависимости', chatId: 'c'});
    expect(runs[1]).toMatchObject({status: 'needs_input', step: 'Ждёт вашего ответа в чате задачи', chatId: 'cb'});
    expect(runs[2]).toMatchObject({finishedAt: now - 5 * 60000, step: 'Готово, 3 файла'});
    expect(runs[3].step).toBe('Нет доступа к репозиторию');
  });
  it('notifies only on transitions after the first poll', () => {
    const runs = buildRuns(overview, now);
    expect(runTransitions(null, runs)).toEqual([]);
    const before = new Map<string, WidgetRun['status']>([['a', 'running'], ['b', 'running'], ['c', 'running'], ['e', 'failed']]);
    const notices = runTransitions(before, runs);
    expect(notices.map(item => `${item.id}:${item.status}`)).toEqual(['b:needs_input', 'c:done']);
    expect(notices[1].key).toBe(`c:done:${now - 5 * 60000}`);
  });
});

describe('widget today', () => {
  const today = new Date(2026, 9, 24);
  it('collects cards, habits, open reminders and upcoming events', () => {
    const result = buildToday({
      agenda: [
        {kind: 'boardTask', sourceId: 'k1', boardId: 'b1', title: 'Отчёт', dueDate: new Date(2026, 9, 24, 18).toISOString(), completed: 0},
        {kind: 'boardTask', sourceId: 'k2', boardId: 'b1', title: 'Старое', dueDate: new Date(2026, 9, 20).getTime(), completed: 0},
        {kind: 'boardTask', sourceId: 'k3', boardId: 'b1', title: 'Сделано', dueDate: today.getTime(), completed: 1},
        {kind: 'event', sourceId: 'e1', title: 'Планёрка', startAt: new Date(2026, 9, 24, 10).getTime()},
        {kind: 'event', sourceId: 'e2', title: 'Отпуск', startAt: new Date(2026, 9, 26).getTime(), allDay: 1},
        {kind: 'event', sourceId: 'e3', title: 'Далеко', startAt: new Date(2026, 9, 30).getTime()},
      ],
      reminders: [
        {id: 'r1', title: 'Хлеб', dueAt: now + 3600000, status: 'open', rrule: 'FREQ=DAILY'},
        {id: 'r2', title: 'Сделано', dueAt: now, status: 'done'},
        {id: 'r3', title: 'Через месяц', dueAt: now + 30 * 86400000, status: 'open'},
      ],
      habits: [{id: 'h1', name: 'Зарядка', color: null, today: '2026-10-24'}],
    }, now);
    expect(result.tasks.map(item => `${item.kind}:${item.id}`)).toEqual(['card:k2', 'card:k1', 'habit:h1']);
    expect(result.tasks[0]).toMatchObject({overdue: true, boardId: 'b1'});
    expect(result.tasks[1].detail).toBe('Срок сегодня');
    expect(result.tasks[2].date).toBe('2026-10-24');
    expect(result.reminders).toEqual([{id: 'r1', title: 'Хлеб', notes: undefined, at: now + 3600000, recurring: true}]);
    expect(result.events.map(item => item.id)).toEqual(['e1', 'e2']);
    expect(result.events[1].allDay).toBe(true);
  });
});

describe('widget taps follow the account (B-03)', () => {
  const op = (id: string, account?: string): WidgetPendingOp => ({type: 'task', kind: 'card', id, done: true, queuedAt: 1, account});
  it('applies only the taps made on this account, keeps the others apart and drops unstamped ones', () => {
    const {mine, apart} = splitPending([op('a', 'A'), op('b', 'B'), op('c'), op('d', 'A')], 'A');
    expect(mine.map(item => item.id)).toEqual(['a', 'd']);
    expect(apart.map(item => item.id)).toEqual(['b']);
  });
  it('nothing queued means nothing to do', () => {
    expect(splitPending([], 'A')).toEqual({mine: [], apart: []});
  });
});
