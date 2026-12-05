jest.mock('../../native', () => ({
  ...jest.requireActual('../../native'), bridge: {readFormDraft: jest.fn(async () => null), writeFormDraft: jest.fn(async () => undefined)},
  call: jest.fn(), errorCode: (error: unknown) => (error as {code?: string})?.code ?? '', errorText: String,
}));

import {MODULE_IDS, forgetModules, getModules, hydrateModules, isModuleOn, modulePredicate, moduleOn, normalizeModules, refreshModules, onModulesChange} from '../modules';
import {resolveTab, rootBackTarget, visibleTabs, TAB_LIST} from '../../tabs';
import {servicesFor} from '../services';
import {agendaOf, scopeOverview, summaryLines} from '../home-today';
import {buildToday} from '../widgets';
import {normalizeOverview, type TodayOverview} from '../today';
import {widgetTargetOn} from '../../screens/WidgetOpener';
import {bridge} from '../../native';

jest.mock('../../screens/WidgetOpener', () => jest.requireActual('../../screens/WidgetOpener'));
const off = (...ids: string[]) => modulePredicate({modules: Object.fromEntries(ids.map(id => [id, 'off']))});
const gone = (code: string) => Object.assign(new Error(code), {code});
afterEach(() => {forgetModules(); (bridge.writeFormDraft as jest.Mock).mockClear(); (bridge.readFormDraft as jest.Mock).mockReset().mockResolvedValue(null);});

describe('the modules config', () => {
  it('a module that is missing is on; only «off» turns it off; no config at all means everything is on', () => {
    expect(isModuleOn(null, 'spaces')).toBe(true);
    expect(isModuleOn({modules: {}}, 'spaces')).toBe(true);
    expect(isModuleOn({modules: {spaces: 'on'}}, 'spaces')).toBe(true);
    expect(isModuleOn({modules: {spaces: 'off'}}, 'spaces')).toBe(false);
    expect(MODULE_IDS).toEqual(['today', 'analytics', 'people', 'memory', 'growth', 'calendar', 'spaces', 'files', 'boards', 'finance']);
  });
  it('normalizes what the server sent: unknown ids and non-«off» values are dropped', () => {
    expect(normalizeModules({modules: {spaces: 'off', nope: 'off', files: 'on'}, rail: null, revision: 3, updatedAt: 9})).toEqual({modules: {spaces: 'off'}, revision: 3, updatedAt: 9});
    expect(normalizeModules(null)).toBeNull();
    expect(normalizeModules({})).toEqual({modules: {}, revision: undefined, updatedAt: undefined});
  });
  it('refresh stores the config and tells listeners once; an unchanged config is silent', async () => {
    const listener = jest.fn(); onModulesChange(listener);
    await refreshModules(async () => ({modules: {finance: 'off'}, rail: null, revision: 1, updatedAt: 1}));
    expect(moduleOn('finance')).toBe(false); expect(listener).toHaveBeenCalledTimes(1);
    await refreshModules(async () => ({modules: {finance: 'off'}, rail: null, revision: 2, updatedAt: 2}));
    expect(listener).toHaveBeenCalledTimes(1);
    await refreshModules(async () => ({modules: {}, rail: null, revision: 3, updatedAt: 3}));
    expect(moduleOn('finance')).toBe(true); expect(listener).toHaveBeenCalledTimes(2);
  });
  it('an old server without modules.config: every module is on (even after one was off)', async () => {
    await refreshModules(async () => ({modules: {spaces: 'off'}}));
    expect(moduleOn('spaces')).toBe(false);
    for (const code of ['NOT_FOUND', 'ITEM_NOT_FOUND', 'PROCEDURE_MISSING']) {
      await refreshModules(async () => ({modules: {spaces: 'off'}}));
      await refreshModules(async () => {throw gone(code);});
      expect(MODULE_IDS.every(id => moduleOn(id))).toBe(true);
    }
  });
  it('a failure that is not «no such procedure» (offline) keeps the last config', async () => {
    await refreshModules(async () => ({modules: {spaces: 'off'}}));
    await refreshModules(async () => {throw gone('NETWORK_UNCERTAIN');});
    expect(moduleOn('spaces')).toBe(false);
  });
  it('the last config is saved to the vault and read back after a cold start, so the bar does not flicker', async () => {
    await hydrateModules('acc');
    await refreshModules(async () => ({modules: {spaces: 'off'}}));
    const saved = (bridge.writeFormDraft as jest.Mock).mock.calls.at(-1)[1];
    expect(JSON.parse(saved.body)).toEqual({spaces: 'off'});
    forgetModules();
    (bridge.readFormDraft as jest.Mock).mockResolvedValue({body: saved.body});
    await hydrateModules('acc');
    expect(getModules()?.modules).toEqual({spaces: 'off'});
  });
});

describe('the bottom bar follows the modules', () => {
  it('TAB_LIST stays whole; «Пространства» leaves the bar while spaces is off and everything else stays', () => {
    expect(visibleTabs().map(tab => tab.id)).toEqual(['home', 'chats', 'spaces', 'more']);
    expect(visibleTabs(off('spaces')).map(tab => tab.id)).toEqual(['home', 'chats', 'more']);
    expect(visibleTabs(off('finance', 'boards', 'people')).map(tab => tab.id)).toEqual(TAB_LIST.map(tab => tab.id));
  });
  it('a tab that disappeared resolves to Главная (restore, go, a deep link); a present tab stays', () => {
    const bar = visibleTabs(off('spaces')).map(tab => tab.id);
    expect(resolveTab('spaces', bar)).toBe('home');
    expect(resolveTab('chats', bar)).toBe('chats');
    expect(resolveTab('home', bar)).toBe('home');
  });
  it('Back from a tab that is no longer in the bar goes to Главная even with a pushed screen', () => {
    const bar = visibleTabs(off('spaces')).map(tab => tab.id);
    expect(rootBackTarget('spaces', true, bar)).toBe('home');
    expect(rootBackTarget('chats', true, bar)).toBeNull();
    expect(rootBackTarget('chats', false, bar)).toBe('home');
    expect(rootBackTarget('home', false, bar)).toBeNull();
  });
});

describe('«Сервисы» follow the modules', () => {
  const ids = (sections: ReturnType<typeof servicesFor>) => sections.flatMap(section => section.rows.map(row => row.id));
  const all = ['people', 'reminders', 'calendar', 'boards', 'growth', 'analytics', 'finance', 'automations', 'files', 'memory', 'extensions'];
  it('everything on: all rows', () => expect(ids(servicesFor(() => 'full', () => true))).toEqual(all));
  it('each module takes only its own row; Напоминания and Расширения are core', () => {
    for (const id of ['people', 'calendar', 'boards', 'growth', 'analytics', 'finance', 'files', 'memory']) {
      expect(ids(servicesFor(() => 'full', off(id)))).toEqual(all.filter(row => row !== id));
    }
    expect(ids(servicesFor(() => 'full', off('today', 'spaces')))).toEqual(all);
  });
  it('a section that loses all its rows disappears with its label', () => {
    const none = servicesFor(() => 'full', off('boards', 'growth', 'analytics', 'finance', 'files', 'memory'));
    expect(none.map(section => section.id)).toEqual(['people', 'data', 'extensions']);
    expect(none.find(section => section.id === 'data')?.rows.map(row => row.id)).toEqual(['automations']);
    const people = servicesFor(() => 'full', off('people', 'calendar'));
    expect(people.find(section => section.id === 'people')?.rows.map(row => row.id)).toEqual(['reminders']);
  });
});

describe('Главная hides the parts of modules that are off', () => {
  const wire = {date: '2026-11-20', weekday: 5, isWeekend: false, ownerName: 'Анна', weather: null,
    ring: {habits: {done: 1, total: 2}, tasks: {done: 0, total: 1}, reminders: {done: 0, total: 1}, done: 1, total: 4, pct: 25},
    habits: [{id: 'h', name: 'Зарядка', color: null, dueToday: true, doneToday: false, streak: 4, week: [], month: []}],
    goals: [{id: 'g', title: 'Выучить язык'}], milestone: {habitId: 'h', name: 'Зарядка', streak: 7},
    people: {followUps: [{id: 'p', name: 'Анна'}], birthdays: [{id: 'b', name: 'Борис', inDays: 0}]},
    peopleSuggested: [{id: 's'}], money: {month: [], nextPayment: null}, lastDiary: {id: 'd'}, recap: {habitsDone: 1, tasksDone: 0, remindersDone: 0, diaryWritten: true}};
  const overview = () => normalizeOverview(wire as unknown as Partial<TodayOverview>);
  it('growth: habits, goals, milestone and the habit share of the ring go; the rest of the ring stays', () => {
    const scoped = scopeOverview(overview(), off('growth'))!;
    expect(scoped.habits).toEqual([]); expect(scoped.goals).toEqual([]); expect(scoped.milestone).toBeNull();
    expect(scoped.ring).toMatchObject({total: 2, done: 0, pct: 0, habits: {done: 0, total: 0}});
    expect(scoped.people.followUps).toHaveLength(1);
  });
  it('people, finance and spaces: follow-ups, birthdays, money and the diary page go', () => {
    const scoped = scopeOverview(overview(), off('people', 'finance', 'spaces'))!;
    expect(scoped.people).toEqual({followUps: [], birthdays: []}); expect(scoped.peopleSuggested).toEqual([]);
    expect(scoped.money).toBeNull(); expect(scoped.lastDiary).toBeNull(); expect(scoped.recap.diaryWritten).toBe(false);
    expect(scoped.habits).toHaveLength(1);
    const mood = summaryLines({overview: scoped, agenda: null, itemCount: 0, now: new Date(2026, 10, 20, 10).getTime()});
    expect(`${mood.mood} ${mood.progress}`).not.toMatch(/Анна|Борис/);
  });
  it('everything on changes nothing', () => expect(scopeOverview(overview(), () => true)).toEqual(overview()));
  it('the agenda drops events while calendar is off and board cards while boards is off', () => {
    const start = new Date(2026, 10, 20, 14).getTime(), day = new Date(2026, 10, 20).getTime();
    const wireItems = [{kind: 'event', id: 'e', title: 'Созвон', startAt: start, allDay: 0}, {kind: 'boardTask', id: 'c', title: 'Карточка', startAt: start, dueAt: start, allDay: 0, boardId: 'b'}] as never[];
    expect(agendaOf(wireItems, day)!.events).toHaveLength(1);
    expect(agendaOf(wireItems, day, off('calendar'))!.events).toHaveLength(0);
    expect(agendaOf(wireItems, day, off('boards'))!.cards).toHaveLength(0);
    expect(agendaOf(wireItems, day, off('calendar'))!.cards.length).toBe(agendaOf(wireItems, day)!.cards.length);
  });
});

describe('widgets publish nothing of modules that are off', () => {
  const NOW = new Date(2026, 10, 20, 10).getTime();
  const agenda = [
    {kind: 'event', id: 'e', title: 'Созвон', startAt: new Date(2026, 10, 20, 14).getTime(), allDay: 0},
    {kind: 'boardTask', id: 'c', sourceId: 'c', title: 'Карточка', startAt: new Date(2026, 10, 20, 9).getTime(), dueAt: new Date(2026, 10, 20, 9).getTime(), allDay: 0, boardId: 'b'},
  ] as never[];
  const habits = [{id: 'h', name: 'Зарядка', today: '2026-11-20'}] as never[];
  const kinds = (on: (id: never) => boolean) => {const out = buildToday({agenda, habits, reminders: []}, NOW, on as never); return {tasks: out.tasks.map(task => task.kind), events: out.events.length};};
  it('everything on: cards, habits and events', () => expect(kinds(() => true)).toEqual({tasks: ['card', 'habit'], events: 1}));
  it('boards off: no cards; growth off: no habits; calendar off: no events', () => {
    expect(kinds(off('boards') as never)).toEqual({tasks: ['habit'], events: 1});
    expect(kinds(off('growth') as never)).toEqual({tasks: ['card'], events: 1});
    expect(kinds(off('calendar') as never)).toEqual({tasks: ['card', 'habit'], events: 0});
    expect(kinds(off('boards', 'growth', 'calendar') as never)).toEqual({tasks: [], events: 0});
  });
  it('a widget tap into a module that is off opens Главная instead (reminders and tasks are core)', async () => {
    await refreshModules(async () => ({modules: {boards: 'off', calendar: 'off', files: 'off'}}));
    expect(['board', 'calendar', 'note'].map(target => widgetTargetOn(target as never))).toEqual([false, false, false]);
    expect(['reminders', 'task', 'projects', 'home', 'app'].every(target => widgetTargetOn(target as never))).toBe(true);
  });
});
