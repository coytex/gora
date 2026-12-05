import {agentStatusLabel, aiTip, applyHabitToggle, assetIdOf, birthdayLabel, clampQuote, dateline, dayProgress, deadlineNote, diaryEntryTitle, diaryWhen, formatMoney, groupWeekAhead, habitsMeta, isDateLikeTitle, moneyLine, monthStrip, peopleFact, quickReminderDefault, suggestPeople, visibleGoals, weekDayLabel, deadlineLabel, followUpLabel, formatElapsed, inDaysLabel, isLastDueHabitJustChecked, isUnsupported, normalizeOverview, ringCentre, ringFraction, ringSegments, tipActionLabel, todayInput, toYmd, weatherLabel, type TodayOverview} from '../today';

const habit = (id: string, due: boolean, done: boolean) => ({id, name: id, color: null, dueToday: due, doneToday: done, streak: 2, week: [{date: '2026-10-24', weekday: 6, scheduled: true, done}], month: [done]});
const overview: TodayOverview = {
  date: '2026-10-24', weekday: 6, isWeekend: true, ownerName: 'Анна', weather: null,
  ring: {habits: {done: 1, total: 2}, tasks: {done: 0, total: 1}, reminders: {done: 0, total: 0}, done: 1, total: 3, pct: 33},
  habits: [habit('a', true, true), habit('b', true, false)], milestone: null, goals: [], people: {followUps: [], birthdays: []}, tips: [],
  recap: {habitsDone: 1, tasksDone: 0, remindersDone: 0, diaryWritten: false}, agents: [], lastDiary: null, agentsDone: [], peopleSuggested: [], weekAhead: [], money: null,
};

describe('today helpers (2.0.0-beta.15)', () => {
  it('builds the phone-local input for diary.todayOverview', () => {
    const now = new Date(2026, 9, 24, 15, 30);
    const input = todayInput(now);
    expect(input.today).toBe('2026-10-24');
    expect(input.startMs).toBe(new Date(2026, 9, 24).getTime());
    expect(input.endMs).toBe(new Date(2026, 9, 25).getTime() - 1);
    expect(toYmd(new Date(2026, 0, 5))).toBe('2026-01-05');
  });
  it('recognises an older server without the procedure', () => {
    expect(isUnsupported('Ошибка сервера (NOT_FOUND)', 0)).toBe(true);
    expect(isUnsupported('', 404)).toBe(true);
    expect(isUnsupported('Нет сети', 0)).toBe(false);
  });
  it('ring math: clamps, three rings outer first, never shows 0%', () => {
    expect(ringFraction({done: 0, total: 0})).toBe(0);
    expect(ringFraction({done: 9, total: 4})).toBe(1);
    const segments = ringSegments({habits: {done: 1, total: 2}, tasks: {done: 0, total: 0}, reminders: {done: 3, total: 3}}, 128, 10, 4);
    expect(segments.map(segment => segment.key)).toEqual(['habits', 'tasks', 'reminders']);
    expect(segments[0].radius).toBe(59); expect(segments[1].radius).toBe(45); expect(segments[2].radius).toBe(31);
    expect(segments[0].dashOffset).toBeCloseTo(segments[0].circumference / 2, 6);
    expect(segments[1].planned).toBe(false);
    expect(ringCentre({done: 0, total: 0, pct: null})).toBeNull();
    expect(ringCentre({done: 0, total: 2, pct: 0})).toEqual({big: '2', small: 'дела впереди'});
    expect(ringCentre({done: 3, total: 5, pct: 60})).toEqual({big: '3 из 5', small: 'сделано'});
  });
  it('confetti only on the last due habit, and the optimistic toggle moves the ring', () => {
    expect(isLastDueHabitJustChecked(overview.habits, 'b')).toBe(true);
    expect(isLastDueHabitJustChecked(overview.habits, 'a')).toBe(false);
    expect(isLastDueHabitJustChecked([habit('a', true, false), habit('b', true, false)], 'b')).toBe(false);
    const next = applyHabitToggle(overview, 'b');
    expect(next.habits[1].doneToday).toBe(true);
    expect(next.habits[1].week[0].done).toBe(true);
    expect(next.ring.habits).toEqual({done: 2, total: 2});
    expect(next.ring.done).toBe(2); expect(next.ring.pct).toBe(67);
    expect(next.recap.habitsDone).toBe(2);
    expect(applyHabitToggle(next, 'b').ring.done).toBe(1);
  });
  it('normalises an incomplete overview instead of crashing', () => {
    expect(normalizeOverview(null)).toBeNull();
    const loose = normalizeOverview({ring: {habits: {done: 1, total: 1}}} as never)!;
    expect(loose.ring.total).toBe(1); expect(loose.ring.pct).toBe(100);
    expect(loose.habits).toEqual([]); expect(loose.tips).toEqual([]); expect(loose.agents).toEqual([]);
    expect(normalizeOverview({ring: {habits: {done: 0, total: 0}, tasks: {done: 0, total: 0}, reminders: {done: 0, total: 0}}} as never)!.ring.pct).toBeNull();
  });
  it('labels', () => {
    expect(formatElapsed(4000)).toBe('только что'); expect(formatElapsed(40000)).toBe('40 с'); expect(formatElapsed(12 * 60000)).toBe('12 мин'); expect(formatElapsed(65 * 60000)).toBe('1 ч 05 мин');
    expect(followUpLabel(0)).toBe('сегодня'); expect(followUpLabel(3)).toBe('просрочено на 3 дня');
    expect(inDaysLabel(0)).toBe('сегодня'); expect(inDaysLabel(1)).toBe('завтра'); expect(inDaysLabel(5)).toBe('через 5 дней');
    expect(deadlineLabel(null)).toBeNull(); expect(deadlineLabel(-2)).toBe('дедлайн прошёл 2 дня назад'); expect(deadlineLabel(0)).toBe('дедлайн сегодня'); expect(deadlineLabel(12)).toBe('осталось 12 дней');
    expect(weatherLabel({temperatureC: 11.6, conditions: 'Облачно'})).toBe('+12°, облачно'); expect(weatherLabel({temperatureC: -3, conditions: null})).toBe('-3°');
    expect(tipActionLabel({type: 'remind', label: '', title: 'x'})).toBe('Напомнить позже');
    expect(tipActionLabel({type: 'goal', goalId: 'g', label: 'Открыть цель'})).toBe('Открыть цель');
  });

  it('normalises the journal-page fields of today-20261024-v5 and tolerates their absence', () => {
    expect(normalizeOverview({ring: {habits: {done: 0, total: 0}}} as never)!).toMatchObject({lastDiary: null, agentsDone: [], peopleSuggested: [], weekAhead: [], money: null});
    const full = normalizeOverview({...overview, lastDiary: {entryId: 'e1', title: 'Saturday, October 24, 2026', line: 'строка', at: '2026-10-24T11:05:00.000Z', mood: null}, habits: [{...habit('a', true, true), month: [1, 0, true] as never}],
      peopleSuggested: [{id: 'p', name: 'Вика', relationship: 'Бывший партнёр', photoUrl: 'gora-asset://abc123', reason: 'silence', days: 86}, {id: '', name: 'x'} as never], money: {month: [{currency: 'RUB', spent: 150000, income: 0}], nextPayment: null}})!;
    expect(full.lastDiary?.entryId).toBe('e1'); expect(full.habits[0].month).toEqual([true, false, true]); expect(full.peopleSuggested).toHaveLength(1); expect(full.money?.month[0].spent).toBe(150000);
  });
  it('masthead: dateline, day count without zeros, habits meta only once something is done', () => {
    expect(dateline(new Date(2026, 9, 24))).toBe('СУББОТА, 24 ОКТЯБРЯ');
    expect(dayProgress({done: 0, total: 0})).toEqual({kind: 'none'});
    expect(dayProgress({done: 0, total: 2})).toEqual({kind: 'ahead', total: 2});
    expect(dayProgress({done: 1, total: 2})).toEqual({kind: 'partial', done: 1, total: 2, fraction: .5});
    expect(dayProgress({done: 2, total: 2})).toEqual({kind: 'complete', total: 2});
    expect(habitsMeta({done: 0, total: 2})).toBeNull(); expect(habitsMeta({done: 1, total: 2})).toBe('1 из 2'); expect(habitsMeta({done: 2, total: 2})).toBe('все отмечены');
    expect(monthStrip([true, false], 5)).toEqual([{done: false, today: false}, {done: false, today: false}, {done: false, today: false}, {done: true, today: false}, {done: false, today: true}]);
  });
  it('people: server photo url → asset id, one fact per reason, fallback list on an older server', () => {
    expect(assetIdOf('gora-asset://abc123')).toBe('abc123'); expect(assetIdOf('gora-asset:///abc123/')).toBe('abc123'); expect(assetIdOf(null)).toBeNull(); expect(assetIdOf('https://x/y.png')).toBeNull();
    expect(peopleFact('followup', 3)).toBe('ждёт ответа 3 дня'); expect(peopleFact('followup', 0)).toBe('ждёт ответа с сегодня');
    expect(peopleFact('silence', 86)).toBe('не общались 86 дней'); expect(peopleFact('silence', null)).toBe('давно не общались');
    expect(peopleFact('birthday', 0)).toBe('день рождения сегодня'); expect(peopleFact('birthday', 2)).toBe('день рождения через 2 дня'); expect(birthdayLabel(5, 30)).toBe('через 5 дней исполнится 30');
    // P0: never rebuilt from followUps/birthdays — the server's filtered list only.
    expect(suggestPeople({peopleSuggested: []})).toEqual([]);
    expect(suggestPeople({peopleSuggested: [{id: 'z', name: 'Z', relationship: 'друг', photoUrl: null, reason: 'silence', days: 1}]})).toHaveLength(1);
  });
  it('goals: only moved or stepped ones; overdue is a calm prompt', () => {
    expect(visibleGoals([{pct: 0, nextStep: null}, {pct: 10, nextStep: null}, {pct: null, nextStep: 'шаг'}, {pct: 0, nextStep: '  '}])).toHaveLength(2);
    expect(deadlineNote(null)).toBeNull(); expect(deadlineNote(-1)).toEqual({text: 'срок прошёл', overdue: true}); expect(deadlineNote(0)?.text).toBe('срок сегодня'); expect(deadlineNote(3)?.text).toBe('3 дня до срока');
  });
  it('diary: hides date-like titles, says when, clamps the quote, titles a quick entry', () => {
    expect(isDateLikeTitle('Saturday, October 24, 2026')).toBe(true); expect(isDateLikeTitle('24 октября 2026')).toBe(true); expect(isDateLikeTitle('24.10.2026')).toBe(true); expect(isDateLikeTitle('')).toBe(true);
    expect(isDateLikeTitle('Мысли о 2026 годе')).toBe(false); expect(isDateLikeTitle('Прогулка')).toBe(false);
    const now = new Date(2026, 9, 24, 18, 0);
    expect(diaryWhen(new Date(2026, 9, 24, 14, 5).getTime(), now)).toBe('сегодня, 14:05'); expect(diaryWhen(new Date(2026, 9, 23, 21, 10).toISOString(), now)).toBe('вчера, 21:10');
    expect(diaryWhen(new Date(2026, 9, 12, 9, 0).getTime(), now)).toBe('12 окт.'); expect(diaryWhen('nope', now)).toBe('');
    expect(clampQuote('  короткая   строка ')).toBe('короткая строка'); expect(clampQuote('слово '.repeat(60), 40).endsWith('…')).toBe(true); expect(clampQuote('слово '.repeat(60), 40).length).toBeLessThanOrEqual(41);
    expect(diaryEntryTitle(new Date(2026, 9, 24))).toBe('24 октября 2026');
  });
  it('week ahead groups by day after today with a time column and payment amounts', () => {
    const nowMs = new Date(2026, 9, 24, 18, 0).getTime(), at = (d: number, h: number, m = 0) => new Date(2026, 9, d, h, m).toISOString();
    const groups = groupWeekAhead([
      {kind: 'event', id: 'e', title: 'Встреча', at: at(27, 14), allDay: false, amount: null, currency: null},
      {kind: 'payment', id: 'p', title: 'Аренда', at: at(27, 0), allDay: false, amount: 1200000, currency: 'RUB'},
      {kind: 'reminder', id: 'r', title: 'Сегодня же', at: at(24, 20), allDay: false, amount: null, currency: null},
      {kind: 'task', id: 't', title: 'Доска', at: at(25, 0), allDay: true, amount: null, currency: null},
    ], nowMs);
    expect(groups.map(group => group.label)).toEqual(['Вс, 25 окт', 'Вт, 27 окт']);
    expect(groups[0].items[0]).toMatchObject({time: 'весь день', money: null});
    expect(groups[1].items.map(item => item.id)).toEqual(['p', 'e']); expect(groups[1].items[0].time).toBe(''); expect(groups[1].items[0].money).toBe(formatMoney(1200000, 'RUB')); expect(groups[1].items[1].time).toBe('14:00');
    expect(weekDayLabel(new Date(2026, 9, 27))).toBe('Вт, 27 окт');
  });
  it('money line leaves zero parts out and is null without anything to say', () => {
    const now = new Date(2026, 9, 24);
    expect(moneyLine(null, now)).toBeNull(); expect(moneyLine({month: [{currency: 'RUB', spent: 0, income: 0}], nextPayment: null}, now)).toBeNull();
    const line = moneyLine({month: [{currency: 'RUB', spent: 150000, income: 0}], nextPayment: {name: 'Аренда', date: new Date(2026, 10, 3).toISOString(), amount: 1200000, currency: 'RUB', daysLeft: 10}}, now)!;
    expect(line.startsWith('октябрь: потрачено ')).toBe(true); expect(line).toContain('следующий платёж 3 нояб — '); expect(line).not.toContain('доход');
    expect(moneyLine({month: [], nextPayment: {name: 'x', date: 0, amount: 100, currency: 'RUB', daysLeft: 1}}, now)).toContain('завтра — ');
    expect(moneyLine({month: [], balances: [{currency: 'USD', balance: 41000}], nextPayment: null})).toBe(`на счетах ${new Intl.NumberFormat('ru-RU', {style: 'currency', currency: 'USD', maximumFractionDigits: 0, minimumFractionDigits: 0}).format(410)}`);
  });
  it('agents, tips and the quick-add default', () => {
    expect(agentStatusLabel('completed')).toBe('готово'); expect(agentStatusLabel('failed')).toBe('ошибка'); expect(agentStatusLabel('running')).toBe('в работе'); expect(agentStatusLabel('cancelled')).toBe('остановлено');
    expect(aiTip([{id: 'g', kind: 'goal', title: 'Шаг', body: 'x', actions: []}, {id: 'a', kind: 'ai', title: 'Совет', body: 'факт', actions: []}])?.id).toBe('a'); expect(aiTip([{id: 'g', kind: 'goal', title: 'Шаг', body: 'x', actions: []}])).toBeNull();
    expect(quickReminderDefault(new Date(2026, 9, 24, 10, 0))).toBe(new Date(2026, 9, 24, 20, 0).getTime());
    expect(quickReminderDefault(new Date(2026, 9, 24, 19, 45))).toBe(new Date(2026, 9, 25, 9, 0).getTime());
  });
});
