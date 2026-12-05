import React from 'react';
import renderer, {act} from 'react-test-renderer';

let mockServer: Record<string, {data?: unknown; error?: string}> = {};
jest.mock('../../../api', () => {
  const R = require('react');
  return {invalidate: jest.fn(), useInvalidation: jest.fn(), useResource: (path: string | null) => {
    const entry = path ? Object.entries(mockServer).find(([name]) => path.includes(name))?.[1] : undefined;
    const [data, setData] = R.useState(entry && !entry.error ? entry.data ?? null : null);
    return {data, error: entry?.error ?? '', status: 0, loading: false, refreshing: false, stale: false, reload: jest.fn(), setData};
  }};
});
jest.mock('../../../native', () => ({...jest.requireActual('../../../native'), call: jest.fn()}));

import {call} from '../../../native';
import {forgetModules, refreshModules} from '../../../gora/modules';
import {buildTodayItems, type TodayItem} from '../../../gora/home-today';
import {DaySummary} from '../DaySummary';
import {TodayList} from '../TodayList';
import {useHomeToday, type HomeToday} from '../useHomeToday';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); mockServer = {}; forgetModules(); (call as jest.Mock).mockReset();});
const render = (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; act(() => {tree = renderer.create(element); mounted.push(tree);}); return tree;};
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const press = (tree: renderer.ReactTestRenderer, label: RegExp | string) => {
  const node = tree.root.findAll(node => typeof node.props.onPress === 'function' && typeof node.props.accessibilityLabel === 'string' && (typeof label === 'string' ? node.props.accessibilityLabel === label : label.test(node.props.accessibilityLabel)))[0];
  expect(node).toBeDefined(); act(() => {node.props.onPress();});
};

const NOW = new Date(2026, 10, 20, 10, 0);
const at = (day: number, hour: number, minute = 0) => new Date(2026, 10, day, hour, minute).getTime();
const overviewWire = {date: '2026-11-20', weekday: 5, isWeekend: false, ownerName: 'Анна', weather: null,
  ring: {habits: {done: 0, total: 1}, tasks: {done: 0, total: 0}, reminders: {done: 0, total: 1}, done: 0, total: 2, pct: 0},
  habits: [{id: 'h2', name: 'Зарядка', color: null, dueToday: true, doneToday: false, streak: 4, week: [{date: '2026-11-20', weekday: 5, scheduled: true, done: false}], month: []}]};
const full = () => ({
  'diary.todayOverview': {data: overviewWire},
  'calendar.entriesList': {data: [{kind: 'event', id: 'e1', title: 'Созвон со студией', startAt: at(20, 14), allDay: 0}]},
  'reminders.list': {data: [{id: 'r1', title: 'Оплатить хостинг', dueAt: at(20, 12), status: 'open'}]},
  'analytics.day': {data: {date: '2026-11-19', status: 'ready', analytics: {date: '2026-11-19', generatedAt: 1, indices: {mood: 7, energy: 6, stress: 3, focus: 8}, discipline: 70, summary: 'Спокойный день. Вечером устал.', recommendations: [], counts: {diary: 1, habitsDone: 1, habitsScheduled: 2, tasks: 0, agents: 0, people: 0}}}},
});
let latest!: HomeToday;
function Probe({readHub = true}: {readHub?: boolean}) {latest = useHomeToday({active: true, readHub, now: NOW}); return null;}

describe('the day of Главная', () => {
  it('merges the overview, the calendar and the reminders; the summary and yesterday come with it', () => {
    mockServer = full(); render(<Probe/>);
    expect(latest.state).toBe('ready');
    expect(latest.items.map(item => item.key)).toEqual(['reminder:r1', 'event:e1', 'habit:h2']);
    expect(latest.summary).toEqual({mood: 'Сегодня ещё одно событие, в 14:00', progress: 'Впереди 2 дела'});
    expect(latest.yesterday).toEqual({kind: 'ready', text: 'Спокойный день.'});
    expect(latest.yesterdayDate).toBe('2026-11-19');
  });
  it('modules that are off leave the day: no events, no habits, no «Вчера»', async () => {
    mockServer = full();
    await refreshModules(async () => ({modules: {calendar: 'off', boards: 'off', growth: 'off', analytics: 'off'}}));
    render(<Probe/>);
    expect(latest.state).toBe('ready');
    expect(latest.items.map(item => item.key)).toEqual(['reminder:r1']);
    expect(latest.overview?.habits).toEqual([]);
    expect(latest.yesterday).toBeNull();
  });
  it('only calendar off: its events go, the habits stay', async () => {
    mockServer = full();
    await refreshModules(async () => ({modules: {calendar: 'off'}}));
    render(<Probe/>);
    expect(latest.items.map(item => item.key)).toEqual(['reminder:r1', 'habit:h2']);
    expect(latest.yesterday).toEqual({kind: 'ready', text: 'Спокойный день.'});
  });
  it('a server without the overview, the calendar and the analysis: those parts are just not there, the reminders still are', () => {
    mockServer = {...full(), 'diary.todayOverview': {error: 'Ошибка сервера (NOT_FOUND)'}, 'calendar.entriesList': {error: 'NOT_FOUND'}, 'analytics.day': {error: 'NOT_FOUND'}};
    render(<Probe/>);
    expect(latest.state).toBe('ready');
    expect(latest.items.map(item => item.key)).toEqual(['reminder:r1']);
    expect(latest.summary).toEqual({mood: 'На сегодня 1 дело', progress: null});
    expect(latest.yesterday).toBeNull();
  });
  it('when every read fails, or the role may not read, the block is hidden (never a red error)', () => {
    mockServer = {'diary.todayOverview': {error: 'x'}, 'calendar.entriesList': {error: 'x'}, 'reminders.list': {error: 'x'}};
    render(<Probe/>); expect(latest.state).toBe('hidden');
    mockServer = full(); render(<Probe readHub={false}/>); expect(latest.state).toBe('hidden');
  });
  it('ticking a habit shows it done at once, then asks the server; a failure puts it back', async () => {
    mockServer = full(); (call as jest.Mock).mockResolvedValueOnce(null);
    render(<Probe/>);
    await act(async () => {await latest.toggle('h2');});
    expect(call).toHaveBeenCalledWith('habits.logToggle', {habitId: 'h2', date: '2026-11-20'}, true);
    expect(latest.items.find(item => item.key === 'habit:h2')).toMatchObject({done: true, line: 'Привычка · серия 5'});
    expect(latest.summary.progress).toBe('Сделано 1 из 2');
    (call as jest.Mock).mockRejectedValueOnce(new Error('Нет сети'));
    await act(async () => {await latest.toggle('h2');});
    expect(latest.items.find(item => item.key === 'habit:h2')).toMatchObject({done: true});
  });
});

describe('«Сводка»', () => {
  it('up to three plain lines; «Вчера: …» opens the analysis on a tap', () => {
    const onYesterday = jest.fn();
    const tree = render(<DaySummary summary={{mood: 'Сегодня ещё 2 события, ближайшее в 14:00', progress: 'Сделано 3 из 8'}} yesterday={{kind: 'ready', text: 'Спокойный день.'}} onYesterday={onYesterday}/>);
    expect(texts(tree)).toEqual(['Сегодня ещё 2 события, ближайшее в 14:00', 'Сделано 3 из 8', 'Вчера: Спокойный день.']);
    press(tree, /^Вчера: Спокойный день/); expect(onYesterday).toHaveBeenCalled();
  });
  it('a missing analysis is a quiet link; nothing to say draws nothing', () => {
    const tree = render(<DaySummary summary={{mood: null, progress: null}} yesterday={{kind: 'make'}} onYesterday={jest.fn()}/>);
    expect(texts(tree)).toEqual(['Собрать итоги вчера']);
    expect(render(<DaySummary summary={{mood: null, progress: null}} yesterday={null} onYesterday={jest.fn()}/>).toJSON()).toBeNull();
  });
});

describe('«На сегодня»', () => {
  const item = (n: number, patch: Partial<TodayItem> = {}): TodayItem => ({key: `k${n}`, kind: 'reminder', title: `Дело ${n}`, line: 'Напоминание', value: '12:00', at: n, allDay: false, overdue: false, done: false, ...patch});
  const seven = [...Array.from({length: 6}, (_, n) => item(n)), item(9, {key: 'habit:h', kind: 'habit', title: 'Зарядка', line: 'Привычка', habitId: 'h', value: undefined})];
  const list = (patch: Partial<React.ComponentProps<typeof TodayList>> = {}, today: Partial<HomeToday> = {}) => {
    const toggle = jest.fn(async () => {}), onOpen = jest.fn(), onAll = jest.fn(), onRemind = jest.fn();
    const tree = render(<TodayList today={{items: seven, state: 'ready', toggle, ...today}} onOpen={onOpen} onAll={onAll} onRemind={onRemind} {...patch}/>);
    return {tree, toggle, onOpen, onAll, onRemind};
  };
  it('four rows and «Все 7»; the link opens the full list', () => {
    const {tree, onAll} = list();
    const all = texts(tree);
    expect(all).toContain('На сегодня'); expect(all).toContain('Все 7');
    expect(all.filter(text => /^Дело \d$/.test(text))).toHaveLength(4);
    expect(all).not.toContain('Зарядка');
    press(tree, 'Все 7'); expect(onAll).toHaveBeenCalled();
  });
  it('the full list shows every row and no «Все»', () => {
    const {tree} = list({shown: Infinity, heading: false});
    expect(texts(tree)).toContain('Зарядка'); expect(texts(tree)).not.toContain('На сегодня'); expect(texts(tree).some(text => /^Все /.test(text))).toBe(false);
  });
  it('a tap on a habit ticks it; a tap on anything else opens its screen', () => {
    const {tree, toggle, onOpen} = list({shown: Infinity});
    press(tree, /^Зарядка\. Нажмите/); expect(toggle).toHaveBeenCalledWith('h');
    press(tree, /^Дело 1\./); expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({key: 'k1'}));
  });
  it('a done habit says so in words', () => {
    const {tree} = list({shown: Infinity}, {items: [item(1, {key: 'habit:h', kind: 'habit', title: 'Зарядка', line: 'Привычка', habitId: 'h', done: true})]});
    expect(tree.root.findAll(node => typeof node.props.accessibilityLabel === 'string' && /Выполнено/.test(node.props.accessibilityLabel)).length).toBeGreaterThan(0);
  });
  it('an empty day: one quiet line and «Напомнить»', () => {
    const {tree, onRemind} = list({}, {items: []});
    expect(texts(tree)).toEqual(['На сегодня', 'На сегодня ничего не запланировано', 'Напомнить']);
    press(tree, 'Напомнить'); expect(onRemind).toHaveBeenCalled();
  });
  it('loading shows skeletons, a block that could not be read is not there', () => {
    expect(list({}, {items: [], state: 'loading'}).tree.root.findAll(node => node.props.accessibilityLabel === 'Напомнить')).toHaveLength(0);
    expect(list({}, {state: 'hidden'}).tree.toJSON()).toBeNull();
  });
  it('built from real merged data it keeps the order of the day', () => {
    const items = buildTodayItems({agenda: null, reminders: [], habits: [{id: 'h', name: 'Зарядка', dueToday: true, doneToday: false, streak: 0}], now: NOW.getTime()});
    const {tree} = list({}, {items});
    expect(texts(tree)).toContain('Зарядка');
  });
});
