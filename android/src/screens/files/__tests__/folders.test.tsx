/**
 * Regression (2.0.0-beta.22.1): the owner could not create folders in «Файлы» — «Новая папка» only lived inside the «Загрузить»
 * sheet — so «Переместить» had nowhere to go. Now: «+» → «Новая папка» at the root and at any depth, and the move picker
 * creates a folder inline and moves into it.
 */
import React from 'react';
import renderer, {act, type ReactTestInstance} from 'react-test-renderer';
import {Text, TextInput} from 'react-native';

const mockEntries: Record<string, {name: string; path: string; kind: 'dir' | 'file'; size: number; mtimeMs: number; mime: string | null}[]> = {
  library: [{name: 'song.mp3', path: 'library/song.mp3', kind: 'file', size: 1000, mtimeMs: 1, mime: 'audio/mpeg'}],
  'library/Музыка': [],
};
const mockMkdir = jest.fn(async (parent: string, name: string) => ({name, path: `${parent}/${name}`, kind: 'dir', size: 0, mtimeMs: 2, mime: null}));
const mockMove = jest.fn(async () => []);
jest.mock('../../../api', () => ({
  invalidate: jest.fn(), useInvalidation: jest.fn(),
  useResource: (path: string | null) => {
    const input = path?.includes('?') ? JSON.parse(path.slice(path.indexOf('?') + 1)) : {};
    const data = !path ? null : path.startsWith('fileManager.roots') ? [{id: 'library', label: 'Библиотека'}] : path.startsWith('fileManager.list') ? {path: input.path, entries: mockEntries[input.path] ?? []} : null;
    return {data, loading: false, error: '', refreshing: false, stale: false, status: 0, reload: jest.fn(), setData: jest.fn()};
  },
}));
jest.mock('../../../gora/files', () => ({
  fm: {
    list: (path: string, sort = 'name', direction = 'asc') => `fileManager.list?${JSON.stringify({path, sort, direction})}`, roots: () => 'fileManager.roots', trashList: () => 'fileManager.trashList',
    usage: () => 'fileManager.usage', starred: () => 'fileManager.starred', recent: () => 'fileManager.recent',
    mkdir: (...args: [string, string]) => mockMkdir(...args), move: (...args: unknown[]) => (mockMove as jest.Mock)(...args), search: jest.fn(async () => []),
  },
  files: {available: () => true, uploads: async () => [], onUpload: () => () => {}, onTransfer: () => () => {}, thumb: async () => null},
  isNote: (name: string) => /\.md$/.test(name), parentOf: (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : path,
}));
jest.mock('../../../native', () => ({rpcPath: (path: string, input?: unknown) => input === undefined ? path : `${path}?${JSON.stringify(input)}`, Native: {haptic: jest.fn(), copyText: jest.fn()}, errorCode: () => '', errorText: String, failureText: String}));
jest.mock('../NoteEditor', () => ({NoteEditor: () => null}));
jest.mock('../../../components/ImageViewer', () => ({ZoomImage: () => null}));

const texts = (node: ReactTestInstance) => node.findAllByType(Text).map(item => [].concat(item.props.children).join(''));
/** The nearest pressable ancestor of the text `label`. */
function pressable(root: ReactTestInstance, label: string): ReactTestInstance {
  const text = root.findAllByType(Text).find(item => [].concat(item.props.children).join('') === label);
  if (!text) throw new Error(`no «${label}» in ${JSON.stringify(texts(root))}`);
  let node: ReactTestInstance | null = text;
  while (node && typeof node.props.onPress !== 'function') node = node.parent;
  if (!node) throw new Error(`«${label}» is not pressable`);
  return node;
}
const byLabel = (root: ReactTestInstance, label: string) => root.find(node => node.props.accessibilityLabel === label && typeof node.props.onPress === 'function');

describe('«Файлы»: folders everywhere', () => {
  // A cold transform of FilesScreens and its imports can pass 5 s when every suite runs in parallel: load it outside the test timeout.
  beforeAll(() => {require('../FilesScreens');}, 60_000);
  beforeEach(() => {jest.useFakeTimers(); mockMkdir.mockClear(); mockMove.mockClear();});
  afterEach(() => jest.useRealTimers());

  async function createFolderIn(path: string, name: string) {
    const {FolderScreen} = require('../FilesScreens');
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<FolderScreen path={path} root={path === 'library'}/>);});
    await act(async () => {byLabel(tree.root, 'Создать или загрузить').props.onPress();});
    await act(async () => {pressable(tree.root, 'Новая папка').props.onPress(); jest.advanceTimersByTime(400);});
    const input = tree.root.findAllByType(TextInput).find(node => node.props.autoFocus);
    await act(async () => {input!.props.onChangeText(name);});
    await act(async () => {pressable(tree.root, 'Создать').props.onPress();});
    act(() => tree.unmount());
  }

  it('creates a folder at the root from «+»', async () => {
    await createFolderIn('library', 'QA Music');
    expect(mockMkdir).toHaveBeenCalledWith('library', 'QA Music');
  });

  it('creates a folder at any depth', async () => {
    await createFolderIn('library/Музыка', 'QA Beats');
    expect(mockMkdir).toHaveBeenCalledWith('library/Музыка', 'QA Beats');
  });

  it('the move picker creates a folder inline and moves into it', async () => {
    const {FolderPicker} = require('../FilesScreens');
    const onPick = jest.fn();
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<FolderPicker visible title="Переместить в…" start="library" onClose={jest.fn()} onPick={onPick}/>);});
    await act(async () => {pressable(tree.root, 'Новая папка здесь').props.onPress();});
    const input = tree.root.findAllByType(TextInput).find(node => node.props.autoFocus);
    await act(async () => {input!.props.onChangeText('QA Target');});
    await act(async () => {pressable(tree.root, 'Создать').props.onPress();});
    expect(mockMkdir).toHaveBeenCalledWith('library', 'QA Target');
    await act(async () => {pressable(tree.root, 'Сюда').props.onPress();});
    expect(onPick).toHaveBeenCalledWith('library/QA Target');
    act(() => tree.unmount());
  });

  it('leaving a folder with «Новая папка здесь» open re-enables «Сюда» (beta.38 regression)', async () => {
    const {FolderPicker} = require('../FilesScreens');
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<FolderPicker visible title="Переместить в…" start="library/Музыка" onClose={jest.fn()} onPick={jest.fn()}/>);});
    const confirm = () => tree.root.find(node => node.props.title === 'Сюда' && 'disabled' in node.props);
    expect(confirm().props.disabled).toBe(false);
    await act(async () => {pressable(tree.root, 'Новая папка здесь').props.onPress();});
    expect(confirm().props.disabled).toBe(true);
    await act(async () => {byLabel(tree.root, 'Вверх').props.onPress();});
    expect(confirm().props.disabled).toBe(false);
    act(() => tree.unmount());
  });
});
