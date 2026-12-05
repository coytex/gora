/**
 * Contract C2, phone side: a file the agent sends is a card (name, size, Сохранить/Поделиться, tap opens), and a plain server path in its text
 * is a chip that goes through chatFiles.resolvePath before opening like a card.
 */
import React from 'react';
import renderer, {act, type ReactTestInstance} from 'react-test-renderer';
import {Text} from 'react-native';

const mockInfo = jest.fn();
const mockResolve = jest.fn();
const mockToast = jest.fn();
jest.mock('../../native', () => ({errorText: (code: unknown) => `ошибка ${String(code)}`, failureText: (code: unknown) => `ошибка ${String(code)}`, bridge: {}, call: jest.fn()}));
jest.mock('../../gora/assets', () => ({...jest.requireActual('../../gora/assets'), assetInfo: (id: string) => mockInfo(id)}));
jest.mock('../../gora/files', () => ({files: {onTransfer: () => () => {}}, chatFiles: {resolvePath: (...args: unknown[]) => mockResolve(...args)}}));
jest.mock('../../ui', () => {
  const {Text: T, View: V} = jest.requireActual('react-native');
  return {Icon: () => null, useToast: () => ({show: mockToast}), Button: V, Sheet: V, ActionSheet: V, IconButton: V, ProgressBar: V, Skeleton: V, ui: {}, T};
});
jest.mock('../AssetImage', () => ({AssetImage: () => null}));
import {AiMarkdown} from '../AiMarkdown';
import {AssetFileCard, AttachmentMention} from '../AssetFileCard';
import {ChatFilesContext} from '../chat-files-context';

const flush = () => act(async () => {await Promise.resolve(); await Promise.resolve();});
const textOf = (node: ReactTestInstance): string => node.findAllByType(Text).map(item => [item.props.children].flat(5).filter(x => typeof x === 'string').join('')).join('|');
(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const withCtx = async (element: React.ReactElement, ctx: Partial<React.ContextType<typeof ChatFilesContext>> = {}) => {
  const value = {chatId: 'chat-1', openAsset: jest.fn(), save: jest.fn(), share: jest.fn(), ...ctx};
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {tree = renderer.create(<ChatFilesContext.Provider value={value}>{element}</ChatFilesContext.Provider>);});
  return {value, tree};
};
const press = (tree: renderer.ReactTestRenderer, label: string) => {
  const target = tree.root.findAll(node => node.props.accessibilityLabel === label && typeof node.props.onPress === 'function')[0];
  expect(target).toBeDefined();
  return act(async () => {await target.props.onPress();});
};

beforeEach(() => {jest.clearAllMocks(); mockInfo.mockResolvedValue({id: 'a1', name: 'Отчёт.md', mime: 'text/markdown', size: 4210});});

describe('AssetFileCard', () => {
  it('shows name, type and size, and opens, saves and shares through the screen', async () => {
    const {tree, value} = await withCtx(<AssetFileCard id="a1" name="report"/>);
    await flush();
    const text = textOf(tree.root);
    expect(text).toContain('Отчёт.md');
    expect(text).toContain('Markdown');
    await press(tree, 'Открыть Отчёт.md');
    expect(value.openAsset).toHaveBeenCalledWith(expect.objectContaining({id: 'a1'}));
    await press(tree, 'Сохранить Отчёт.md');
    expect(value.save).toHaveBeenCalledTimes(1);
    await press(tree, 'Поделиться Отчёт.md');
    expect(value.share).toHaveBeenCalledTimes(1);
  });
  it('says why it failed and asks again on Повторить', async () => {
    mockInfo.mockRejectedValueOnce('HTTP_404');
    const {tree} = await withCtx(<AssetFileCard id="a1" name="report"/>);
    await flush();
    expect(textOf(tree.root)).toContain('ошибка HTTP_404');
    await press(tree, 'Повторить загрузку файла report');
    await flush();
    expect(textOf(tree.root)).toContain('Отчёт.md');
    expect(mockInfo).toHaveBeenCalledTimes(2);
  });
});

describe('AiMarkdown with files', () => {
  it('renders a send_file line as a card and an image line is untouched', async () => {
    const {tree} = await withCtx(<AiMarkdown text={'Готово:\n\n[Отчёт.md](gora-asset://a1)\n[Смета.pdf](gora-asset://a2)'}/>);
    await flush();
    expect(mockInfo).toHaveBeenCalledWith('a1');
    expect(mockInfo).toHaveBeenCalledWith('a2');
    expect(tree.root.findAll(node => String(node.props.accessibilityLabel ?? '').startsWith('Открыть ')).length).toBeGreaterThanOrEqual(2);
  });
  it('turns a server path into a chip that resolves it in this chat, then opens it like a card', async () => {
    mockResolve.mockResolvedValue({assetId: 'zz1', name: 'report.md', mime: 'text/markdown', size: 12});
    const {tree, value} = await withCtx(<AiMarkdown text={'Лежит в /srv/files/workspaces/app/docs/report.md, смотрите.'}/>);
    await press(tree, 'Открыть файл report.md');
    expect(mockResolve).toHaveBeenCalledWith('chat-1', '/srv/files/workspaces/app/docs/report.md');
    expect(value.openAsset).toHaveBeenCalledWith({id: 'zz1', name: 'report.md', mime: 'text/markdown', size: 12});
  });
  it('explains a path that cannot be opened instead of failing silently', async () => {
    mockResolve.mockResolvedValue({error: 'not_found'});
    const {tree, value} = await withCtx(<AiMarkdown text={'Журнал: `/srv/files/workspaces/app/build/log.txt`'}/>);
    await press(tree, 'Открыть файл log.txt');
    expect(value.openAsset).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith(expect.stringContaining('не найден'), 'error');
  });
});

describe('relative paths and attachments in messages', () => {
  it('makes a path relative to the project tappable and resolves it inside the project folder', async () => {
    mockResolve.mockResolvedValue({assetId: 'r1', name: 'plan.md', mime: 'text/markdown', size: 5});
    const {tree, value} = await withCtx(<AiMarkdown text={'План лежит в docs/plan.md, а лог в `out/build.log`.'}/>, {projectDir: async () => '/srv/files/workspaces/app'});
    await press(tree, 'Открыть файл plan.md');
    expect(mockResolve).toHaveBeenCalledWith('chat-1', '/srv/files/workspaces/app/docs/plan.md');
    expect(value.openAsset).toHaveBeenCalledWith(expect.objectContaining({id: 'r1'}));
    expect(tree.root.findAll(node => node.props.accessibilityLabel === 'Открыть файл build.log' && typeof node.props.onPress === 'function').length).toBeGreaterThan(0);
  });
  it('sends a relative path as written when the chat has no project, and says so when it is missing', async () => {
    mockResolve.mockResolvedValue({error: 'not_found'});
    const {tree, value} = await withCtx(<AiMarkdown text={'Смотри docs/missing.md'}/>);
    await press(tree, 'Открыть файл missing.md');
    expect(mockResolve).toHaveBeenCalledWith('chat-1', 'docs/missing.md');
    expect(value.openAsset).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith(expect.stringContaining('не найден'), 'error');
  });
  it('leaves plain code and urls in the text alone', async () => {
    const {tree} = await withCtx(<AiMarkdown text={'Запусти `npm test` и открой https://example.com/a/b.html'}/>);
    expect(tree.root.findAll(node => String(node.props.accessibilityLabel ?? '').startsWith('Открыть файл ')).length).toBe(0);
  });
  it('opens the file of a sent message by its server path, at least 44 high', async () => {
    mockResolve.mockResolvedValue({assetId: 'm1', name: 'shot.png', mime: 'image/png', size: 900});
    const {tree, value} = await withCtx(<AttachmentMention label="shot.png" path="/srv/files/workspaces/app/Входящие/chat-1/shot.png"/>);
    const target = tree.root.findAll(node => node.props.accessibilityLabel === 'Открыть файл shot.png' && typeof node.props.onPress === 'function')[0];
    const style = ([] as {minHeight?: number}[]).concat(typeof target.props.style === 'function' ? target.props.style({pressed: false}) : target.props.style).flat(3).filter(Boolean);
    expect(Math.max(...style.map(item => item.minHeight ?? 0))).toBeGreaterThanOrEqual(44);
    await press(tree, 'Открыть файл shot.png');
    expect(mockResolve).toHaveBeenCalledWith('chat-1', '/srv/files/workspaces/app/Входящие/chat-1/shot.png');
    expect(value.openAsset).toHaveBeenCalledWith({id: 'm1', name: 'shot.png', mime: 'image/png', size: 900});
  });
  it('says the file is outside the chat folders for an old token, and shows no size when the phone did not attach it', async () => {
    mockResolve.mockResolvedValue({error: 'outside'});
    const {tree, value} = await withCtx(<AttachmentMention label="old.pdf" path="/srv/other/old.pdf"/>);
    expect(textOf(tree.root)).toBe('old.pdf');
    await press(tree, 'Открыть файл old.pdf');
    expect(value.openAsset).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith(expect.stringContaining('вне папок беседы'), 'error');
  });
});
