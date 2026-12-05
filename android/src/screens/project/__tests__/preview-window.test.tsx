import React from 'react';
import renderer, {act} from 'react-test-renderer';

const webs: Array<{props: Record<string, any>; handle: Record<string, jest.Mock>}> = [];
jest.mock('../../../components/PreviewWebView', () => {
  const R = jest.requireActual('react');
  const {Text: T} = jest.requireActual('react-native');
  return {PreviewWebView: R.forwardRef((props: Record<string, any>, ref: React.Ref<unknown>) => {
    const handle = R.useRef({goBack: jest.fn(), reload: jest.fn(), stop: jest.fn(), load: jest.fn(), clearCache: jest.fn()}).current;
    R.useImperativeHandle(ref, () => handle, []);
    webs.push({props, handle});
    return <T>web</T>;
  })};
});
import {PreviewWindow, NOT_RESPONDING, RETRY_MS} from '../PreviewWindow';

/* eslint-disable @typescript-eslint/no-explicit-any */
(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const BASE = 'http://p-abcdefghijklmnopqrstuvwxyz.localhost:41234';
const mounted: renderer.ReactTestRenderer[] = [];
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); webs.length = 0; jest.useRealTimers();});
const flat = (node: unknown): string => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(flat).join('') : node && typeof node === 'object' && 'props' in node ? flat((node as {props: {children?: unknown}}).props.children) : '';
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => flat(node.props.children));
const props = (extra: Record<string, unknown> = {}) => ({base: BASE, port: 5173, path: '/a', size: 'phone' as const, landscape: false, onState: jest.fn(), onExternal: jest.fn(), onSockets: jest.fn(), ...extra});
const mount = (extra: Record<string, unknown> = {}) => {let tree!: renderer.ReactTestRenderer; act(() => {tree = renderer.create(<PreviewWindow {...props(extra)}/>); mounted.push(tree);}); return tree;};

describe('the window of a site', () => {
  it('opens at the page it was given, on the origin of its port', () => {
    mount();
    expect(webs[0].props.initialUrl).toBe('http://p5173-abcdefghijklmnopqrstuvwxyz.localhost:41234/a'); expect(webs[0].props.userAgent).toBeNull();
  });
  it('the page is laid out at the emulated width by the WebView itself: tablet 820, laptop 1280, turned tablet 1180, the phone has none', () => {
    const tree = mount({size: 'tablet'});
    expect(webs[webs.length - 1].props.viewportWidth).toBe(820);
    act(() => tree.update(<PreviewWindow {...props({size: 'laptop'})}/>)); expect(webs[webs.length - 1].props.viewportWidth).toBe(1280);
    act(() => tree.update(<PreviewWindow {...props({size: 'tablet', landscape: true})}/>)); expect(webs[webs.length - 1].props.viewportWidth).toBe(1180);
    act(() => tree.update(<PreviewWindow {...props({size: 'phone'})}/>)); expect(webs[webs.length - 1].props.viewportWidth).toBeUndefined();
  });
  it('a tablet gets the tablet\'s user agent; changing the size builds the window again at the page it was on', () => {
    const tree = mount();
    act(() => tree.update(<PreviewWindow {...props({size: 'tablet', path: '/b'})}/>));
    const last = webs[webs.length - 1];
    expect(last.props.userAgent).toContain('Tablet'); expect(last.props.initialUrl.endsWith('/b')).toBe(true);
  });
  it('a path that changes by itself (the person moved inside the site) does not rebuild the window', () => {
    const tree = mount();
    const count = webs.length;
    act(() => tree.update(<PreviewWindow {...props({path: '/c'})}/>));
    expect(webs.filter(item => item.props.initialUrl.endsWith('/c'))).toHaveLength(0); expect(webs.length).toBeGreaterThanOrEqual(count);
  });
  it('a page that does not answer: the line with the port, «Повторить» and «Журнал»; it retries by itself every five seconds', () => {
    jest.useFakeTimers();
    const onLog = jest.fn();
    const tree = mount({onLog});
    expect(texts(tree).some(text => text === NOT_RESPONDING(5173))).toBe(false);
    act(() => webs[0].props.onProblem({kind: 'status', status: 502}));
    expect(texts(tree)).toEqual(expect.arrayContaining([NOT_RESPONDING(5173)]));
    const pressByLabel = (label: string) => act(() => {tree.root.findAll(node => node.props.accessibilityLabel === label && typeof node.props.onPress === 'function')[0].props.onPress();});
    pressByLabel('Повторить'); expect(webs[0].handle.reload).toHaveBeenCalledTimes(1);
    pressByLabel('Журнал'); expect(onLog).toHaveBeenCalled();
    act(() => {jest.advanceTimersByTime(RETRY_MS * 2 + 10);});
    expect(webs[0].handle.reload.mock.calls.length).toBeGreaterThanOrEqual(3);
    act(() => webs[0].props.onProblem(null));
    expect(texts(tree).some(text => text === NOT_RESPONDING(5173))).toBe(false);
  });
});
