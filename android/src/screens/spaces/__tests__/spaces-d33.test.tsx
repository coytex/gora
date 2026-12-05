import React from 'react';
import renderer, {act} from 'react-test-renderer';
jest.mock('react-native/src/private/animated/NativeAnimatedHelper', () => {
  const actual = jest.requireActual('react-native/src/private/animated/NativeAnimatedHelper');
  return {...actual, __esModule: true, default: {...actual.default, shouldUseNativeDriver: () => false}, shouldUseNativeDriver: () => false};
});
const mockNow = Date.now();
const mockIso = (ms: number) => new Date(ms).toISOString();
const mockSpaces = [{id: 'diary-default', name: 'Дневник', description: ''}, {id: 's2', name: 'Работа', description: 'Проекты и встречи'}];
const mockNotes = [
  {id: 'n1', title: 'План недели', folderId: null, spaceId: 's2', revision: 1, updatedAt: mockIso(mockNow - 3600_000), snippet: 'созвон в среду', isPinned: 1},
  {id: 'n2', title: 'Идея про релиз', folderId: null, spaceId: 'diary-default', revision: 1, updatedAt: mockIso(mockNow - 2 * 3600_000), snippet: 'выкатить в пятницу'},
];
let mockMode: 'full' | 'empty' | 'error' = 'full';
jest.mock('../../../api', () => ({
  invalidate: jest.fn(),
  useResource: (path: string | null) => {
    const base = {loading: false, error: '', refreshing: false, stale: false, status: 0, reload: jest.fn(), setData: jest.fn()};
    if (!path) return {...base, data: null};
    if (path.startsWith('diary.spacesList')) return mockMode === 'error' ? {...base, data: null, error: 'Сервер не отвечает', code: 'RPC_ERROR'} : {...base, data: mockMode === 'empty' ? [] : mockSpaces};
    if (path.startsWith('diary.entriesList')) return {...base, data: mockMode === 'empty' ? [] : mockNotes};
    if (path.startsWith('diary.onThisDay')) return {...base, data: mockMode === 'full' ? [{id: 'old', spaceId: 'diary-default', title: 'Поездка в Сочи', folderId: null, revision: 1, yearsAgo: 3}] : []};
    if (path.startsWith('diary.foldersList')) return {...base, data: []};
    return {...base, data: null};
  },
}));
jest.mock('../../../native', () => ({call: jest.fn(), bridge: {}, errorText: String, errorCode: () => '', rpcPath: (n: string, input?: unknown) => input === undefined ? n : `${n}?${JSON.stringify(input)}`}));
jest.mock('../../../nav', () => ({useNav: () => ({push: jest.fn(), pop: jest.fn(), popToRoot: jest.fn(), depth: 1}), useScreenActive: () => true}));
jest.mock('../../../components/RootHeader', () => ({RootHeader: ({title, subtitle, actions}: {title: string; subtitle?: string; actions?: React.ReactNode}) => {const {Text: T, View: V} = require('react-native'); return <V><T>{title}</T>{subtitle ? <T>{subtitle}</T> : null}{actions}</V>;}}));
jest.mock('../DocChat', () => ({createDocChat: jest.fn(), DocChatScreen: () => null, DocChatsScreen: () => null}));
jest.mock('../../../tabs', () => ({useDockInset: () => 0}));
import {SpacesScreen, AllNotesScreen} from '../SpacesScreens';
import {PRESET_AREAS, resetAccess, setRole} from '../../../gora/device-access';
import {forgetNoteSpace} from '../../../gora/note-target';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); mockMode = 'full'; resetAccess(); forgetNoteSpace(); jest.useRealTimers();});
const mount = (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; act(() => {tree = renderer.create(element); mounted.push(tree);}); return tree;};
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const labels = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => typeof node.props.onPress === 'function' && !!node.props.accessibilityLabel).map(node => node.props.accessibilityLabel as string);

describe('D33 Пространства (корень)', () => {
  it('has ONE «+» (Новая заметка), «В этот день», «Закреплённые», «Недавние», «Все заметки» first among the spaces and «Новое пространство» last', () => {
    const tree = mount(<SpacesScreen/>);
    const shown = texts(tree), names = labels(tree);
    expect(shown).toContain('2 пространства');
    expect(names.filter(name => name === 'Новая заметка')).toHaveLength(1);
    expect(names).not.toContain('Новое пространство ');
    for (const word of ['Закреплённые', 'Недавние', 'Пространства']) expect(shown).toContain(word);
    expect(shown).toContain('3 года назад · Поездка в Сочи');
    expect(shown).toContain('Все заметки');
    expect(shown).toContain('Проекты и встречи');
    expect(shown).toContain('Новое пространство');
    const order = shown.indexOf('Все заметки') < shown.indexOf('Дневник') && shown.indexOf('Дневник') < shown.indexOf('Новое пространство');
    expect(order).toBe(true);
    expect(shown.filter(text => text === 'План недели')).toHaveLength(1);
  });
  it('a note row shows «пространство · время» and carries its actions for the screen reader', () => {
    const tree = mount(<SpacesScreen/>);
    const row = tree.root.findAll(node => typeof node.props.onPress === 'function' && node.props.accessibilityLabel?.startsWith('Идея про релиз'))[0];
    expect(row.props.accessibilityLabel).toContain('Дневник');
    expect(row.props.accessibilityActions.map((action: {label: string}) => action.label)).toEqual(['Открыть', 'Закрепить', 'Переместить', 'Удалить']);
    const pinned = tree.root.findAll(node => typeof node.props.onPress === 'function' && node.props.accessibilityLabel?.startsWith('План недели'))[0];
    expect(pinned.props.accessibilityActions.map((action: {label: string}) => action.label)).toContain('Открепить');
  });
  it('the first row of a search is «Спросить Gora: «запрос»», then the notes', () => {
    jest.useFakeTimers();
    const tree = mount(<SpacesScreen/>);
    const field = tree.root.findAll(node => node.props.accessibilityLabel === 'Поиск по всем заметкам' && typeof node.props.onChangeText === 'function')[0];
    act(() => field.props.onChangeText('релиз'));
    act(() => {jest.advanceTimersByTime(400);});
    expect(texts(tree)).toContain('Спросить Gora: «релиз»');
    expect(texts(tree)).not.toContain('Недавние');
    expect(texts(tree)).not.toContain('3 года назад · Поездка в Сочи');
    expect(texts(tree)).toContain('Идея про релиз');
  });
  it('a viewer sees the same page without «+», the creating row, and the swipe', () => {
    setRole({preset: 'viewer', areas: {...PRESET_AREAS.viewer}});
    const tree = mount(<SpacesScreen/>);
    expect(labels(tree)).not.toContain('Новая заметка');
    expect(texts(tree)).not.toContain('Новое пространство');
    expect(texts(tree)).toContain('Дневник');
    expect(labels(tree)).not.toContain('Удалить');
    const row = tree.root.findAll(node => typeof node.props.onPress === 'function' && node.props.accessibilityLabel?.startsWith('Идея про релиз'))[0];
    expect(row.props.accessibilityActions.map((action: {label: string}) => action.label)).toEqual(['Открыть']);
  });
  it('has the empty state with one word button, and the error with «Повторить»', () => {
    mockMode = 'empty';
    const empty = mount(<SpacesScreen/>);
    expect(texts(empty)).toContain('Пространств пока нет');
    expect(labels(empty)).toContain('Создать пространство');
    expect(labels(empty)).not.toContain('Новая заметка');
    mockMode = 'error';
    const failed = mount(<SpacesScreen/>);
    expect(labels(failed)).toContain('Повторить');
  });
  it('is closed for a role without personal data', () => {
    setRole({preset: 'custom', areas: {...PRESET_AREAS.owner, hub: 'none'}});
    const tree = mount(<SpacesScreen/>);
    expect(texts(tree)).toContain('Нет доступа для этого телефона');
  });
});

describe('«Все заметки»', () => {
  it('lists the notes by date with the chips of the spaces and «Новые / Старые»', () => {
    const tree = mount(<AllNotesScreen/>);
    const shown = texts(tree);
    expect(shown).toEqual(expect.arrayContaining(['Все заметки', 'Новые', 'Старые', 'План недели', 'Идея про релиз']));
    expect(labels(tree)).toEqual(expect.arrayContaining(['Все', 'Дневник', 'Работа']));
  });
});
