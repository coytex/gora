import React from 'react';
import renderer, {act} from 'react-test-renderer';
jest.mock('react-native/src/private/animated/NativeAnimatedHelper', () => {
  const actual = jest.requireActual('react-native/src/private/animated/NativeAnimatedHelper');
  return {...actual, __esModule: true, default: {...actual.default, shouldUseNativeDriver: () => false}, shouldUseNativeDriver: () => false};
});
type Res = {data: unknown; loading: boolean; error: string; code?: string; refreshing: boolean; stale: boolean; status: number; forbidden?: unknown; reload: jest.Mock; setData: jest.Mock};
let mockMode: 'full' | 'empty' | 'old' | 'missing' | 'making' = 'full';
const mockToday = new Date().toISOString().slice(0, 10);
const mockHabit = (id: string, name: string, extra: object = {}) => ({id, name, color: null, dueToday: true, doneToday: false, streak: 0, week: [], month: [], scheduleDays: [0, 1, 2, 3, 4, 5, 6], reminderTime: null, paused: false, sortOrder: 0, ...extra});
const mockGoal = (id: string, title: string, extra: object = {}) => ({id, title, description: null, emoji: null, category: null, color: null, targetValue: 30, currentValue: 12, unit: 'книг', deadline: null, status: 'active', progressMode: 'value', manualProgress: null, sortOrder: 0, completedAt: null, progress: 40, nextStep: null, daysLeft: 12, steps: {done: 0, total: 0}, milestoneCount: 0, linkCounts: {habit: 1, board_task: 0, reminder: 0}, ...extra});
const mockGROWTH = {goals: [{...mockGoal('g1', 'Прочитать 24 книги'), habits: [mockHabit('h1', 'Читать 30 минут', {streak: 12, doneToday: true})]}], looseHabits: [mockHabit('h2', 'Зарядка', {streak: 5}), mockHabit('h3', 'Пить воду', {dueToday: false})], today: {done: 1, total: 2}};
const mockBAD = [{id: 'b1', name: 'Сладкое после 18:00', type: 'bad', isActive: 1, archivedAt: null, schedule: '[0,1,2,3,4,5,6]', goalDays: 90, sortOrder: 0, elapsedSeconds: 1, cleanDays: 12, nextMilestone: 30, milestones: [7, 30, 60, 90], relapseCount: 1}];
const mockGOOD = {today: mockToday, from: mockToday, days: 7, logs: [], habits: [{id: 'h1', name: 'Читать 30 минут', type: 'good', isActive: 1, archivedAt: null, schedule: '[0,1,2,3,4,5,6]', reminderTime: '21:00', goalDays: null, sortOrder: 0, streak: 12, completedToday: false}]};
const mockREADY = {date: mockToday, status: 'ready', analytics: {date: mockToday, generatedAt: 1, indices: {mood: 8, energy: 5, stress: 2, focus: null}, discipline: 80, summary: 'Спокойный день.', recommendations: ['Лечь раньше'], counts: {diary: 1, habitsDone: 1, habitsScheduled: 2, tasks: 0, agents: 0, people: 0}}};
const mockACCOUNTS = [{id: 'a1', name: 'Основная карта', currency: 'RUB', balance: 18432050}, {id: 'a3', name: 'Накопления', currency: 'RUB', balance: 52000000}, {id: 'a2', name: 'Старая карта', currency: 'RUB', balance: 0, archivedAt: '2026-01-01'}];
const mockDay = (offset: number) => {const date = new Date(); date.setDate(date.getDate() + offset); date.setHours(12, 0, 0, 0); return date.toISOString();};
const mockTX = [{id: 'x1', accountId: 'a1', type: 'expense', amount: 184050, category: 'Продукты', note: 'Супермаркет', date: mockDay(0)}, {id: 'x2', accountId: 'a1', type: 'income', amount: 21000000, category: 'Зарплата', note: null, date: mockDay(-1)}];
const mockOVERVIEW = {totals: [{currency: 'RUB', assets: 0, owedToMe: 0, totalDebt: 12000000, monthlyObligations: 1240000, netWorth: 0, count: 1}], upcoming: [{id: 'l1', kind: 'loan', name: 'Ипотека', counterparty: null, direction: null, currency: 'RUB', date: '2026-12-01', amount: 5540000, daysLeft: 5, overdue: false}], counts: {debt: 0, credit_card: 0, loan: 1}};
jest.mock('../../../api', () => ({
  invalidate: jest.fn(),
  useResource: (path: string | null): Res => {
    const base = {loading: false, error: '', refreshing: false, stale: false, status: 0, reload: jest.fn(), setData: jest.fn()};
    if (!path) return {...base, data: null};
    if (path.startsWith('goals.growth')) return mockMode === 'old' ? {...base, data: null, error: 'NOT_FOUND', status: 404} : {...base, data: mockMode === 'empty' ? {goals: [], looseHabits: [], today: {done: 0, total: 0}} : mockGROWTH};
    if (path.startsWith('habits.getBadStats')) return {...base, data: mockMode === 'empty' ? [] : mockBAD};
    if (path.startsWith('habits.getGoodStatus')) return {...base, data: mockGOOD};
    if (path.startsWith('habits.logsList')) return {...base, data: [{habitId: 'h1', date: mockToday}]};
    if (path.startsWith('habits.commentsList')) return {...base, data: [{id: 'c1', habitId: 'h1', body: 'Получается по утрам', createdAt: '2026-11-18T08:00:00Z'}]};
    if (path.startsWith('habits.relapsesList')) return {...base, data: []};
    if (path.startsWith('goals.get')) return {...base, data: {...mockGoal('g1', 'Прочитать 24 книги', {description: 'Читать каждый день'}), milestones: [{id: 'm1', goalId: 'g1', title: 'Выбрать книги', done: 1, doneAt: 1, dueDate: null, position: 0}], links: [], events: []}};
    if (path.startsWith('analytics.dates')) return {...base, data: [mockToday]};
    if (path.startsWith('analytics.day')) return {...base, data: mockMode === 'missing' || mockMode === 'making' ? {date: mockToday, status: 'missing'} : mockREADY};
    if (path.startsWith('finance.accountsList')) return {...base, data: mockMode === 'empty' ? [] : mockACCOUNTS};
    if (path.startsWith('finance.transactionsList')) return {...base, data: mockMode === 'empty' ? [] : mockTX};
    if (path.startsWith('finance.liabilities.overview')) return {...base, data: mockMode === 'empty' ? {totals: [], upcoming: [], counts: {debt: 0, credit_card: 0, loan: 0}} : mockOVERVIEW};
    if (path.startsWith('finance.liabilities.list')) return {...base, data: []};
    return {...base, data: []};
  },
}));
jest.mock('../../../native', () => ({call: jest.fn(), bridge: {}, errorText: String, errorCode: () => '', setTunnelReviver: jest.fn(), onTunnelState: jest.fn(() => () => undefined), rpcPath: (n: string, input?: unknown) => input === undefined ? n : `${n}?${JSON.stringify(input)}`}));
jest.mock('../../../nav', () => ({useNav: () => ({push: jest.fn(), pop: jest.fn(), popToRoot: jest.fn(), depth: 1}), useScreenActive: () => true}));
jest.mock('../../people', () => ({openPerson: jest.fn()}));
import {GrowthScreen} from '../GrowthScreen';
import {HabitScreen} from '../HabitScreen';
import {GoalScreen} from '../GoalScreen';
import {AnalyticsScreen} from '../AnalyticsScreen';
import {FinanceScreen} from '../FinanceScreen';
import {PRESET_AREAS, resetAccess, setRole} from '../../../gora/device-access';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); mockMode = 'full'; resetAccess();});
const mount = async (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; await act(async () => {tree = renderer.create(element); mounted.push(tree);}); return tree;};
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const asRole = (role: Parameters<typeof setRole>[0]) => act(() => {setRole(role);});
const named = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => typeof node.props.accessibilityLabel === 'string').map(node => node.props.accessibilityLabel as string);
const labels = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => typeof node.props.onPress === 'function' && !!node.props.accessibilityLabel).map(node => node.props.accessibilityLabel as string);
const flat = (tree: renderer.ReactTestRenderer) => texts(tree).join('|');

describe('D13 Рост', () => {
  it('draws one hairline list: Сегодня with every habit of the day, Цели with the count of habits, Другие привычки, Бросаю; no flame', async () => {
    const tree = await mount(<GrowthScreen/>), shown = texts(tree), all = flat(tree);
    expect(shown).toContain('Рост');
    expect(shown).toContain('1 цель · 4 привычки');
    for (const word of ['Сегодня', 'Цели', 'Другие привычки', 'Бросаю', 'Читать 30 минут', 'Зарядка', 'Пить воду', 'Прочитать 24 книги']) expect(all).toContain(word);
    expect(all).toContain('Серия 12 дней');
    expect(all).toContain('1 привычка');
    expect(all).toContain('12 дней без срывов · цель 90');
    expect(all).not.toContain('🔥');
    expect(labels(tree)).toEqual(expect.arrayContaining(['Создать', 'Отметить сегодня: Зарядка', 'Снять отметку: Читать 30 минут', 'Записать срыв: Сладкое после 18:00']));
  });
  it('every row carries its menu as accessibility actions', async () => {
    const tree = await mount(<GrowthScreen/>);
    const row = tree.root.findAll(node => typeof node.props.onPress === 'function' && node.props.accessibilityLabel?.startsWith('Зарядка'))[0];
    expect(row.props.accessibilityActions.map((action: {label: string}) => action.label)).toEqual(['Открыть', 'Редактировать', 'Отметить сегодня', 'Пауза', 'Привязать к цели…', 'В архив', 'Удалить']);
    const goalRow = tree.root.findAll(node => typeof node.props.onPress === 'function' && node.props.accessibilityLabel?.startsWith('Прочитать 24 книги'))[0];
    expect(goalRow.props.accessibilityActions.map((action: {label: string}) => action.label)).toEqual(['Открыть', 'Редактировать', 'Пауза', 'Готово', 'Удалить']);
  });
  it('a viewer reads without «Создать», ticks and the menu', async () => {
    asRole({preset: 'viewer', areas: {...PRESET_AREAS.viewer}});
    const tree = await mount(<GrowthScreen/>);
    expect(labels(tree)).not.toContain('Создать');
    expect(tree.root.findAll(node => node.props.accessibilityRole === 'checkbox').every(node => node.props.accessibilityState.disabled)).toBe(true);
    const row = tree.root.findAll(node => typeof node.props.onPress === 'function' && node.props.accessibilityLabel?.startsWith('Зарядка'))[0];
    expect(row.props.accessibilityActions.map((action: {label: string}) => action.label)).toEqual(['Открыть']);
  });
  it('empty: «Целей и привычек пока нет» with two words; an old server: «Нужен свежий сервер Gora»', async () => {
    mockMode = 'empty';
    const empty = await mount(<GrowthScreen/>), shown = texts(empty);
    expect(shown).toContain('Целей и привычек пока нет');
    expect(labels(empty)).toEqual(expect.arrayContaining(['Поставить цель', 'Привычка']));
    mockMode = 'old';
    expect(texts(await mount(<GrowthScreen/>))).toContain('Нужен свежий сервер Gora');
  });
  it('without access for the role the page is NoAccess, not an empty list', async () => {
    asRole({preset: 'custom', areas: {...PRESET_AREAS.owner, hub: 'none'}});
    const shown = texts(await mount(<GrowthScreen/>));
    expect(shown).toContain('Нет доступа для этого телефона');
  });
});

describe('нет доступа для роли', () => {
  it('Аналитика, Финансы, Привычка and Цель show NoAccess with one button «Назад», never an empty page', async () => {
    asRole({preset: 'custom', areas: {...PRESET_AREAS.owner, hub: 'none'}});
    for (const element of [<AnalyticsScreen date={mockToday}/>, <FinanceScreen/>, <HabitScreen habitId="h1"/>, <GoalScreen goalId="g1"/>]) {
      const tree = await mount(element);
      expect(texts(tree)).toContain('Нет доступа для этого телефона');
      expect(labels(tree)).toContain('Назад');
      expect(labels(tree)).not.toContain('Повторить');
    }
  });
});

describe('D15 Привычка и D14 Цель', () => {
  it('the habit page has the big word button, the streak, 30 cells with text labels and the comments', async () => {
    const tree = await mount(<HabitScreen habitId="h1"/>), all = flat(tree);
    expect(all).toContain('Читать 30 минут');
    expect(labels(tree)).toEqual(expect.arrayContaining(['Отметить сегодня', 'Действия с привычкой']));
    expect(all).toContain('Последние 30 дней');
    expect(all).toContain('Получается по утрам');
    expect(tree.root.findAll(node => typeof node.props.accessibilityLabel === 'string' && /, (выполнено|пропуск|не по расписанию|ещё не отмечено)$/.test(node.props.accessibilityLabel))).not.toHaveLength(0);
  });
  it('a quitting habit shows days without a relapse, the stages and «Записать срыв»', async () => {
    const tree = await mount(<HabitScreen habitId="b1"/>), all = flat(tree);
    expect(all).toContain('12 дней без срывов · цель 90');
    expect(all).toContain('Этапы');
    expect(labels(tree)).toContain('Записать срыв');
  });
  it('a viewer cannot tick or comment', async () => {
    asRole({preset: 'viewer', areas: {...PRESET_AREAS.viewer}});
    const tree = await mount(<HabitScreen habitId="h1"/>);
    expect(tree.root.findAll(node => node.props.accessibilityLabel === 'Отметить сегодня')[0].props.accessibilityState.disabled).toBe(true);
    expect(flat(tree)).not.toContain('Заметка о привычке');
  });
  it('the goal page names its sections and puts the action word on the right', async () => {
    const tree = await mount(<GoalScreen goalId="g1"/>), all = flat(tree);
    for (const word of ['Прогресс', 'Шаги', 'Привычки', 'Связано', 'Заметки', 'Выбрать книги']) expect(all).toContain(word);
    expect(labels(tree)).toEqual(expect.arrayContaining(['Прогресс: Изменить', 'Шаги: Добавить', 'Привычки: Связать', 'Заметки: Записать', 'Действия с целью']));
  });
});

describe('D17 Аналитика', () => {
  it('a ready day: four indices as «7 из 10» with a level word, discipline, hidden summary, «На сегодня» and the visible «Пересобрать»', async () => {
    const tree = await mount(<AnalyticsScreen date={mockToday}/>), all = flat(tree);
    expect(named(tree)).toEqual(expect.arrayContaining(['Настроение: 8 из 10, высокий', 'Энергия: 5 из 10, средний', 'Стресс: 2 из 10, низкий', 'Дисциплина: 80%']));
    expect(all).toContain('высокий');
    expect(all).not.toContain('Спокойный день.');
    expect(all).toContain('Лечь раньше');
    expect(labels(tree)).toEqual(expect.arrayContaining(['Скрытый текст итога. Нажмите, чтобы показать']));
    expect(all).toContain('Пересобрать');
  });
  it('a day without analytics says so and offers «Собрать»; a viewer only reads', async () => {
    mockMode = 'missing';
    expect(flat(await mount(<AnalyticsScreen date={mockToday}/>))).toContain('Аналитика ещё не собрана');
    expect(labels(await mount(<AnalyticsScreen date={mockToday}/>))).toContain('Собрать');
    asRole({preset: 'viewer', areas: {...PRESET_AREAS.viewer}});
    expect(labels(await mount(<AnalyticsScreen date={mockToday}/>))).not.toContain('Собрать');
  });
});

describe('D18 Финансы', () => {
  it('one «Добавить» in the header, four tabs, the summary in rows, Счета with the archived one, Ближайшие платежи, Операции by day; no floating button', async () => {
    const tree = await mount(<FinanceScreen/>), all = flat(tree);
    expect(labels(tree)).toEqual(expect.arrayContaining(['Добавить', 'Порядок счетов', 'Обзор', 'Долги', 'Кредитки', 'Кредиты']));
    expect(labels(tree)).not.toContain('Добавить операцию');
    for (const word of ['Счетов: 2', 'Я должен', 'В месяц', 'Счета', 'Основная карта', 'Старая карта', 'в архиве', 'Ближайшие платежи', 'Ипотека', 'Операции', 'Сегодня', 'Вчера', 'Продукты', 'Зарплата']) expect(all).toContain(word);
    expect(all).toContain('−1 840,50 ₽');
    expect(all).toContain('+210 000 ₽');
  });
  it('no accounts: «Счетов пока нет» with «Новый счёт»; a viewer has no «Добавить»', async () => {
    mockMode = 'empty';
    const tree = await mount(<FinanceScreen/>);
    expect(texts(tree)).toContain('Счетов пока нет');
    expect(labels(tree)).toContain('Новый счёт');
    asRole({preset: 'viewer', areas: {...PRESET_AREAS.viewer}});
    expect(labels(await mount(<FinanceScreen/>))).not.toContain('Добавить');
  });
});
