import type {CalendarSyncStatus} from '../../calendar-sync';
import type {PushState} from '../../push-native';
import {
  QUIET_STEP, agoText, calendarLine, calendarValue, events, exactValue, joinMinute, notifyLine, notifyValue, pushSheet, pushValue, quietNote, shiftMinute, splitMinute, widgetsLine,
} from '../notify-page';

const push = (patch: Partial<PushState> = {}): PushState => ({installed: 1, distributor: 'ntfy', endpoint: true, server: true, failure: null, ...patch});
const cal = (patch: Partial<CalendarSyncStatus> = {}): CalendarSyncStatus => ({enabled: true, calendarId: 7, calendarName: 'Gora', mapped: 34, lastSync: 1000, lastPhoneScan: null, lastError: null, pendingToServer: 0, permission: true, watching: true, ...patch});

describe('«Сейчас» (C44)', () => {
  it('notifications: Вкл / Выкл, and the reason under Выкл', () => {
    expect(notifyValue(null)).toBe('…');
    expect(notifyValue({notify: true, exact: true})).toBe('Вкл');
    expect(notifyValue({notify: false, exact: false})).toBe('Выкл');
    expect(notifyLine({notify: false, exact: false})).toBe('Выключены в Android');
    expect(notifyLine({notify: true, exact: false})).toBeUndefined();
    expect(exactValue({notify: true, exact: false})).toBe('Нужно разрешение');
    expect(exactValue({notify: true, exact: true})).toBe('Вкл');
  });
  it('«Когда Gora закрыта»: through ntfy, not set up, a warning for a failure', () => {
    expect(pushValue(push())).toEqual({text: 'Через ntfy', tone: 'muted'});
    expect(pushValue(push({distributor: null, endpoint: false}))).toEqual({text: 'Не настроено', tone: 'muted'});
    expect(pushValue(push({failure: 'connector:NETWORK'}))).toEqual({text: 'Не работает', tone: 'warning'});
    expect(pushValue(push({endpoint: false})).text).toBe('Подключаем…');
  });
});

describe('quiet hours', () => {
  it('the live sentence and the five-minute grid', () => {
    expect(quietNote({enabled: true, startMinute: 23 * 60, endMinute: 8 * 60})).toBe('Тихо с 23:00 до 08:00. Всё остаётся в разделе «Что ждёт вас».');
    expect(quietNote({enabled: false, startMinute: 0, endMinute: 0})).toBe('Уведомления приходят в любое время.');
    expect(splitMinute(23 * 60 + 2)).toEqual({hour: 23, minute: 0});
    expect(splitMinute(23 * 60 + 3)).toEqual({hour: 23, minute: 5});
    expect(QUIET_STEP).toBe(5);
    expect(joinMinute(7, 55)).toBe(7 * 60 + 55);
  });
  it('the clock wraps around midnight both ways', () => {
    expect(shiftMinute(23 * 60 + 30, 60)).toBe(30);
    expect(shiftMinute(10, -60)).toBe(23 * 60 + 10);
  });
});

describe('the sheet of the push channel (C45)', () => {
  it('no app: install ntfy; apps but none chosen: choose; working: change and disconnect', () => {
    expect(pushSheet(push({installed: 0, distributor: null, endpoint: false}))).toMatchObject({dot: 'none', value: 'Не настроено', install: true, choose: null, disable: false});
    expect(pushSheet(push({installed: 2, distributor: null, endpoint: false}))).toMatchObject({value: 'Не выбрано', choose: 'Выбрать приложение', install: false});
    expect(pushSheet(push())).toMatchObject({dot: 'ok', value: 'Работает через ntfy', choose: 'Сменить', disable: true});
  });
  it('a failure says why in words; waiting for the address is not a failure', () => {
    expect(pushSheet(push({failure: 'connector:NETWORK'}))).toMatchObject({dot: 'bad', value: 'Не работает'});
    expect(pushSheet(push({endpoint: false}))).toMatchObject({dot: 'wait', value: 'Подключаем: ntfy'});
  });
  it('the server that has not got the address: without a link it will learn it later, right after the choice it is still connecting, later it is a failure', () => {
    const state = push({server: false});
    expect(pushSheet(state, {offline: true})).toMatchObject({dot: 'wait', note: 'Сервер узнает адрес, когда появится связь.'});
    expect(pushSheet(state, {fresh: true})).toMatchObject({dot: 'wait', value: 'Подключаем: ntfy'});
    expect(pushSheet(state)).toMatchObject({dot: 'bad', value: 'Не работает', note: expect.stringContaining('Сервер не получил адрес')});
  });
});

describe('the phone calendar (C47)', () => {
  it('the value in C44 and the line under the switch', () => {
    expect(calendarValue(null)).toBe('…');
    expect(calendarValue(cal({enabled: false}))).toBe('Выкл');
    expect(calendarValue(cal())).toBe('Календарь «Gora» · 34 события');
    expect(events(1)).toBe('1 событие');
    expect(events(5)).toBe('5 событий');
    const ago = () => '5 мин назад';
    expect(calendarLine(cal({enabled: false}), null, ago).text).toMatch(/в обе стороны/u);
    expect(calendarLine(cal(), null, ago).text).toBe('Календарь «Gora» · 34 события · синхр. 5 мин назад');
    expect(calendarLine(cal({permission: false}), null, ago)).toEqual({text: 'Нет доступа к календарю', tone: 'warning'});
    expect(calendarLine(cal(), 'Синхронизируем…', ago).text).toBe('Синхронизируем…');
  });
  it('the time since the last pass is relative, then a day and a clock', () => {
    const now = new Date(2026, 10, 20, 12, 0).getTime();
    expect(agoText(now - 20_000, now)).toBe('только что');
    expect(agoText(now - 5 * 60_000, now)).toBe('5 мин назад');
    expect(agoText(now - 3 * 3600_000, now)).toBe('сегодня 09:00');
  });
});

describe('«Внешний вид» (C46)', () => {
  it('the widgets line counts the widgets or invites to add one', () => {
    expect(widgetsLine(null)).toBeUndefined();
    expect(widgetsLine(0)).toBe('Добавьте виджет Gora на главный экран');
    expect(widgetsLine(1)).toBe('На экране 1 виджет');
    expect(widgetsLine(2)).toBe('На экране 2 виджета');
    expect(widgetsLine(5)).toBe('На экране 5 виджетов');
  });
});
