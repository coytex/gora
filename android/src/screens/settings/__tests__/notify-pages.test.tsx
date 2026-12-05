import React from 'react';
import {Alert, Linking} from 'react-native';
import renderer, {act} from 'react-test-renderer';

const mockNav = {push: jest.fn(), pop: jest.fn(), pushMany: jest.fn(), popToRoot: jest.fn(), depth: 1, screens: () => [], popTo: () => false};
const mockToast = {show: jest.fn()};
const mockRpc = jest.fn();
const mockSetTheme = jest.fn();
let mockResources: Record<string, unknown> = {};
let mockSession: Record<string, unknown> = {};
const mockNotifications = {status: jest.fn(), openExactSettings: jest.fn(), openChannelSettings: jest.fn(), test: jest.fn()};
const mockQuiet = {quietHours: jest.fn(), setQuietHours: jest.fn(), requestNotifications: jest.fn()};
const mockPush = {state: jest.fn(), choose: jest.fn(), disable: jest.fn()};
const mockCalendar = {available: jest.fn(() => true), status: jest.fn(), requestPermission: jest.fn(), calendars: jest.fn(), createCalendar: jest.fn(), enable: jest.fn(), disable: jest.fn(), runNow: jest.fn()};
const mockWidgets = {available: jest.fn(() => true), status: jest.fn(), setShowContent: jest.fn()};
jest.mock('../../../nav', () => ({useNav: () => mockNav, useScreenActive: () => true}));
jest.mock('../../../api', () => ({invalidate: jest.fn(), useInvalidation: jest.fn(), useResource: (path: string | null) => ({data: path ? mockResources[String(path).split('?')[0]] ?? null : null, error: '', loading: false, refreshing: false, reload: jest.fn(), setData: jest.fn(), forbidden: null})}));
jest.mock('../../../native', () => { const actual = jest.requireActual('../../../native'); return {...actual, call: jest.fn(), Native: {...actual.Native, setThemePreference: (...args: unknown[]) => mockSetTheme(...args)}}; });
jest.mock('../../../gora/session', () => ({useSession: () => mockSession, reconnect: jest.fn(), disconnectDevice: jest.fn()}));
jest.mock('../../../components/Toast', () => ({...jest.requireActual('../../../components/Toast'), useToast: () => mockToast}));
jest.mock('../../../gora/settings/rpc', () => ({rpc: (...args: unknown[]) => mockRpc(...args)}));
function mockLazy<T extends object>(get: () => T): T {return new Proxy({} as T, {get: (_target, key) => (get() as Record<string | symbol, unknown>)[key]});}
jest.mock('../../../gora/device', () => ({...jest.requireActual('../../../gora/device'), notifications: mockLazy(() => mockNotifications)}));
jest.mock('../../../gora/waiting-native', () => ({...jest.requireActual('../../../gora/waiting-native'), waitingNative: mockLazy(() => mockQuiet)}));
jest.mock('../../../gora/push-native', () => ({...jest.requireActual('../../../gora/push-native'), pushNative: mockLazy(() => mockPush)}));
jest.mock('../../../gora/calendar-sync', () => ({...jest.requireActual('../../../gora/calendar-sync'), calendarSync: mockLazy(() => mockCalendar ?? jest.requireActual('../../../gora/calendar-sync').calendarSync)}));
jest.mock('../../../gora/widgets', () => ({...jest.requireActual('../../../gora/widgets'), widgets: mockLazy(() => mockWidgets)}));

import {resetAccess, roleFromWhoami, setRole} from '../../../gora/device-access';
import {AppearanceScreen} from '../AppearanceScreen';
import {CalendarScreen} from '../notify/CalendarScreen';
import {NotificationsScreen} from '../notify/NotificationsScreen';
import {PushSheet} from '../notify/PushSheet';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
const healthy = {phase: 'connected', problem: null, busy: false, restoring: false, identity: {serverId: 's1', profileId: 'p1', deviceId: 'd1'}, serverLabel: 's1 / p1', enrollmentsCount: 1};
const ntfy = {installed: 1, distributor: 'ntfy', endpoint: true, server: true, failure: null};
const calendar = {enabled: true, calendarId: 7, calendarName: 'Gora', mapped: 34, lastSync: Date.now() - 5 * 60000, lastPhoneScan: null, lastError: null, pendingToServer: 0, permission: true, watching: true};
const quiet = {enabled: true, startMinute: 23 * 60, endMinute: 8 * 60};
const phoneCalendars = [{id: 1, name: 'demo@example.invalid', account: 'demo@example.invalid', accountType: 'com.google', primary: true, own: false, default: true}, {id: 7, name: 'Gora', account: 'Gora', accountType: 'local', primary: false, own: true, default: false}];

beforeEach(() => {
  jest.useFakeTimers(); jest.clearAllMocks(); resetAccess(); mockSession = {...healthy}; mockResources = {'i18n.getLocale': {locale: 'ru'}};
  mockRpc.mockResolvedValue({}); mockSetTheme.mockResolvedValue(true);
  mockNotifications.status.mockResolvedValue({notifications: true, exact: true, scheduled: 3}); mockNotifications.openChannelSettings.mockResolvedValue(true); mockNotifications.test.mockResolvedValue(undefined);
  mockQuiet.quietHours.mockResolvedValue({...quiet}); mockQuiet.setQuietHours.mockImplementation(async (next: unknown) => next); mockQuiet.requestNotifications.mockResolvedValue(true);
  mockPush.state.mockResolvedValue({...ntfy}); mockPush.choose.mockResolvedValue(true); mockPush.disable.mockResolvedValue({...ntfy, distributor: null, endpoint: false, server: false});
  mockCalendar.status.mockResolvedValue({...calendar}); mockCalendar.requestPermission.mockResolvedValue('granted'); mockCalendar.calendars.mockResolvedValue(phoneCalendars);
  mockCalendar.enable.mockImplementation(async (id: number) => ({...calendar, calendarId: id})); mockCalendar.disable.mockResolvedValue({...calendar, enabled: false}); mockCalendar.runNow.mockResolvedValue({...calendar});
  mockWidgets.status.mockResolvedValue({installed: {runs: 1, today: 1, mic: 0, bar: 0, reminders: 0, note: 0}, showContent: true, publishedAt: null, pending: 0}); mockWidgets.setShowContent.mockImplementation(async (on: boolean) => ({installed: {runs: 1, today: 1, mic: 0, bar: 0, reminders: 0, note: 0}, showContent: on, publishedAt: null, pending: 0}));
  jest.spyOn(Alert, 'alert').mockImplementation(() => {}); jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined); jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
});
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); jest.useRealTimers(); jest.restoreAllMocks();});
const render = async (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; await act(async () => {tree = renderer.create(element); mounted.push(tree);}); await act(async () => {await Promise.resolve();}); return tree;};
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const labelled = (tree: renderer.ReactTestRenderer, label: string, prop = 'onPress') => {
  const found = tree.root.findAll(node => typeof node.props[prop] === 'function' && String(node.props.accessibilityLabel ?? '').startsWith(label));
  return [...found.filter(node => node.props.accessibilityLabel === label), ...found.filter(node => node.props.accessibilityLabel !== label)];
};
const press = async (tree: renderer.ReactTestRenderer, label: string) => {await act(async () => {labelled(tree, label)[0].props.onPress();});};
const flip = async (tree: renderer.ReactTestRenderer, label: string, value: boolean) => {await act(async () => {await labelled(tree, label, 'onValueChange')[0].props.onValueChange(value);});};
const as = (areas: Record<string, 'read' | 'full' | 'none'>) => act(() => {setRole(roleFromWhoami({role: {preset: 'custom', areas}}));});

describe('C44 «Уведомления и напоминания»', () => {
  it('the values of the phone: allowed, exact reminders, push through ntfy, the calendar, the quiet hours and their sentence', async () => {
    const all = texts(await render(<NotificationsScreen/>));
    expect(all).toEqual(expect.arrayContaining(['Сейчас', 'Уведомления Gora', 'Вкл', 'Точные напоминания', 'Звук и каналы', 'Когда Gora закрыта', 'Через ntfy', 'Не беспокоить ночью', '23:00', '08:00',
      'Тихо с 23:00 до 08:00. Всё остаётся в разделе «Что ждёт вас».', 'Календарь телефона', 'Календарь «Gora» · 34 события', 'Проверить уведомление', 'Придёт через 10 секунд']));
  });
  it('notifications off in Android: the reason and the word «Разрешить», which asks once and then opens the settings if refused', async () => {
    mockNotifications.status.mockResolvedValue({notifications: false, exact: false, scheduled: 0});
    mockQuiet.requestNotifications.mockResolvedValue(false);
    const tree = await render(<NotificationsScreen/>);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Выкл', 'Выключены в Android', 'Разрешить', 'Нужно разрешение']));
    await press(tree, 'Разрешить уведомления');
    expect(mockQuiet.requestNotifications).toHaveBeenCalledTimes(1);
    expect(Linking.openSettings).toHaveBeenCalledTimes(1);
  });
  it('the quiet switch writes at once; off, the two times go and the sentence says notifications come any time', async () => {
    const tree = await render(<NotificationsScreen/>);
    await flip(tree, 'Не беспокоить ночью', false);
    expect(mockQuiet.setQuietHours).toHaveBeenCalledWith({...quiet, enabled: false});
    const all = texts(tree);
    expect(all).toContain('Уведомления приходят в любое время.');
    expect(all).not.toContain('23:00');
  });
  it('a time is picked in five-minute steps and saved with «Готово»; closing the sheet changes nothing', async () => {
    const tree = await render(<NotificationsScreen/>);
    await press(tree, 'С');
    expect(texts(tree)).toContain('Тихо с');
    await press(tree, 'Минуты: позже');
    expect(texts(tree)).toContain('23:05');
    await press(tree, 'Готово');
    expect(mockQuiet.setQuietHours).toHaveBeenCalledWith({...quiet, startMinute: 23 * 60 + 5});
    mockQuiet.setQuietHours.mockClear();
    await press(tree, 'До');
    await press(tree, 'Часы: раньше');
    await press(tree, 'Закрыть');
    expect(mockQuiet.setQuietHours).not.toHaveBeenCalled();
  });
  it('a push that does not work is a warning on the row; the row opens the sheet', async () => {
    mockPush.state.mockResolvedValue({installed: 1, distributor: 'ntfy', endpoint: false, server: false, failure: 'connector:NETWORK'});
    const tree = await render(<NotificationsScreen/>);
    expect(texts(tree)).toContain('Не работает');
    await press(tree, 'Когда Gora закрыта');
    await act(async () => {await Promise.resolve();});
    expect(texts(tree)).toContain('Приложение-распределитель не вышло на связь. Проверьте интернет и откройте его.');
  });
  it('«Проверить уведомление» sends once, shows no toast, and waits for the ten seconds', async () => {
    const tree = await render(<NotificationsScreen/>);
    await press(tree, 'Проверить уведомление');
    expect(mockNotifications.test).toHaveBeenCalledWith(10);
    expect(mockToast.show).not.toHaveBeenCalled();
    expect(labelled(tree, 'Проверить уведомление')[0].props.disabled).toBe(true);
    await act(async () => {jest.advanceTimersByTime(10_500);});
    await act(async () => {jest.advanceTimersByTime(3_500);});
    expect(labelled(tree, 'Проверить уведомление')[0].props.disabled).toBe(false);
  });
  it('«Звук и каналы» opens the system page of the categories, and the settings of the app when the phone has none', async () => {
    const tree = await render(<NotificationsScreen/>);
    await press(tree, 'Звук и каналы');
    expect(mockNotifications.openChannelSettings).toHaveBeenCalledTimes(1);
    expect(Linking.openSettings).not.toHaveBeenCalled();
    mockNotifications.openChannelSettings.mockResolvedValue(false);
    await press(tree, 'Звук и каналы');
    expect(Linking.openSettings).toHaveBeenCalledTimes(1);
  });
  it('a failed read says «Не удалось прочитать»; no link does not stop the page, it only says so', async () => {
    mockNotifications.status.mockRejectedValue(new Error('x'));
    expect(texts(await render(<NotificationsScreen/>))).toContain('Не удалось прочитать');
    act(() => {mounted.pop()!.unmount();});
    mockNotifications.status.mockResolvedValue({notifications: true, exact: true, scheduled: 0});
    mockSession = {...healthy, offline: true, problem: 'NETWORK_UNCERTAIN'};
    const all = texts(await render(<NotificationsScreen/>));
    expect(all).toEqual(expect.arrayContaining(['Нет связи: уведомления на телефоне работают как обычно.', 'Вкл']));
  });
});

describe('C45 the sheet of the push channel', () => {
  it('works: the app, «Сменить» and «Отключить»; a choice is read again 1,5 s later', async () => {
    const tree = await render(<PushSheet visible onClose={jest.fn()} offline={false}/>);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Уведомления при закрытой Gora', 'Работает через ntfy']));
    mockPush.state.mockClear();
    await press(tree, 'Сменить');
    expect(mockPush.choose).toHaveBeenCalledTimes(1);
    const before = mockPush.state.mock.calls.length;
    await act(async () => {jest.advanceTimersByTime(1600);});
    expect(mockPush.state.mock.calls.length).toBeGreaterThan(before);
    await press(tree, 'Отключить');
    expect(mockPush.disable).toHaveBeenCalledTimes(1);
    expect(texts(tree)).toContain('Не выбрано');
  });
  it('no distributor installed: «Установить ntfy» opens the store; nothing to disable', async () => {
    mockPush.state.mockResolvedValue({installed: 0, distributor: null, endpoint: false, server: false, failure: null});
    const tree = await render(<PushSheet visible onClose={jest.fn()} offline={false}/>);
    expect(labelled(tree, 'Отключить')).toHaveLength(0);
    await press(tree, 'Установить ntfy');
    expect(Linking.openURL).toHaveBeenCalledWith(expect.stringContaining('ntfy'));
  });
  it('the server that has not got the address, without a link: it will learn it later', async () => {
    mockPush.state.mockResolvedValue({...ntfy, server: false});
    expect(texts(await render(<PushSheet visible onClose={jest.fn()} offline/>))).toContain('Сервер узнает адрес, когда появится связь.');
  });
});

describe('C47 «Календарь телефона»', () => {
  it('on: the state in one line, the calendar, «Синхронизировать сейчас»; in both directions', async () => {
    const all = texts(await render(<CalendarScreen/>));
    expect(all).toEqual(expect.arrayContaining(['Синхронизировать напоминания с календарём', 'Календарь «Gora» · 34 события · синхр. 5 мин назад', 'Календарь', 'Синхронизировать сейчас']));
    expect(all.join(' ')).toContain('Уведомления присылает только Gora');
  });
  it('turning off asks what to do with the events in a sheet; closing it changes nothing', async () => {
    const tree = await render(<CalendarScreen/>);
    await flip(tree, 'Синхронизировать напоминания с календарём', false);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Выключить синхронизацию', 'Оставить события в календаре', 'Удалить события Gora']));
    await press(tree, 'Закрыть');
    expect(mockCalendar.disable).not.toHaveBeenCalled();
    await flip(tree, 'Синхронизировать напоминания с календарём', false);
    await press(tree, 'Оставить события в календаре');
    expect(mockCalendar.disable).toHaveBeenCalledWith(false);
    await flip(tree, 'Синхронизировать напоминания с календарём', false);
    await press(tree, 'Удалить события Gora');
    expect(mockCalendar.disable).toHaveBeenLastCalledWith(true);
  });
  it('off: the switch asks for the permission, lists the calendars and enables the chosen one', async () => {
    mockCalendar.status.mockResolvedValue({...calendar, enabled: false, calendarId: null, calendarName: null, mapped: 0});
    const tree = await render(<CalendarScreen/>);
    expect(texts(tree).join(' ')).toContain('в обе стороны');
    await flip(tree, 'Синхронизировать напоминания с календарём', true);
    expect(mockCalendar.requestPermission).toHaveBeenCalledTimes(1);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Календарь для напоминаний', 'demo@example.invalid']));
    await press(tree, 'Gora · Gora'.replace(' · Gora', ''));
    expect(mockCalendar.enable).toHaveBeenCalledWith(7);
  });
  it('a blocked permission explains and offers the settings of Android; a refusal says in a toast that the sync cannot work', async () => {
    mockCalendar.status.mockResolvedValue({...calendar, enabled: false});
    mockCalendar.requestPermission.mockResolvedValue('blocked');
    const tree = await render(<CalendarScreen/>);
    await flip(tree, 'Синхронизировать напоминания с календарём', true);
    expect(Alert.alert).toHaveBeenCalledWith('Нет доступа к календарю', expect.any(String), expect.arrayContaining([expect.objectContaining({text: 'Открыть настройки'})]));
    mockCalendar.requestPermission.mockResolvedValue('denied');
    await flip(tree, 'Синхронизировать напоминания с календарём', true);
    expect(mockToast.show).toHaveBeenCalledWith('Без доступа к календарю синхронизация не работает', 'error');
  });
  it('no access to the calendar: the line and the way to the settings of Android', async () => {
    mockCalendar.status.mockResolvedValue({...calendar, permission: false});
    const tree = await render(<CalendarScreen/>);
    expect(texts(tree)).toContain('Нет доступа к календарю');
    await press(tree, 'Открыть настройки Android');
    expect(Linking.openSettings).toHaveBeenCalledTimes(1);
  });
  it('the last error is a red line with «Повторить»; what waits to be sent to Gora is a row', async () => {
    mockCalendar.status.mockResolvedValue({...calendar, lastError: 'Календарь не отвечает', pendingToServer: 2});
    const tree = await render(<CalendarScreen/>);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Календарь не отвечает', 'Ждут отправки в Gora: 2']));
    await press(tree, 'Повторить');
    expect(mockCalendar.runNow).toHaveBeenCalledTimes(1);
  });
});

describe('C46 «Внешний вид»', () => {
  it('the theme is one tap on a segment and is written at once; a refusal puts it back', async () => {
    const tree = await render(<AppearanceScreen/>);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Как в системе', 'Светлая', 'Тёмная']));
    await press(tree, 'Тёмная');
    expect(mockSetTheme).toHaveBeenCalledWith('dark');
    mockSetTheme.mockRejectedValue({code: 'RPC_ERROR'});
    await press(tree, 'Светлая');
    await act(async () => {await Promise.resolve();});
    expect(mockToast.show).toHaveBeenCalledWith(expect.any(String), 'error');
  });
  it('the language of the server is written for the owner; a role that only reads, or no link, sees it as a fact', async () => {
    let tree = await render(<AppearanceScreen/>);
    await press(tree, 'English');
    expect(mockRpc).toHaveBeenCalledWith('i18n.setLocale', {locale: 'en'});
    act(() => {mounted.pop()!.unmount();});
    as({chats: 'full', settings: 'read'});
    tree = await render(<AppearanceScreen/>);
    expect(labelled(tree, 'English')).toHaveLength(0);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Русский', 'Менять может роль с правом «Настройки»']));
    act(() => {mounted.pop()!.unmount();});
    as({});
    mockSession = {...healthy, offline: true, problem: 'NETWORK_UNCERTAIN'};
    expect(texts(await render(<AppearanceScreen/>))).toContain('Нужна связь с сервером');
  });
  it('the widgets switch counts the widgets and writes at once; a build without widgets has no section', async () => {
    let tree = await render(<AppearanceScreen/>);
    expect(texts(tree)).toContain('На экране 2 виджета');
    await flip(tree, 'Показывать содержимое на виджетах', false);
    expect(mockWidgets.setShowContent).toHaveBeenCalledWith(false);
    act(() => {mounted.pop()!.unmount();});
    mockWidgets.available.mockReturnValue(false);
    tree = await render(<AppearanceScreen/>);
    expect(labelled(tree, 'Показывать содержимое на виджетах', 'onValueChange')).toHaveLength(0);
  });
});
