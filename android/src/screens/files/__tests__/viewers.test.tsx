/**
 * «Файлы» viewers (2.0.0-beta.41): a text file opens for reading (no keyboard, no accidental edits) and is edited on «Изменить»;
 * the image viewer is a full-screen Modal (statusBarTranslucent), so no white band is left above its header.
 */
import React from 'react';
import renderer, {act, type ReactTestInstance} from 'react-test-renderer';
import {Modal, Text, TextInput} from 'react-native';

const mockRead = jest.fn();
jest.mock('../../../api', () => ({invalidate: jest.fn(), useResource: () => ({data: null, loading: false, error: '', refreshing: false, stale: false, status: 0, reload: jest.fn(), setData: jest.fn()}), useInvalidation: jest.fn()}));
jest.mock('../../../gora/files', () => ({
  fm: {readTextFile: (...args: unknown[]) => mockRead(...args), writeText: jest.fn(async () => ({revision: 'r2'})), trash: jest.fn(), rename: jest.fn(),
    list: () => 'l', roots: () => 'r', trashList: () => 't', usage: () => 'u', starred: () => 's', recent: () => 'rc', mkdir: jest.fn(), move: jest.fn(), search: jest.fn(async () => [])},
  files: {available: () => true, uploads: async () => [], onUpload: () => () => {}, onTransfer: () => () => {}, thumb: async () => null, open: jest.fn(), share: jest.fn(), saveToDevice: jest.fn(),
    image: jest.fn(async () => ({dataUri: 'data:image/png;base64,AA==', width: 10, height: 10}))},
  isNote: () => false, parentOf: (path: string) => path,
}));
const mockCode = {value: ''};
jest.mock('../../../native', () => ({Native: {haptic: jest.fn(), copyText: jest.fn()}, errorCode: () => mockCode.value, errorText: String, failureText: String}));
jest.mock('../../../nav', () => ({useNav: () => ({push: jest.fn(), pop: jest.fn()}), useScreenActive: () => true}));
jest.mock('../NoteEditor', () => ({NoteEditor: () => null}));
jest.mock('../../../components/ImageViewer', () => ({ZoomImage: () => null}));
import {fm} from '../../../gora/files';
import {TextFileEditor} from '../TextFileEditor';
import {PreviewScreen} from '../FilesScreens';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const flush = () => act(async () => {await Promise.resolve(); await Promise.resolve();});
const mount = async (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; await act(async () => {tree = renderer.create(element);}); await flush(); return tree;};
const texts = (node: ReactTestInstance) => node.findAllByType(Text).map(item => [item.props.children].flat(5).filter(x => typeof x === 'string').join(''));
const byLabel = (tree: renderer.ReactTestRenderer, label: string) => tree.root.findAll(node => node.props.accessibilityLabel === label && typeof node.props.onPress === 'function')[0];
const file = (over = {}) => ({text: 'a,b\n1,2\n', revision: 'r1', size: 8, truncated: false, binary: false, ...over});
beforeEach(() => {jest.clearAllMocks(); mockRead.mockResolvedValue(file());});

describe('text file viewer', () => {
  it('opens an existing file for reading: text shown, no input, «Изменить» in the header', async () => {
    const tree = await mount(<TextFileEditor path="library/data.csv"/>);
    expect(tree.root.findAllByType(TextInput)).toHaveLength(0);
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['data.csv', 'Просмотр']));
    expect(texts(tree.root).some(value => value.includes('a,b'))).toBe(true);
    expect(byLabel(tree, 'Изменить')).toBeDefined();
  });
  it('starts editing on «Изменить» and returns to reading on «Готово»', async () => {
    const tree = await mount(<TextFileEditor path="library/data.csv"/>);
    await act(async () => {byLabel(tree, 'Изменить').props.onPress();});
    expect(tree.root.findAllByType(TextInput)).toHaveLength(1);
    expect(byLabel(tree, 'Готово')).toBeDefined();
    await act(async () => {byLabel(tree, 'Готово').props.onPress();});
    expect(tree.root.findAllByType(TextInput)).toHaveLength(0);
  });
  it('opens a new file straight in the editor', async () => {
    mockRead.mockResolvedValue(file({text: ''}));
    const tree = await mount(<TextFileEditor path="library/new.txt" created/>);
    expect(tree.root.findAllByType(TextInput)).toHaveLength(1);
  });
  it('offers no edit for a read-only file', async () => {
    const tree = await mount(<TextFileEditor path="library/data.csv" readOnly/>);
    expect(byLabel(tree, 'Изменить')).toBeUndefined();
    expect(tree.root.findAllByType(TextInput)).toHaveLength(0);
  });
});

describe('image viewer', () => {
  it('opens in a full-screen translucent-status-bar window, so the picture and the black backdrop reach the top edge', async () => {
    const entry = {name: 'a.png', path: 'library/a.png', kind: 'file' as const, size: 10, mtimeMs: 1, mime: 'image/png'};
    const tree = await mount(<PreviewScreen items={[entry]} index={0}/>);
    const modal = tree.root.findByType(Modal);
    expect(modal.props).toMatchObject({visible: true, statusBarTranslucent: true});
    expect(tree.root.findAll(node => node.props.testID === 'preview-status-fill')).toHaveLength(0);
    const root = tree.root.find(node => node.props.testID === 'preview-root' && typeof node.type === 'string');
    const style = ([] as Record<string, unknown>[]).concat(root.props.style).flat(3).reduce((all, part) => ({...all, ...part}), {});
    expect(style).toMatchObject({backgroundColor: '#000000'});
  });
});

describe('text file editor: «Готово» and failed saves', () => {
  const edit = async () => {
    const tree = await mount(<TextFileEditor path="library/data.csv"/>);
    await act(async () => {byLabel(tree, 'Изменить').props.onPress();});
    await act(async () => {tree.root.findByType(TextInput).props.onChangeText('a,b\n3,4\n');});
    return tree;
  };
  it('leaves the editor on «Готово» only after the save has gone through', async () => {
    const tree = await edit();
    await act(async () => {byLabel(tree, 'Готово').props.onPress();});
    await flush();
    expect(fm.writeText).toHaveBeenCalledWith('library/data.csv', 'a,b\n3,4\n', 'r1');
    expect(tree.root.findAllByType(TextInput)).toHaveLength(0);
    expect(texts(tree.root)).toContain('Просмотр');
  });
  it('stays in the editor and says so when the save fails', async () => {
    (fm.writeText as jest.Mock).mockRejectedValueOnce(new Error('boom'));
    const tree = await edit();
    await act(async () => {byLabel(tree, 'Готово').props.onPress();});
    await flush();
    expect(tree.root.findAllByType(TextInput)).toHaveLength(1);
    expect(texts(tree.root)).toContain('Не сохранено — ошибка');
    expect(byLabel(tree, 'Готово')).toBeDefined();
  });
  it('shows the conflict banner and stays in the editor when the file changed elsewhere', async () => {
    mockCode.value = 'CONFLICT';
    (fm.writeText as jest.Mock).mockRejectedValueOnce(new Error('conflict'));
    const tree = await edit();
    await act(async () => {byLabel(tree, 'Готово').props.onPress();});
    await flush();
    mockCode.value = '';
    expect(texts(tree.root)).toEqual(expect.arrayContaining(['Файл изменён в другом месте', 'Конфликт версий']));
    expect(tree.root.findAllByType(TextInput)).toHaveLength(1);
  });
  it('leaves the editor on «Готово» when a failed save is followed by a retry that works', async () => {
    (fm.writeText as jest.Mock).mockRejectedValueOnce(new Error('boom'));
    const tree = await edit();
    await act(async () => {byLabel(tree, 'Готово').props.onPress();});
    await flush();
    await act(async () => {byLabel(tree, 'Готово').props.onPress();});
    await flush();
    expect(tree.root.findAllByType(TextInput)).toHaveLength(0);
  });
});
