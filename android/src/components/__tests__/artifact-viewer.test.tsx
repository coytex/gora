/**
 * A published artifact on the phone: the chat card says what it is, a tap opens a sandboxed WebView (same rules as the desktop's
 * sandboxed frame), Markdown goes through the app's renderer, a page the native read cut is not run.
 */
import React from 'react';
import renderer, {act, type ReactTestInstance} from 'react-test-renderer';
import {Text} from 'react-native';

const mockWeb: {props: Record<string, any>; renders: number} = {props: {}, renders: 0};
jest.mock('react-native-webview', () => {
  return {__esModule: true, default: function MockWeb(props: Record<string, any>) {mockWeb.props = props; mockWeb.renders++; return null;}};
});
const mockRead = jest.fn();
const mockInfo = jest.fn();
jest.mock('../../native', () => ({errorText: (code: unknown) => `ошибка ${String(code)}`, failureText: (code: unknown) => `сбой ${String((code as {message?: string})?.message ?? code)}`, bridge: {readArtifactText: (id: string) => mockRead(id), readAssetText: () => {throw new Error('the artifact viewer must use readArtifactText');}}, call: jest.fn()}));
jest.mock('../../gora/assets', () => ({...jest.requireActual('../../gora/assets'), assetInfo: (id: string) => mockInfo(id)}));
jest.mock('../../gora/files', () => ({files: {onTransfer: () => () => {}}, chatFiles: {resolvePath: jest.fn()}}));
jest.mock('../../ui', () => {
  const {View: V} = jest.requireActual('react-native');
  return {Icon: () => null, useToast: () => ({show: jest.fn()}), Button: V, Sheet: V, ActionSheet: V, IconButton: V, ProgressBar: V, Skeleton: V, ui: {}};
});
jest.mock('../AiMarkdown', () => ({AiMarkdown: ({text}: {text: string}) => require('react').createElement(require('react-native').Text, {testID: 'md'}, `md:${text}`)}));
jest.mock('../AssetImage', () => ({AssetImage: () => null}));
import {AssetFileCard} from '../AssetFileCard';
import {ArtifactViewer, ARTIFACT_TOO_BIG, ARTIFACT_WEB_PROPS, allowArtifactLoad} from '../ArtifactViewer';
import {ChatFilesContext} from '../chat-files-context';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const flush = () => act(async () => {await Promise.resolve(); await Promise.resolve();});
const textOf = (node: ReactTestInstance): string => node.findAllByType(Text).map(item => [item.props.children].flat(5).filter(x => typeof x === 'string').join('')).join('|');
const page = {id: 'art1', name: 'Продажи по неделям-v2.html', mime: 'text/html', size: 900, kind: 'chat-artifact'};
const mounted: renderer.ReactTestRenderer[] = [];
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();});});
const mount = async (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; await act(async () => {tree = renderer.create(element); mounted.push(tree);}); await flush(); return tree;};
const viewer = (info = page, extra: Partial<React.ComponentProps<typeof ArtifactViewer>> = {}) => mount(<ArtifactViewer info={info} onClose={jest.fn()} onSave={jest.fn()} onShare={jest.fn()} {...extra}/>);
const press = (tree: renderer.ReactTestRenderer, label: string) => act(async () => {await tree.root.findAll(n => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function')[0].props.onPress();});
beforeEach(() => {jest.clearAllMocks(); mockWeb.props = {}; mockWeb.renders = 0; mockRead.mockResolvedValue({text: '<h1 id="x">Продажи</h1>', cut: false});});

describe('the artifact card in the chat', () => {
  it('shows the title, «Артефакт · HTML» and opens through the screen', async () => {
    mockInfo.mockResolvedValue(page);
    const openAsset = jest.fn();
    const tree = await mount(<ChatFilesContext.Provider value={{chatId: 'c', openAsset, save: jest.fn(), share: jest.fn()}}><AssetFileCard id="art1" name="x"/></ChatFilesContext.Provider>);
    expect(textOf(tree.root)).toContain('Продажи по неделям');
    expect(textOf(tree.root)).toContain('Артефакт · HTML');
    expect(textOf(tree.root)).not.toContain('-v2');
    await press(tree, 'Открыть Продажи по неделям');
    expect(openAsset).toHaveBeenCalledWith(expect.objectContaining({id: 'art1'}));
  });

  it('a plain file keeps its own card', async () => {
    mockInfo.mockResolvedValue({id: 'f1', name: 'Отчёт.md', mime: 'text/markdown', size: 100, kind: 'chat-file'});
    const tree = await mount(<ChatFilesContext.Provider value={{chatId: 'c', openAsset: jest.fn(), save: jest.fn(), share: jest.fn()}}><AssetFileCard id="f1" name="x"/></ChatFilesContext.Provider>);
    expect(textOf(tree.root)).toContain('Markdown');
    expect(textOf(tree.root)).not.toContain('Артефакт');
  });
});

describe('the artifact viewer', () => {
  it('runs an html page in a WebView with the sandbox rules and the page CSP', async () => {
    await viewer();
    expect(mockRead).toHaveBeenCalledWith('art1');
    const {source} = mockWeb.props;
    expect(source.baseUrl).toBe('about:blank');
    expect(source.html).toContain('Content-Security-Policy');
    expect(source.html).toContain('<h1 id="x">Продажи</h1>');
    expect(mockWeb.props).toMatchObject({
      javaScriptEnabled: true, domStorageEnabled: false, allowFileAccess: false, allowFileAccessFromFileURLs: false, allowUniversalAccessFromFileURLs: false, geolocationEnabled: false,
      setSupportMultipleWindows: false, javaScriptCanOpenWindowsAutomatically: false, thirdPartyCookiesEnabled: false, sharedCookiesEnabled: false, mixedContentMode: 'never', originWhitelist: ['about:*'],
    });
    expect(mockWeb.props.onMessage).toBeUndefined();
    expect(mockWeb.props.injectedJavaScript).toBeUndefined();
    expect(ARTIFACT_WEB_PROPS.javaScriptEnabled).toBe(true);
  });

  it('refuses every navigation but the page itself', () => {
    expect(allowArtifactLoad({url: 'about:blank'})).toBe(true);
    for (const url of ['https://evil.example/x', 'http://localhost:3000/', 'file:///data/x', 'intent://scan#Intent;end', 'data:text/html,hi', 'javascript:alert(1)']) expect(allowArtifactLoad({url})).toBe(false);
  });

  it('shows the source instead of the page and back, and hands the file to Сохранить and Поделиться', async () => {
    const onSave = jest.fn(), onShare = jest.fn();
    const tree = await viewer(page, {onSave, onShare});
    await press(tree, 'Исходник');
    expect(textOf(tree.root)).toContain('<h1 id="x">Продажи</h1>');
    await press(tree, 'Исходник');
    await press(tree, `Сохранить ${page.name}`);
    await press(tree, `Поделиться ${page.name}`);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onShare).toHaveBeenCalledTimes(1);
  });

  it('draws svg and mermaid as pages and Markdown through the app renderer', async () => {
    await viewer({...page, name: 'chart.svg', mime: 'image/svg+xml'});
    mockRead.mockResolvedValue({text: '<svg viewBox="0 0 1 1"></svg>', cut: false});
    const tree = await viewer({...page, id: 'art2', name: 'chart.svg', mime: 'image/svg+xml'});
    expect(mockWeb.props.source.html).toContain('<svg viewBox="0 0 1 1"></svg>');
    mockRead.mockResolvedValue({text: 'graph TD; A-->B', cut: false});
    await viewer({...page, id: 'art3', name: 'flow.mmd', mime: 'text/plain'});
    expect(mockWeb.props.source.html).toContain('class="mermaid"');
    mockWeb.props = {};
    mockRead.mockResolvedValue({text: '# Итоги', cut: false});
    const md = await viewer({...page, id: 'art4', name: 'Итоги.md', mime: 'text/markdown'});
    expect(textOf(md.root)).toContain('md:# Итоги');
    expect(mockWeb.props.source).toBeUndefined();
  });

  it('runs a big page whole: no 64 KB limit, the bridge says when it cut', async () => {
    const big = '<p>'.padEnd(700_000, 'x');
    mockRead.mockResolvedValue({text: big, cut: false});
    await viewer({...page, size: 700_000});
    expect(mockWeb.props.source.html).toContain(big);
    mockWeb.props = {};
    mockRead.mockResolvedValue({text: big.slice(0, 65536), cut: true});
    const tree = await viewer({...page, id: 'art5', size: 700_000});
    expect(textOf(tree.root)).toContain(ARTIFACT_TOO_BIG);
    expect(mockWeb.props.source).toBeUndefined();
  });

  it('says why it failed and reads again on Повторить', async () => {
    mockRead.mockRejectedValueOnce(new Error('NETWORK'));
    const tree = await viewer();
    expect(textOf(tree.root)).toContain('сбой NETWORK');
    await press(tree, 'Повторить');
    await flush();
    expect(mockRead).toHaveBeenCalledTimes(2);
    expect(mockWeb.props.source.html).toContain('Продажи');
  });
});
