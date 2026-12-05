import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {Text} from 'react-native';
jest.mock('../../native', () => ({call: jest.fn(), bridge: {}, errorText: String, errorCode: () => '', rpcPath: (n: string) => n}));
jest.mock('react-native/src/private/animated/NativeAnimatedHelper', () => {
  const actual = jest.requireActual('react-native/src/private/animated/NativeAnimatedHelper');
  return {...actual, __esModule: true, default: {...actual.default, shouldUseNativeDriver: () => false}, shouldUseNativeDriver: () => false};
});
import {EmptyState, ErrorState, OfflineState, RefreshFailed, ResourceView, STATE_TEXT, pageState, type StateSource} from '../StateView';
import {NoAccess, LockedNote, NO_ACCESS_OWNER, ROLE_WRITE_DENIED} from '../NoAccess';
import {PRESET_AREAS, accessState, resetAccess, setAccessFetcher} from '../../gora/device-access';

const mounted: renderer.ReactTestRenderer[] = [];
const mount = (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; act(() => {tree = renderer.create(element); mounted.push(tree);}); return tree;};
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); jest.useRealTimers(); resetAccess(); setAccessFetcher(null);});
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const button = (tree: renderer.ReactTestRenderer, label: string) => tree.root.findAll(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === label && typeof node.props.onPress === 'function')[0];
const source = (patch: Partial<StateSource<string[]>> = {}): StateSource<string[]> => ({data: null, error: '', loading: false, reload: jest.fn(), ...patch});

describe('pageState: the five states in one order', () => {
  it('a role refusal beats everything and has no retry', () => {
    expect(pageState(source({forbidden: {area: 'settings', reason: 'area', role: 'viewer'}, data: ['x'], error: 'x'}))).toBe('noaccess');
  });
  it('loading with nothing cached is loading; cached data is never replaced by a skeleton', () => {
    expect(pageState(source({loading: true}))).toBe('loading');
    expect(pageState(source({loading: true, data: ['a']}))).toBe('content');
  });
  it('no data and a failure is offline for a network code and an error otherwise', () => {
    expect(pageState(source({error: 'Нет связи', code: 'NETWORK_UNCERTAIN'}))).toBe('offline');
    expect(pageState(source({error: 'Сбой', code: 'RPC_ERROR'}))).toBe('error');
  });
  it('empty data is empty, a custom emptiness test is honoured', () => {
    expect(pageState(source({data: []}))).toBe('empty');
    expect(pageState(source({data: ['a']}))).toBe('content');
    expect(pageState({data: {n: 0}, error: '', loading: false, reload: jest.fn()}, value => value.n === 0)).toBe('empty');
  });
});

describe('the shared vocabulary', () => {
  it('Ошибка: «Не удалось загрузить …», the reason, one «Повторить»', () => {
    const retry = jest.fn(), tree = mount(<ErrorState what="чаты" detail="Связь прервалась." onRetry={retry}/>);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Не удалось загрузить чаты', 'Связь прервалась.', 'Повторить']));
    act(() => {button(tree, 'Повторить').props.onPress();});
    expect(retry).toHaveBeenCalledTimes(1);
  });
  it('Пусто: one fact, one hint and one button only when there is something to do', () => {
    expect(texts(mount(<EmptyState title="Напоминаний пока нет" hint="Добавьте первое."/>))).toEqual(['Напоминаний пока нет', 'Добавьте первое.']);
    const add = jest.fn(), tree = mount(<EmptyState title="Досок пока нет" actionLabel="Новая доска" onAction={add}/>);
    act(() => {button(tree, 'Новая доска').props.onPress();});
    expect(add).toHaveBeenCalled();
  });
  it('Нет связи: its own words and a retry', () => {
    const tree = mount(<OfflineState onRetry={jest.fn()}/>);
    expect(texts(tree)).toEqual(expect.arrayContaining([STATE_TEXT.offlineTitle, STATE_TEXT.offlineDetail, 'Повторить']));
  });
  it('a failed refresh over data is one thin line with «Повторить»', () => {
    const retry = jest.fn(), tree = mount(<RefreshFailed onRetry={retry}/>);
    expect(texts(tree)).toEqual(['Не удалось обновить', 'Повторить']);
    act(() => {button(tree, 'Повторить').props.onPress();});
    expect(retry).toHaveBeenCalled();
  });
});

describe('ResourceView', () => {
  const render = (res: StateSource<string[]>) => mount(<ResourceView res={res} what="задачи" section="Задачи" empty={{title: 'Задач пока нет', actionLabel: 'Новая задача', onAction: jest.fn()}}>{data => <Text>{data.join(',')}</Text>}</ResourceView>);
  it('shows the content, and over it the thin failure line when a refresh failed', () => {
    expect(texts(render(source({data: ['a', 'b']})))).toEqual(['a,b']);
    expect(texts(render(source({data: ['a'], error: 'Сбой'})))).toEqual(['Не удалось обновить', 'Повторить', 'a']);
  });
  it('picks the page for each state', () => {
    expect(texts(render(source({data: []})))).toEqual(['Задач пока нет', 'Новая задача']);
    expect(texts(render(source({error: 'Сбой', code: 'RPC_ERROR'})))).toEqual(expect.arrayContaining(['Не удалось загрузить задачи', 'Сбой']));
    expect(texts(render(source({error: 'x', code: 'TUNNEL_CLOSED'})))).toContain('Нет связи');
    expect(texts(render(source({forbidden: {area: 'projects', reason: 'area', role: 'viewer'}})))).toEqual(expect.arrayContaining(['Нет доступа для этого телефона', 'Роль «Только просмотр» не включает «Проекты».']));
  });
  it('a server that lacks the procedure gets a calm sentence and no retry', () => {
    const all = texts(render(source({error: 'x', code: 'PROCEDURE_MISSING'})));
    expect(all).toEqual(expect.arrayContaining([STATE_TEXT.serverLacks, STATE_TEXT.serverLacksHint]));
    expect(all).not.toContain('Повторить');
  });
  it('the retry of an error page reloads the resource', () => {
    const reload = jest.fn(), tree = render(source({error: 'Сбой', code: 'RPC_ERROR', reload}));
    act(() => {button(tree, 'Повторить').props.onPress();});
    expect(reload).toHaveBeenCalled();
  });
});

describe('NoAccess (C55)', () => {
  it('has one lock, the title, the owner paragraph, and no retry of the failed call', () => {
    const tree = mount(<NoAccess info={{area: 'settings', reason: 'area', role: 'viewer'}} section="Настройки"/>);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Нет доступа для этого телефона', NO_ACCESS_OWNER, 'Проверить снова']));
    expect(texts(tree)).not.toContain('Повторить');
    expect(tree.root.findAll(node => node.props.name === 'lock').length).toBe(1);
  });
  it('«Проверить снова» re-reads the role and shows the work on the button', async () => {
    let finish!: () => void;
    const recheck = jest.fn(() => new Promise<void>(resolve => {finish = resolve;}));
    const tree = mount(<NoAccess info={null} section="Файлы" onRecheck={recheck} onBack={jest.fn()}/>);
    await act(async () => {button(tree, 'Проверить снова').props.onPress();});
    expect(recheck).toHaveBeenCalledTimes(1);
    expect(button(tree, 'Проверить снова').props.accessibilityState.busy).toBe(true);
    await act(async () => {finish();});
    expect(button(tree, 'Проверить снова').props.accessibilityState.busy).toBeFalsy();
    expect(texts(tree)).toContain('Назад');
  });
  it('by default it asks the server for the role again (whoami, SD1)', async () => {
    setAccessFetcher(async () => ({role: {preset: 'projects'}}));
    const tree = mount(<NoAccess info={{area: 'hub', reason: 'area', role: 'projects'}}/>);
    await act(async () => {button(tree, 'Проверить снова').props.onPress();});
    expect(accessState().role?.areas).toEqual(PRESET_AREAS.projects);
  });
  it('offline it says it needs the server instead of offering a button', () => {
    expect(texts(mount(<NoAccess info={null} offline/>))).toContain('Нужна связь с сервером');
  });
  it('one formula for a write that is not allowed', () => {
    expect(ROLE_WRITE_DENIED).toBe('Для этого телефона отключено владельцем');
    expect(texts(mount(<LockedNote/>))).toEqual([ROLE_WRITE_DENIED]);
  });
});
