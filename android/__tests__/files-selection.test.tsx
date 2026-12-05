/**
 * Regression (2.0.0-beta.38, audit «stale-row target»): opening a row's ⋯ menu and closing it left that row as the target, and the
 * selection bar's «Удалить» / «Поделиться» then acted on it instead of the selected rows. Also: «Скачать» for a folder is a zip,
 * and a name clash on «Переместить» asks «Заменить / Оставить оба / Пропустить».
 */
import React from 'react';
import renderer, {act, type ReactTestInstance} from 'react-test-renderer';
import {Text} from 'react-native';

const mockEntries = [
  {name: 'A.txt', path: 'library/A.txt', kind: 'file', size: 10, mtimeMs: 1, mime: 'text/plain'},
  {name: 'B.txt', path: 'library/B.txt', kind: 'file', size: 10, mtimeMs: 1, mime: 'text/plain'},
  {name: 'C.txt', path: 'library/C.txt', kind: 'file', size: 10, mtimeMs: 1, mime: 'text/plain'},
  {name: 'Фото', path: 'library/Фото', kind: 'dir', size: 0, mtimeMs: 1, mime: null},
];
const mockTrash = jest.fn(async (paths: string[]) => paths.map((path, index) => ({id: `t${index}`, name: path, originalPath: path, kind: 'file', size: 1, deletedAt: 1})));
const mockShare = jest.fn(async (_paths: string[]) => true), mockZip = jest.fn(async (..._args: unknown[]) => 'Фото.zip');
const mockMove = jest.fn();
jest.mock('../src/api', () => ({
  invalidate: jest.fn(), useInvalidation: jest.fn(),
  useResource: (path: string | null) => {
    const data = !path ? null : path.startsWith('fileManager.roots') ? [{id: 'library', label: 'Библиотека'}] : path.startsWith('fileManager.list') ? {path: 'library', entries: mockEntries} : null;
    return {data, loading: false, error: '', refreshing: false, stale: false, status: 0, reload: jest.fn(), setData: jest.fn()};
  },
}));
jest.mock('../src/gora/files', () => ({
  fm: {
    list: (path: string) => `fileManager.list?${JSON.stringify({path})}`, roots: () => 'fileManager.roots', trashList: () => 'fileManager.trashList', usage: () => 'fileManager.usage',
    starred: () => 'fileManager.starred', recent: () => 'fileManager.recent', trash: (paths: string[]) => mockTrash(paths), move: (...args: unknown[]) => mockMove(...args),
    mkdir: jest.fn(), search: jest.fn(async () => []), searchWith: jest.fn(async () => []), restore: jest.fn(),
  },
  files: {available: () => true, uploads: async () => [], onUpload: () => () => {}, onTransfer: () => () => {}, thumb: async () => null, share: (paths: string[]) => mockShare(paths),
    canZip: () => true, zip: (...args: unknown[]) => (mockZip as jest.Mock)(...args), forget: async () => {}, canPdf: () => false, saveToDevice: jest.fn(async () => 'A.txt')},
  isNote: (name: string) => /\.md$/.test(name), parentOf: (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : path,
}));
jest.mock('../src/native', () => ({rpcPath: (path: string, input?: unknown) => input === undefined ? path : `${path}?${JSON.stringify(input)}`, Native: {haptic: jest.fn(), copyText: jest.fn()}, errorCode: (failure: {code?: string}) => failure?.code ?? '', errorText: String, failureText: String}));
jest.mock('../src/screens/files/NoteEditor', () => ({NoteEditor: () => null}));
jest.mock('../src/components/ImageViewer', () => ({ZoomImage: () => null}));

const texts = (node: ReactTestInstance) => node.findAllByType(Text).map(item => [].concat(item.props.children).join(''));
function pressable(root: ReactTestInstance, label: string): ReactTestInstance {
  const text = root.findAllByType(Text).find(item => [].concat(item.props.children).join('') === label);
  if (!text) throw new Error(`no «${label}» in ${JSON.stringify(texts(root))}`);
  let node: ReactTestInstance | null = text;
  while (node && typeof node.props.onPress !== 'function') node = node.parent;
  if (!node) throw new Error(`«${label}» is not pressable`);
  return node;
}
const byLabel = (root: ReactTestInstance, label: string) => root.find(node => node.props.accessibilityLabel === label && typeof node.props.onPress === 'function');
const lastByLabel = (root: ReactTestInstance, label: string) => {const all = root.findAll(node => node.props.accessibilityLabel === label && typeof node.props.onPress === 'function'); if (!all.length) throw new Error(`no ${label}`); return all[all.length - 1];};
const row = (root: ReactTestInstance, name: string) => root.find(node => node.props.accessibilityLabel === name && typeof node.props.onLongPress === 'function');

describe('«Файлы» selection bar (2.0.0-beta.38)', () => {
  // A cold transform of FilesScreens and its imports can pass 5 s when every suite runs in parallel: load it outside the test timeout.
  beforeAll(() => {require('../src/screens/files/FilesScreens');}, 60_000);
  beforeEach(() => {jest.useFakeTimers(); mockTrash.mockClear(); mockShare.mockClear(); mockZip.mockClear(); mockMove.mockReset();});
  afterEach(() => jest.useRealTimers());

  async function open() {
    const {FolderScreen} = require('../src/screens/files/FilesScreens');
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<FolderScreen path="library" root/>);});
    return tree;
  }

  it('«Удалить» trashes the selected rows, not the row whose ⋯ menu was opened before', async () => {
    const tree = await open();
    await act(async () => {byLabel(tree.root, 'Действия: A.txt').props.onPress();});
    await act(async () => {lastByLabel(tree.root, 'Закрыть').props.onPress(); jest.advanceTimersByTime(400);});
    await act(async () => {row(tree.root, 'B.txt').props.onLongPress();});
    await act(async () => {row(tree.root, 'C.txt').props.onPress();});
    await act(async () => {byLabel(tree.root, 'Удалить').props.onPress();});
    expect(mockTrash).toHaveBeenCalledWith(['library/B.txt', 'library/C.txt']);
    act(() => tree.unmount());
  });

  it('«Поделиться» with a folder in the selection sends one zip', async () => {
    const tree = await open();
    await act(async () => {row(tree.root, 'A.txt').props.onLongPress();});
    await act(async () => {row(tree.root, 'Фото').props.onPress();});
    await act(async () => {byLabel(tree.root, 'Поделиться').props.onPress();});
    expect(mockShare).not.toHaveBeenCalled();
    expect(mockZip).toHaveBeenCalledWith(['library/A.txt', 'library/Фото'], 'Архив.zip', 'share');
    act(() => tree.unmount());
  });

  it('a name clash on «Переместить» asks, then retries with the choice for all', async () => {
    mockMove.mockRejectedValueOnce({code: 'CONFLICT'}).mockResolvedValueOnce([{name: 'A.txt'}]);
    const tree = await open();
    await act(async () => {byLabel(tree.root, 'Действия: A.txt').props.onPress();});
    await act(async () => {pressable(tree.root, 'Переместить').props.onPress(); jest.advanceTimersByTime(400);});
    await act(async () => {lastByLabel(tree.root, 'Фото').props.onPress();});
    await act(async () => {pressable(tree.root, 'Сюда').props.onPress();});
    expect(mockMove).toHaveBeenCalledWith(['library/A.txt'], 'library/Фото', undefined);
    await act(async () => {pressable(tree.root, 'Оставить оба — для всех').props.onPress();});
    expect(mockMove).toHaveBeenLastCalledWith(['library/A.txt'], 'library/Фото', 'keepBoth');
    act(() => tree.unmount());
  });
});
