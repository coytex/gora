/** D22 «Файлы» (the hub is always shown, sections, no trash icon in the header) and D28 «Корзина» (actions in «⋯», none for a phone that only reads). */
import React from 'react';
import renderer, {act, type ReactTestInstance} from 'react-test-renderer';
import {Text} from 'react-native';
jest.mock('react-native/src/private/animated/NativeAnimatedHelper', () => {
  const actual = jest.requireActual('react-native/src/private/animated/NativeAnimatedHelper');
  return {...actual, __esModule: true, default: {...actual.default, shouldUseNativeDriver: () => false}, shouldUseNativeDriver: () => false};
});
let mockRoots: unknown = [{id: 'library', label: 'Библиотека'}];
let mockRootsError = '';
const mockTrash = [{id: 't1', name: 'Отчёт.docx', originalPath: 'library/Отчёты/Отчёт.docx', kind: 'file', size: 12 * 1024 * 1024, deletedAt: Date.now() - 3 * 86_400_000}];
jest.mock('../../../api', () => ({
  invalidate: jest.fn(), useInvalidation: jest.fn(),
  useResource: (path: string | null) => {
    const base = {loading: false, error: '', refreshing: false, stale: false, status: 0, reload: jest.fn(), setData: jest.fn()};
    if (!path) return {...base, data: null};
    if (path.startsWith('fileManager.roots')) return mockRootsError ? {...base, data: null, error: mockRootsError, code: 'RPC_ERROR'} : {...base, data: mockRoots};
    if (path.startsWith('fileManager.usage')) return {...base, data: {total: 200 * 1024 ** 3, free: 120 * 1024 ** 3, used: 80 * 1024 ** 3, roots: [{id: 'library', label: 'Библиотека', files: 10, bytes: 12 * 1024 ** 3}]}};
    if (path.startsWith('fileManager.trashList')) return {...base, data: mockTrash};
    return {...base, data: null};
  },
}));
jest.mock('../../../gora/files', () => ({
  fm: {list: (path: string) => `fileManager.list?${JSON.stringify({path})}`, roots: () => 'fileManager.roots', trashList: () => 'fileManager.trashList', usage: () => 'fileManager.usage', starred: () => 'fileManager.starred', recent: () => 'fileManager.recent'},
  files: {available: () => true, uploads: async () => [], onUpload: () => () => {}, onTransfer: () => () => {}, thumb: async () => null, forget: async () => {}},
  isNote: (name: string) => /\.md$/.test(name), parentOf: (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : path,
  rootTitle: (root: {id: string; label?: string}) => root.label || root.id,
}));
jest.mock('../../../native', () => ({Native: {haptic: jest.fn(), copyText: jest.fn()}, call: jest.fn(), bridge: {}, rpcPath: (n: string) => n, errorCode: () => '', errorText: String, failureText: String}));
jest.mock('../../../nav', () => ({useNav: () => ({push: jest.fn(), pop: jest.fn(), popToRoot: jest.fn(), depth: 1}), useScreenActive: () => true}));
jest.mock('../NoteEditor', () => ({NoteEditor: () => null}));
jest.mock('../../../components/ImageViewer', () => ({ZoomImage: () => null}));
import {PRESET_AREAS, resetAccess, setRole} from '../../../gora/device-access';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
beforeAll(() => {require('../FilesScreens');}, 60_000);
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); mockRoots = [{id: 'library', label: 'Библиотека'}]; mockRootsError = ''; resetAccess();});
const mount = (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; act(() => {tree = renderer.create(element); mounted.push(tree);}); return tree;};
const texts = (node: ReactTestInstance) => node.findAllByType(Text).map(item => [].concat(item.props.children).join(''));
const labels = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => typeof node.props.onPress === 'function' && !!node.props.accessibilityLabel).map(node => node.props.accessibilityLabel as string);

describe('D22 Файлы', () => {
  it('shows the hub even with one root: free space in the header, «Папки» and «Быстрый доступ», one «Корзина» (the row), no trash icon', () => {
    const {FilesScreen} = require('../FilesScreens');
    const tree = mount(<FilesScreen/>), shown = texts(tree.root);
    expect(shown).toContain('Файлы');
    expect(shown.find(text => text.startsWith('Свободно'))).toBeTruthy();
    for (const word of ['Папки', 'Быстрый доступ', 'Библиотека', 'Помеченные', 'Недавние', 'Корзина']) expect(shown).toContain(word);
    expect(shown.find(text => text.startsWith('Занято'))).toBeTruthy();
    expect(labels(tree).filter(label => label.startsWith('Корзина'))).toHaveLength(1);
    expect(labels(tree)).not.toContain('Действия с корзиной');
  });
  it('says «Сервер недоступен» with «Повторить» when the roots do not come', () => {
    mockRootsError = 'нет связи';
    const {FilesScreen} = require('../FilesScreens');
    const tree = mount(<FilesScreen/>);
    expect(texts(tree.root)).toContain('Сервер недоступен');
    expect(labels(tree)).toContain('Повторить');
  });
  it('is closed for a role without files', () => {
    setRole({preset: 'custom', areas: {...PRESET_AREAS.owner, files: 'none'}});
    const {FilesScreen} = require('../FilesScreens');
    expect(texts(mount(<FilesScreen/>).root)).toContain('Нет доступа для этого телефона');
  });
});

describe('D28 Корзина', () => {
  it('lists «из Библиотека/Отчёты · удалён … · 12 МБ» and keeps its actions in «⋯»', () => {
    const {TrashScreen} = require('../FilesScreens');
    const tree = mount(<TrashScreen/>), shown = texts(tree.root);
    expect(shown).toContain('Корзина');
    expect(shown).toContain('Отчёт.docx');
    const meta = shown.find(text => text.startsWith('из '))!;
    expect(meta).toMatch(/^из Библиотека\/Отчёты · удалён .+ · 12 МБ$/);
    expect(labels(tree)).toContain('Действия с корзиной');
    expect(shown).not.toContain('Очистить корзину');
  });
  it('a phone that only reads sees the list and no actions', () => {
    setRole({preset: 'viewer', areas: {...PRESET_AREAS.viewer}});
    const {TrashScreen} = require('../FilesScreens');
    const tree = mount(<TrashScreen/>);
    expect(texts(tree.root)).toContain('Отчёт.docx');
    expect(labels(tree)).not.toContain('Действия с корзиной');
    expect(labels(tree).some(label => label.startsWith('Отчёт.docx'))).toBe(false);
  });
});
