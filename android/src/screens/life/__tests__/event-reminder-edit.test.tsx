/**
 * C-09 / D-14: editing an all-day event keeps its range, an event without an end gets none, and moving a weekly reminder moves the weekday of its rule.
 */
import React from 'react';
import renderer, {act} from 'react-test-renderer';
jest.mock('react-native/src/private/animated/NativeAnimatedHelper', () => {
  const actual = jest.requireActual('react-native/src/private/animated/NativeAnimatedHelper');
  return {...actual, __esModule: true, default: {...actual.default, shouldUseNativeDriver: () => false}, shouldUseNativeDriver: () => false};
});
const mockCall = jest.fn();
jest.mock('../../../api', () => ({invalidate: jest.fn(), useInvalidation: jest.fn(), useResource: () => ({data: null, loading: false, error: '', refreshing: false, stale: false, status: 0, reload: jest.fn(), setData: jest.fn()})}));
jest.mock('../../../native', () => {const actual = jest.requireActual('../../../native'); return {...actual, call: (...args: unknown[]) => mockCall(...args), bridge: {readFormDraft: async () => null, writeFormDraft: async () => {}, eraseFormDraft: async () => {}}};});
jest.mock('../../../nav', () => ({useNav: () => ({push: jest.fn(), pop: jest.fn()}), useScreenActive: () => true}));
jest.mock('../../../gora/session', () => ({useSession: () => ({phase: 'connected', problem: null, offline: false}), reconnect: jest.fn()}));
jest.mock('../../../gora/life', () => {const actual = jest.requireActual('../../../gora/life'); return {...actual, resyncNotifications: jest.fn(async () => {})};});
import {ReminderSheet} from '../RemindersScreen';
import {allDayEnd, allDayLastDay, eventPatch, type EventSnapshot} from '../../../gora/calendar-ui';
import {quickTimes, recurrenceAfterMove, toReminder, weekdayCode, type ReminderWire} from '../../../gora/life';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();

describe('C-09 eventPatch', () => {
  const vacation: EventSnapshot = {title: 'Отпуск', description: '', start: at(2026, 11, 10), end: at(2026, 11, 14), allDay: true, alertMinutes: null};
  const draft = (over: Partial<Parameters<typeof eventPatch>[1]> = {}) => ({title: 'Отпуск', description: '', startMs: at(2026, 11, 10), endMs: at(2026, 11, 14), allDay: true, alertMinutes: null, ...over});
  it('a title edit of a multi-day all-day event sends the title only', () => {
    expect(eventPatch(vacation, draft({title: 'Отпуск в горах'}))).toEqual({title: 'Отпуск в горах'});
    expect(eventPatch(vacation, draft())).toEqual({});
  });
  it('compares all-day moments by local day (the server may keep another hour)', () => {
    const odd = {...vacation, start: at(2026, 11, 10, 3), end: at(2026, 11, 14, 23, 59)};
    expect(eventPatch(odd, draft({title: 'x'}))).toEqual({title: 'x'});
  });
  it('a changed last day or a moved range is sent', () => {
    expect(eventPatch(vacation, draft({endMs: at(2026, 11, 16)}))).toEqual({endAt: at(2026, 11, 16)});
    expect(eventPatch(vacation, draft({startMs: at(2026, 11, 11), endMs: at(2026, 11, 15)}))).toEqual({startAt: at(2026, 11, 11), endAt: at(2026, 11, 15)});
    expect(eventPatch(vacation, draft({startMs: at(2026, 11, 11), endMs: null}))).toEqual({startAt: at(2026, 11, 11), endAt: null});
  });
  it('an event without an end keeps none; a timed event keeps its own end', () => {
    const open: EventSnapshot = {title: 'Звонок', description: 'о', start: at(2026, 11, 10, 9), end: null, allDay: false, alertMinutes: 15};
    expect(eventPatch(open, {title: 'Звонок маме', description: 'о', startMs: open.start, endMs: null, allDay: false, alertMinutes: 15})).toEqual({title: 'Звонок маме'});
    const timed: EventSnapshot = {...open, end: at(2026, 11, 10, 10)};
    expect(eventPatch(timed, {title: 'Звонок', description: '', startMs: timed.start, endMs: timed.end, allDay: false, alertMinutes: null, recurrence: null})).toEqual({description: null, alertMinutes: null, recurrence: null});
  });
  it('toggling all-day is sent with the new range', () => {
    const timed: EventSnapshot = {title: 'A', description: '', start: at(2026, 11, 10, 9), end: at(2026, 11, 10, 10), allDay: false, alertMinutes: null};
    expect(eventPatch(timed, {title: 'A', description: '', startMs: at(2026, 11, 10), endMs: null, allDay: true, alertMinutes: null})).toEqual({startAt: at(2026, 11, 10), endAt: null, allDay: true});
  });
  it('the form helpers: last day of an event and the end of an all-day draft', () => {
    expect(allDayLastDay(at(2026, 11, 10), at(2026, 11, 14, 23, 59))).toBe(at(2026, 11, 14));
    expect(allDayLastDay(at(2026, 11, 10, 5), null)).toBe(at(2026, 11, 10));
    expect(allDayEnd(at(2026, 11, 10), at(2026, 11, 10))).toBeNull();
    expect(allDayEnd(at(2026, 11, 10), at(2026, 11, 13, 8))).toBe(at(2026, 11, 13));
  });
});

describe('D-14 weekly reminder moves its weekday', () => {
  const monday = at(2026, 11, 2, 9), thursday = at(2026, 11, 5, 9);
  it('weekdayCode', () => {
    expect([monday, thursday, at(2026, 11, 8, 9)].map(ms => weekdayCode(ms))).toEqual(['MO', 'TH', 'SU']);
  });
  it('a weekly rule is rebuilt by the server from the new time; a custom single-day rule gets the new weekday', () => {
    expect(recurrenceAfterMove('FREQ=WEEKLY;BYDAY=MO', monday, thursday)).toBe('weekly');
    expect(recurrenceAfterMove('FREQ=WEEKLY', monday, thursday)).toBe('weekly');
    expect(recurrenceAfterMove('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO', monday, thursday)).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=TH');
    expect(recurrenceAfterMove('RRULE:FREQ=WEEKLY;COUNT=5;BYDAY=MO', monday, thursday)).toBe('FREQ=WEEKLY;COUNT=5;BYDAY=TH');
  });
  it('leaves the rule alone when it does not depend on the weekday or the weekday did not change', () => {
    expect(recurrenceAfterMove(null, monday, thursday)).toBeUndefined();
    expect(recurrenceAfterMove('FREQ=DAILY', monday, thursday)).toBeUndefined();
    expect(recurrenceAfterMove('FREQ=MONTHLY', monday, thursday)).toBeUndefined();
    expect(recurrenceAfterMove('FREQ=WEEKLY;BYDAY=MO,TH', monday, thursday)).toBeUndefined();
    expect(recurrenceAfterMove('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', monday, thursday)).toBeUndefined();
    expect(recurrenceAfterMove('FREQ=WEEKLY;BYDAY=MO', monday, monday + 3600000)).toBeUndefined();
  });

  const wire = (over: Partial<ReminderWire>): ReminderWire => ({id: 'r1', title: 'Зарядка', notes: null, dueAt: 0, rrule: null, status: 'open', ...over});
  async function saveMoved(rrule: string | null) {
    const first = quickTimes()[0]!;
    // the reminder is due three days away from the first quick time, so that quick time is another weekday
    const reminder = toReminder(wire({dueAt: first.ms + 3 * 86400000, rrule, timeZone: null}));
    mockCall.mockImplementation(async (_path: string, input: unknown) => ({...wire({dueAt: first.ms, rrule}), ...(input as object)}));
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<ReminderSheet visible onClose={jest.fn()} reminder={reminder}/>); await Promise.resolve(); await Promise.resolve();});
    const chip = tree.root.findAll(node => node.props.label === first.label && typeof node.props.onPress === 'function')[0];
    await act(async () => {chip.props.onPress();});
    const save = tree.root.findAll(node => node.props.title === 'Сохранить' && typeof node.props.onPress === 'function')[0];
    await act(async () => {save.props.onPress(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();});
    act(() => tree.unmount());
    return {first, call: mockCall.mock.calls.find(item => item[0] === 'reminders.update')};
  }
  beforeEach(() => mockCall.mockReset());
  it('the sheet sends «weekly» with the new time when a weekly reminder is moved to another weekday', async () => {
    const reminderDay = weekdayCode(quickTimes()[0]!.ms + 3 * 86400000);
    const {first, call} = await saveMoved(`FREQ=WEEKLY;BYDAY=${reminderDay}`);
    expect(call?.[1]).toEqual({id: 'r1', dueAt: first.ms, recurrence: 'weekly'});
  });
  it('an unrepeated reminder is moved without a rule', async () => {
    const {first, call} = await saveMoved(null);
    expect(call?.[1]).toEqual({id: 'r1', dueAt: first.ms});
  });
});
