/**
 * C-02 / C-03 / C-12: «Назад» of the text-file editor waits for the save and asks before dropping text that is not in the file;
 * «Взять их версию» asks first and can keep the user's text as a copy.
 */
import React from 'react';
import renderer, {act, type ReactTestInstance} from 'react-test-renderer';
import {Text, TextInput} from 'react-native';
jest.mock('react-native/src/private/animated/NativeAnimatedHelper', () => {
  const actual = jest.requireActual('react-native/src/private/animated/NativeAnimatedHelper');
  return {...actual, __esModule: true, default: {...actual.default, shouldUseNativeDriver: () => false}, shouldUseNativeDriver: () => false};
});

const mockRead = jest.fn(), mockPop = jest.fn(), mockPush = jest.fn();
jest.mock('../../../api', () => ({invalidate: jest.fn(), useResource: () => ({data: null, loading: false, error: '', refreshing: false, stale: false, status: 0, reload: jest.fn(), setData: jest.fn()}), useInvalidation: jest.fn()}));
jest.mock('../../../gora/files', () => ({
  fm: {readTextFile: (...args: unknown[]) => mockRead(...args), writeText: jest.fn(), createFile: jest.fn(async () => ({})), trash: jest.fn(), rename: jest.fn()},
  files: {open: jest.fn()},
  isNote: () => false, parentOf: (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : path,
}));
const mockCode = {value: ''};
jest.mock('../../../native', () => ({Native: {haptic: jest.fn(), copyText: jest.fn()}, errorCode: () => mockCode.value, errorText: String, failureText: String}));
jest.mock('../../../nav', () => ({useNav: () => ({push: mockPush, pop: mockPop}), useScreenActive: () => true}));
import {fm} from '../../../gora/files';
import {TextFileEditor} from '../TextFileEditor';
import {LEAVE_WAIT_MS, copyName, createCopy, leaveVerdict} from '../editor-guard';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const flush = () => act(async () => {await Promise.resolve(); await Promise.resolve(); await Promise.resolve();});
const mount = async (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; await act(async () => {tree = renderer.create(element);}); await flush(); return tree;};
const texts = (node: ReactTestInstance) => node.findAllByType(Text).map(item => [item.props.children].flat(5).filter(x => typeof x === 'string').join(''));
const byLabel = (tree: renderer.ReactTestRenderer, label: string) => tree.root.findAll(node => node.props.accessibilityLabel === label && typeof node.props.onPress === 'function')[0];
const row = (tree: renderer.ReactTestRenderer, title: string) => tree.root.findAll(node => node.props.title === title && typeof node.props.onPress === 'function')[0];
const file = (over = {}) => ({text: 'a,b\n1,2\n', revision: 'r1', size: 8, truncated: false, binary: false, ...over});
const open = async () => {
  const tree = await mount(<TextFileEditor path="library/data.csv"/>);
  await act(async () => {byLabel(tree, 'Изменить').props.onPress();});
  return tree;
};
const type = async (tree: renderer.ReactTestRenderer, value: string) => {await act(async () => {tree.root.findByType(TextInput).props.onChangeText(value);});};
beforeEach(() => {jest.clearAllMocks(); jest.useRealTimers(); mockCode.value = ''; mockRead.mockResolvedValue(file()); (fm.writeText as jest.Mock).mockResolvedValue({revision: 'r2'});});

describe('editor-guard logic', () => {
  it('decides what Back may do', () => {
    expect(leaveVerdict('saved', 'a', 'a')).toBe('leave');
    expect(leaveVerdict('readonly', 'b', 'a')).toBe('leave');
    expect(leaveVerdict('dirty', 'b', 'a')).toBe('save');
    expect(leaveVerdict('error', 'b', 'a')).toBe('save');
    expect(leaveVerdict('conflict', 'b', 'a')).toBe('ask');
    expect(leaveVerdict('conflict', 'a', 'a')).toBe('leave');
  });
  it('names the copy and retries the name on a clash', async () => {
    expect(copyName('Заметка.md')).toBe('Заметка (моя копия).md');
    expect(copyName('Заметка.md', 1)).toBe('Заметка (моя копия 2).md');
    expect(copyName('Makefile')).toBe('Makefile (моя копия)');
    const create = jest.fn().mockRejectedValueOnce(new Error('exists')).mockResolvedValueOnce({});
    await expect(createCopy('a.txt', create)).resolves.toBe('a (моя копия 2).txt');
    await expect(createCopy('a.txt', async () => {throw new Error('no');}, 2)).rejects.toThrow('no');
  });
});

describe('text editor: Back with unsaved text', () => {
  it('leaves at once when nothing is unsaved', async () => {
    const tree = await mount(<TextFileEditor path="library/data.csv"/>);
    await act(async () => {byLabel(tree, 'Назад').props.onPress();});
    expect(mockPop).toHaveBeenCalledTimes(1);
  });
  it('waits for the write that is in flight before leaving', async () => {
    let done!: (value: {revision: string}) => void;
    (fm.writeText as jest.Mock).mockReturnValue(new Promise(resolve => {done = resolve;}));
    const tree = await open();
    await type(tree, 'a,b\n3,4\n');
    await act(async () => {byLabel(tree, 'Назад').props.onPress();});
    expect(fm.writeText).toHaveBeenCalledWith('library/data.csv', 'a,b\n3,4\n', 'r1');
    expect(mockPop).not.toHaveBeenCalled();
    expect(texts(tree.root)).toContain('Сохраняю…');
    await act(async () => {done({revision: 'r2'});});
    await flush();
    expect(mockPop).toHaveBeenCalledTimes(1);
  });
  it('asks instead of leaving when the save failed, and keeps the text', async () => {
    (fm.writeText as jest.Mock).mockRejectedValue(new Error('offline'));
    const tree = await open();
    await type(tree, 'precious');
    await act(async () => {byLabel(tree, 'Назад').props.onPress();});
    await flush();
    expect(mockPop).not.toHaveBeenCalled();
    expect(row(tree, 'Выйти без сохранения')).toBeDefined();
    expect(row(tree, 'Остаться')).toBeDefined();
    expect(tree.root.findByType(TextInput).props.value).toBe('precious');
    await act(async () => {row(tree, 'Выйти без сохранения').props.onPress();});
    expect(mockPop).toHaveBeenCalledTimes(1);
  });
  it('«Повторить сохранение» writes again and then leaves', async () => {
    (fm.writeText as jest.Mock).mockRejectedValueOnce(new Error('offline'));
    const tree = await open();
    await type(tree, 'precious');
    await act(async () => {byLabel(tree, 'Назад').props.onPress();});
    await flush();
    expect(mockPop).not.toHaveBeenCalled();
    await act(async () => {row(tree, 'Повторить сохранение').props.onPress();});
    await flush();
    expect(fm.writeText).toHaveBeenCalledTimes(2);
    expect(mockPop).toHaveBeenCalledTimes(1);
  });
  it('a conflict is never left silently', async () => {
    mockCode.value = 'CONFLICT';
    (fm.writeText as jest.Mock).mockRejectedValue(new Error('conflict'));
    const tree = await open();
    await type(tree, 'mine');
    await act(async () => {byLabel(tree, 'Готово').props.onPress();});
    await flush();
    await act(async () => {byLabel(tree, 'Назад').props.onPress();});
    await flush();
    expect(mockPop).not.toHaveBeenCalled();
    expect(row(tree, 'Выйти без сохранения')).toBeDefined();
    expect(row(tree, 'Повторить сохранение')).toBeUndefined();
  });
  it('does not wait forever for a write that never answers', async () => {
    jest.useFakeTimers();
    (fm.writeText as jest.Mock).mockReturnValue(new Promise(() => {}));
    const tree = await open();
    await type(tree, 'x');
    await act(async () => {byLabel(tree, 'Назад').props.onPress();});
    await act(async () => {jest.advanceTimersByTime(LEAVE_WAIT_MS + 10);});
    await flush();
    expect(mockPop).not.toHaveBeenCalled();
    expect(row(tree, 'Выйти без сохранения')).toBeDefined();
  });
});

describe('text editor: «Взять их версию»', () => {
  const conflict = async () => {
    mockCode.value = 'CONFLICT';
    (fm.writeText as jest.Mock).mockRejectedValue(new Error('conflict'));
    const tree = await open();
    await type(tree, 'my words');
    await act(async () => {byLabel(tree, 'Готово').props.onPress();});
    await flush();
    mockCode.value = '';
    mockRead.mockResolvedValue(file({text: 'their words', revision: 'r9'}));
    return tree;
  };
  const press = (tree: renderer.ReactTestRenderer, title: string) => tree.root.findAll(node => node.props.title === title && typeof node.props.onPress === 'function')[0];
  it('asks before replacing the text and does not touch it on cancel', async () => {
    const tree = await conflict();
    await act(async () => {press(tree, 'Взять их версию').props.onPress();});
    expect(texts(tree.root)).toContain('Взять их версию?');
    expect(tree.root.findByType(TextInput).props.value).toBe('my words');
    expect(fm.createFile).not.toHaveBeenCalled();
  });
  it('keeps the user text as a copy, then takes theirs', async () => {
    const tree = await conflict();
    await act(async () => {press(tree, 'Взять их версию').props.onPress();});
    await act(async () => {row(tree, 'Сохранить мою копией и взять их').props.onPress();});
    await flush();
    expect(fm.createFile).toHaveBeenCalledWith('library', 'data (моя копия).csv', 'my words');
    expect(tree.root.findAllByType(TextInput)[0]?.props.value).toBe('their words');
  });
  it('keeps the conflict open when the copy cannot be written', async () => {
    const tree = await conflict();
    (fm.createFile as jest.Mock).mockRejectedValue(new Error('disk full'));
    await act(async () => {press(tree, 'Взять их версию').props.onPress();});
    await act(async () => {row(tree, 'Сохранить мою копией и взять их').props.onPress();});
    await flush();
    expect(tree.root.findByType(TextInput).props.value).toBe('my words');
    expect(texts(tree.root)).toContain('Конфликт версий');
  });
  it('replaces only on the explicit destructive choice', async () => {
    const tree = await conflict();
    await act(async () => {press(tree, 'Взять их версию').props.onPress();});
    await act(async () => {row(tree, 'Взять их, мои правки удалить').props.onPress();});
    await flush();
    expect(fm.createFile).not.toHaveBeenCalled();
    expect(tree.root.findAllByType(TextInput)[0]?.props.value).toBe('their words');
  });
});
