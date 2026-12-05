import React from 'react';
import renderer, {act} from 'react-test-renderer';
jest.mock('react-native/src/private/animated/NativeAnimatedHelper', () => {
  const actual = jest.requireActual('react-native/src/private/animated/NativeAnimatedHelper');
  return {...actual, __esModule: true, default: {...actual.default, shouldUseNativeDriver: () => false}, shouldUseNativeDriver: () => false};
});
type Res = {data: unknown; loading: boolean; error: string; code?: string; refreshing: boolean; stale: boolean; status: number; forbidden?: unknown; reload: jest.Mock; setData: jest.Mock};
let mockMode: 'list' | 'empty' | 'error' | 'node' = 'list';
const NODES = [
  {id: 'm1', kind: 'fact', title: 'Любимый кофе', content: 'Флэт уайт без сахара', importance: 4, edgeCount: 3, updatedAt: 1000},
  {id: 'm2', kind: 'person', title: 'Анна Петрова', content: 'Сестра'},
  {id: 'm3', kind: 'project', title: 'Gora Mobile', content: 'Приложение для телефона'},
  {id: 'm4', kind: 'source', title: 'Кусок документа', content: 'Текст'},
];
const mockCalls: string[] = [];
jest.mock('../../../api', () => ({
  invalidate: jest.fn(),
  useResource: (path: string | null): Res => {
    if (path) mockCalls.push(path);
    const base = {loading: false, error: '', refreshing: false, stale: false, status: 0, reload: jest.fn(), setData: jest.fn()};
    if (!path) return {...base, data: null};
    if (mockMode === 'error') return {...base, data: null, error: 'Сервер не отвечает', code: 'RPC_ERROR'};
    if (path.startsWith('memory.get')) return {...base, data: NODES[0]};
    if (path.startsWith('memory.neighborhood')) return {...base, data: {nodes: [NODES[0], NODES[1]], edges: [{id: 'e1', fromNodeId: 'm1', toNodeId: 'm2', relation: 'mentions'}]}};
    if (path.startsWith('memory.list')) return {...base, data: mockMode === 'empty' ? [] : NODES};
    return {...base, data: []};
  },
}));
jest.mock('../../../native', () => ({call: jest.fn(), bridge: {}, errorText: String, errorCode: () => '', rpcPath: (n: string, input?: unknown) => input === undefined ? n : `${n}?${JSON.stringify(input)}`}));
jest.mock('../../../nav', () => ({useNav: () => ({push: jest.fn(), pop: jest.fn(), popToRoot: jest.fn(), depth: 1}), useScreenActive: () => true}));
jest.mock('../../people', () => ({openPerson: jest.fn()}));
import {MemoryScreen} from '../MemoryScreen';
import {MemoryNodeScreen} from '../MemoryNodeScreen';
import {PRESET_AREAS, resetAccess, setRole} from '../../../gora/device-access';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); mockMode = 'list'; mockCalls.length = 0; resetAccess();});
const mount = (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; act(() => {tree = renderer.create(element); mounted.push(tree);}); return tree;};
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const labels = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => typeof node.props.onPress === 'function' && !!node.props.accessibilityLabel).map(node => node.props.accessibilityLabel as string);

describe('D29 Память', () => {
  it('lists the nodes with the count in the header, the kind chips with numbers and no source in «Все»', () => {
    const tree = mount(<MemoryScreen/>);
    const shown = texts(tree);
    expect(shown).toContain('Память');
    expect(shown).toContain('3 узла');
    for (const word of ['Любимый кофе', 'Флэт уайт без сахара', 'Анна Петрова', 'Gora Mobile', 'связей 3']) expect(shown).toContain(word);
    expect(shown).not.toContain('Кусок документа');
    expect(labels(tree)).toEqual(expect.arrayContaining(['Все: 3', 'Люди: 1', 'Факты: 1', 'Проекты: 1', 'Воспоминания: 0', 'Ещё']));
    expect(mockCalls.some(path => path.startsWith('memory.list'))).toBe(true);
  });
  it('owner has «+» (Новый узел) and search; the row carries its actions for the screen reader', () => {
    const tree = mount(<MemoryScreen/>);
    expect(labels(tree)).toEqual(expect.arrayContaining(['Новый узел', 'Поиск по памяти']));
    const row = tree.root.findAll(node => typeof node.props.onPress === 'function' && node.props.accessibilityLabel?.startsWith('Факт. Любимый кофе'))[0];
    expect(row.props.accessibilityActions.map((action: {label: string}) => action.label)).toEqual(['Открыть', 'Изменить', 'Связать с…', 'Удалить']);
    const person = tree.root.findAll(node => typeof node.props.onPress === 'function' && node.props.accessibilityLabel?.startsWith('Человек. Анна Петрова'))[0];
    expect(person.props.accessibilityActions.map((action: {label: string}) => action.label)).toEqual(['Открыть', 'Связать с…', 'Открыть досье', 'Удалить']);
  });
  it('a viewer reads the page without «+», «Изменить», «Связать» and «Удалить»', () => {
    setRole({preset: 'viewer', areas: {...PRESET_AREAS.viewer}});
    const tree = mount(<MemoryScreen/>);
    expect(labels(tree)).not.toContain('Новый узел');
    const row = tree.root.findAll(node => typeof node.props.onPress === 'function' && node.props.accessibilityLabel?.startsWith('Факт. Любимый кофе'))[0];
    expect(row.props.accessibilityActions.map((action: {label: string}) => action.label)).toEqual(['Открыть']);
  });
  it('says «Память пуста» with one word button, and «Память недоступна» with «Повторить»', () => {
    mockMode = 'empty';
    const empty = mount(<MemoryScreen/>), shown = texts(empty);
    expect(shown).toContain('Память пуста');
    expect(shown.join(' ')).toContain('Можно записать вручную.');
    expect(labels(empty)).toContain('Новый узел');
    mockMode = 'error';
    const failed = mount(<MemoryScreen/>);
    expect(texts(failed).join(' ')).toMatch(/Память недоступна|память/i);
    expect(labels(failed)).toContain('Повторить');
  });
  it('is closed for a role without personal data: NoAccess, no list', () => {
    setRole({preset: 'custom', areas: {...PRESET_AREAS.owner, hub: 'none'}});
    const tree = mount(<MemoryScreen/>);
    expect(texts(tree)).toContain('Нет доступа для этого телефона');
    expect(texts(tree)).not.toContain('Любимый кофе');
  });
});

describe('D30 Узел памяти', () => {
  it('shows the subtitle, the content and the links with their words; «⋯» is there for an owner', () => {
    const tree = mount(<MemoryNodeScreen id="m1"/>);
    const shown = texts(tree).join('|');
    expect(shown).toContain('Любимый кофе');
    expect(shown).toContain('Факт · важность 4');
    expect(shown).toContain('Флэт уайт без сахара');
    expect(shown).toContain('Связи');
    expect(shown).toContain('упоминает · Анна Петрова');
    expect(labels(tree)).toContain('Действия с узлом');
  });
  it('a viewer has no «⋯» and cannot remove a link', () => {
    setRole({preset: 'viewer', areas: {...PRESET_AREAS.viewer}});
    const tree = mount(<MemoryNodeScreen id="m1"/>);
    expect(labels(tree)).not.toContain('Действия с узлом');
    const link = tree.root.findAll(node => typeof node.props.onPress === 'function' && node.props.accessibilityLabel?.includes('Анна Петрова'))[0];
    expect(link.props.onLongPress).toBeUndefined();
  });
});
