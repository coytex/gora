import React from 'react';
import renderer, {act} from 'react-test-renderer';

const mockWeb: {props: Record<string, any>; ref: Record<string, jest.Mock>} = {props: {}, ref: {goBack: jest.fn(), reload: jest.fn(), stopLoading: jest.fn(), injectJavaScript: jest.fn(), clearCache: jest.fn()}};
jest.mock('react-native-webview', () => {
  const R = jest.requireActual('react');
  return {__esModule: true, default: R.forwardRef((props: Record<string, any>, ref: React.Ref<unknown>) => {R.useImperativeHandle(ref, () => mockWeb.ref, []); mockWeb.props = props; return null;})};
});
const mockWindowWeb: {props: Record<string, any>; handle: Record<string, jest.Mock>; builds: number} = {props: {}, handle: {goBack: jest.fn(), reload: jest.fn(), stop: jest.fn(), load: jest.fn(), clearCache: jest.fn()}, builds: 0};

import {PreviewWebView, SCROLL_WATCH, SOCKET_COUNTER, parseScrollMessage, parseSocketMessage, type SiteWebHandle} from '../PreviewWebView';
import {siteUrl, viewportScript} from '../../gora/preview';

/* eslint-disable @typescript-eslint/no-explicit-any */
(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const BASE = 'http://p-abcdefghijklmnopqrstuvwxyz.localhost:41234';
const mounted: renderer.ReactTestRenderer[] = [];
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();}); Object.values(mockWeb.ref).forEach(fn => fn.mockReset());});
const handlers = () => ({onState: jest.fn(), onProblem: jest.fn(), onExternal: jest.fn(), onSockets: jest.fn()});
const mount = (extra: Record<string, unknown> = {}, ref?: React.Ref<SiteWebHandle>) => {
  const h = handlers();
  act(() => {mounted.push(renderer.create(<PreviewWebView ref={ref} base={BASE} initialUrl={siteUrl(BASE, 5173, '/')} {...h} {...extra}/>));});
  return h;
};

describe('the native window of «Превью»', () => {
  it('a phone keeps the real device width: no viewport script; the WebView zooms out to fit when the page is wider', () => {
    mount();
    expect(mockWeb.props.scalesPageToFit).toBe(true); expect(mockWeb.props.setBuiltInZoomControls).toBe(false);
    expect(mockWeb.props.injectedJavaScriptBeforeContentLoaded).toBe(SOCKET_COUNTER + SCROLL_WATCH);
  });
  it('an emulated window adds the viewport script of its width after the others', () => {
    mount({viewportWidth: 820});
    expect(mockWeb.props.injectedJavaScriptBeforeContentLoaded).toBe(SOCKET_COUNTER + SCROLL_WATCH + viewportScript(820));
    expect(mockWeb.props.injectedJavaScriptBeforeContentLoaded).toContain('width=820');
  });
  it('is locked down: no file access, no mixed content, no location, one window, third-party cookies off, loopback origin whitelisted by our own check', () => {
    mount();
    expect(mockWeb.props).toMatchObject({javaScriptEnabled: true, domStorageEnabled: true, allowFileAccess: false, allowFileAccessFromFileURLs: false, allowUniversalAccessFromFileURLs: false, geolocationEnabled: false,
      mixedContentMode: 'never', setSupportMultipleWindows: false, thirdPartyCookiesEnabled: false, sharedCookiesEnabled: false, textZoom: 100});
    expect(mockWeb.props.source).toEqual({uri: siteUrl(BASE, 5173, '/')});
    expect(JSON.stringify(mockWeb.props.source)).not.toMatch(/headers|token|Authorization/i);
  });
  it('loads only pages of the proxy; any other address goes to onExternal and is not loaded', () => {
    const h = mount();
    expect(mockWeb.props.onShouldStartLoadWithRequest({url: siteUrl(BASE, 5173, '/pricing')})).toBe(true);
    expect(mockWeb.props.onShouldStartLoadWithRequest({url: siteUrl(BASE, 3000, '/')})).toBe(true);
    expect(mockWeb.props.onShouldStartLoadWithRequest({url: 'about:blank'})).toBe(true);
    for (const url of ['https://example.com/', 'http://evil.example:41234/', 'intent://scan#Intent;end', 'tel:+70000000000', 'http://p5173-zzzzzzzzzzzzzzzzzzzzzzzzzz.localhost:41234/']) expect(mockWeb.props.onShouldStartLoadWithRequest({url})).toBe(false);
    expect(h.onExternal).toHaveBeenCalledTimes(5); expect(h.onExternal).toHaveBeenCalledWith('https://example.com/');
  });
  it('reports 5xx of the page itself and a failed load; a failing image or API call of the site is not the page', () => {
    const h = mount();
    const page = siteUrl(BASE, 5173, '/');
    act(() => mockWeb.props.onLoadStart({nativeEvent: {url: page, canGoBack: false}}));
    expect(h.onProblem).toHaveBeenLastCalledWith(null);
    act(() => mockWeb.props.onHttpError({nativeEvent: {statusCode: 500, url: siteUrl(BASE, 5173, '/api/x')}}));
    expect(h.onProblem).toHaveBeenLastCalledWith(null);
    act(() => mockWeb.props.onHttpError({nativeEvent: {statusCode: 404, url: page}}));
    expect(h.onProblem).toHaveBeenLastCalledWith(null);
    act(() => mockWeb.props.onHttpError({nativeEvent: {statusCode: 502, url: page}}));
    expect(h.onProblem).toHaveBeenLastCalledWith({kind: 'status', status: 502});
    act(() => mockWeb.props.onError());
    expect(h.onProblem).toHaveBeenLastCalledWith({kind: 'unreachable'});
  });
  it('reports the direction the page scrolls in (B05) and only that message', () => {
    const onScroll = jest.fn(); mount({onScroll});
    act(() => mockWeb.props.onMessage({nativeEvent: {data: 'gora:scroll:down'}}));
    act(() => mockWeb.props.onMessage({nativeEvent: {data: 'gora:scroll:up'}}));
    act(() => mockWeb.props.onMessage({nativeEvent: {data: 'gora:scroll:left'}}));
    expect(onScroll.mock.calls).toEqual([['down'], ['up']]);
    expect(parseScrollMessage('gora:scroll:down')).toBe('down'); expect(parseScrollMessage('x')).toBeNull(); expect(parseScrollMessage(1)).toBeNull();
    expect(SCROLL_WATCH).not.toMatch(/token|Authorization/i);
  });
  it('tells the page, whether it can go back and whether it is loading', () => {
    const h = mount();
    act(() => mockWeb.props.onNavigationStateChange({url: siteUrl(BASE, 5173, '/a'), canGoBack: true, loading: true}));
    expect(h.onState).toHaveBeenLastCalledWith({url: siteUrl(BASE, 5173, '/a'), canGoBack: true, loading: true});
    act(() => mockWeb.props.onLoadEnd({nativeEvent: {url: siteUrl(BASE, 5173, '/a'), canGoBack: true}}));
    expect(h.onState).toHaveBeenLastCalledWith({url: siteUrl(BASE, 5173, '/a'), canGoBack: true, loading: false});
  });
  it('counts the page\'s sockets by a script that runs before the page, and reads only its own message', () => {
    const h = mount();
    expect(mockWeb.props.injectedJavaScriptBeforeContentLoaded).toBe(SOCKET_COUNTER + SCROLL_WATCH); expect(SOCKET_COUNTER).toContain('WebSocket'); expect(SOCKET_COUNTER).not.toMatch(/token|Authorization/i);
    act(() => mockWeb.props.onMessage({nativeEvent: {data: 'gora:ws:2'}}));
    expect(h.onSockets).toHaveBeenLastCalledWith(2);
    act(() => mockWeb.props.onMessage({nativeEvent: {data: '{"a":1}'}}));
    expect(h.onSockets).toHaveBeenCalledTimes(1);
    expect(parseSocketMessage('gora:ws:0')).toBe(0); expect(parseSocketMessage('gora:ws:x')).toBeNull(); expect(parseSocketMessage(5)).toBeNull(); expect(parseSocketMessage('gora:ws:' + '9'.repeat(30))).toBeNull();
  });
  it('the handle goes back, reloads, loads a page by a script with the address quoted, clears the cache', () => {
    const ref = React.createRef<SiteWebHandle>();
    mount({}, ref);
    ref.current!.goBack(); ref.current!.reload(); ref.current!.clearCache(); ref.current!.load(siteUrl(BASE, 5173, '/a"b'));
    expect(mockWeb.ref.goBack).toHaveBeenCalled(); expect(mockWeb.ref.reload).toHaveBeenCalled(); expect(mockWeb.ref.clearCache).toHaveBeenCalledWith(true);
    expect(mockWeb.ref.injectJavaScript.mock.calls[0][0]).toBe(`window.location.href=${JSON.stringify(siteUrl(BASE, 5173, '/a"b'))};true;`);
  });
  it('takes a user agent for a tablet or a laptop and none for the phone', () => {
    mount({userAgent: 'Mozilla/5.0 (X11; Linux x86_64)'});
    expect(mockWeb.props.userAgent).toContain('X11');
    mount({userAgent: null});
    expect('userAgent' in mockWeb.props).toBe(false);
  });
});

void mockWindowWeb;
