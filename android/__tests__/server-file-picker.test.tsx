/** «Из «Файлов» на сервере» (goal 5): Russian root names, search only in a long folder, the filter, the empty result, the reset on navigation. */
import React from 'react';
import renderer, {act, type ReactTestInstance} from 'react-test-renderer';
import {Text, TextInput} from 'react-native';

const mockRoots = [{id: 'workspaces', label: 'workspaces'}, {id: 'library', label: 'Library'}, {id: 'shared', label: 'shared'}];
const entries = (count: number) => Array.from({length: count}, (_, index) => ({name: index === 0 ? 'Договор.pdf' : `Файл ${index}.txt`, path: `workspaces/Фото/f${index}`, kind: 'file', size: 10, mtimeMs: 1, mime: 'text/plain'}));
let mockList = entries(10);
const mockUse = jest.fn();
jest.mock('../src/api', () => ({
  invalidate: jest.fn(), useInvalidation: jest.fn(),
  useResource: (path: string | null) => {
    mockUse(path);
    const data = !path ? null : path.startsWith('fileManager.roots') ? mockRoots : path.startsWith('fileManager.list') ? {path: 'workspaces/Фото', entries: mockList} : null;
    return {data, loading: false, error: '', refreshing: false, stale: false, status: 0, reload: jest.fn(), setData: jest.fn()};
  },
}));
jest.mock('../src/gora/files', () => ({
  ...jest.requireActual('../src/gora/files'),
  fm: {list: (path: string) => `fileManager.list?${JSON.stringify({path})}`, roots: () => 'fileManager.roots'},
}));
jest.mock('../src/screens/files/FilesScreens', () => ({Thumb: () => null}));
jest.mock('../src/native', () => ({Native: {haptic: jest.fn()}, errorCode: () => '', errorText: String, failureText: String}));

import {ServerFilePicker} from '../src/components/AttachSheet';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const texts = (node: ReactTestInstance) => node.findAllByType(Text).map(item => [].concat(item.props.children).join(''));
const press = (root: ReactTestInstance, label: string) => {
  const node = root.find(item => item.props.accessibilityLabel === label && typeof item.props.onPress === 'function');
  return act(async () => {node.props.onPress();});
};
const search = (root: ReactTestInstance) => root.findAllByType(TextInput);
async function open() {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {tree = renderer.create(<ServerFilePicker visible onClose={() => {}} onPick={() => {}}/>);});
  return tree;
}

describe('ServerFilePicker', () => {
  beforeEach(() => {mockList = entries(10);});
  it('the roots show their Russian names, an unknown one is not shown raw', async () => {
    const tree = await open();
    const all = texts(tree.root);
    expect(all).toEqual(expect.arrayContaining(['Проекты', 'Библиотека', 'Shared', 'Выберите раздел']));
    expect(all).not.toContain('workspaces');
    expect(all).not.toContain('shared');
    expect(search(tree.root).length).toBe(0);
    act(() => tree.unmount());
  });
  it('inside a long folder: search appears, the breadcrumb keeps the labels of the roots, the filter and «Ничего не найдено»', async () => {
    const tree = await open();
    await press(tree.root, 'Проекты');
    expect(texts(tree.root)).toContain('Проекты');
    expect(search(tree.root).length).toBe(1);
    await act(async () => {search(tree.root)[0].props.onChangeText('договор');});
    const filtered = texts(tree.root);
    expect(filtered).toContain('Договор.pdf');
    expect(filtered).not.toContain('Файл 1.txt');
    await act(async () => {search(tree.root)[0].props.onChangeText('нет такого');});
    expect(texts(tree.root)).toContain('Ничего не найдено');
    act(() => tree.unmount());
  });
  it('the query resets when the folder changes', async () => {
    mockList = [{name: 'Вложенная', path: 'workspaces/Фото/Вложенная', kind: 'dir', size: 0, mtimeMs: 1, mime: ''}, ...entries(9)];
    const tree = await open();
    await press(tree.root, 'Проекты');
    await act(async () => {search(tree.root)[0].props.onChangeText('вложен');});
    expect(search(tree.root)[0].props.value).toBe('вложен');
    await press(tree.root, 'Вложенная');
    expect(search(tree.root)[0].props.value).toBe('');
    act(() => tree.unmount());
  });
  it('a short folder has no search field', async () => {
    mockList = entries(7);
    const tree = await open();
    await press(tree.root, 'Проекты');
    expect(search(tree.root).length).toBe(0);
    act(() => tree.unmount());
  });
});
