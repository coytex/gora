import React, {forwardRef, useCallback, useImperativeHandle, useRef} from 'react';
import {StyleSheet, View} from 'react-native';
import WebViewComponent from 'react-native-webview';
import {isProxyUrl, viewportScript} from '../gora/preview';
import {palette} from '../theme';

/**
 * The window of «Превью»: a real native WebView on the page of a site, reached through the loopback proxy of the app (`base` of
 * `previewProxyOpen`; the page is at the root of `p<port>-<secret>.localhost`). The proxy adds the device authorisation, so the WebView
 * carries no token and no header of ours. Rules of the table in B05:
 *  - another host (or another scheme) is not loaded: `onExternal` gets the address and the pane offers «Открыть в браузере»;
 *  - `target=_blank` and `window.open` open in the same window (no second window);
 *  - `alert` / `confirm` / `prompt` are the system dialogs, a file input is the system picker;
 *  - the camera, the microphone and the location of the page are refused (the proxy also sends a Permissions-Policy that turns them off);
 *  - no file access, no mixed content; cleartext is allowed only for loopback by the network security configuration.
 * The page's open WebSockets are counted by a small script that runs before the page (a Vite HMR socket open: the page updates itself).
 */
export type SiteProblem = {kind: 'unreachable'} | {kind: 'status'; status: number};
export type SiteState = {url: string; canGoBack: boolean; loading: boolean};
export type SiteWebHandle = {goBack: () => void; reload: () => void; load: (url: string) => void; clearCache: () => void; stop: () => void};
export type SiteWebProps = {
  /** the base of the proxy: pages of any site of it are ours */ base: string; /** where the window opens (loaded once; later changes go through `load`) */ initialUrl: string;
  userAgent?: string | null; /** the width of an emulated window: the page is laid out at it by Chromium (see `viewportScript`); omitted = the real screen */ viewportWidth?: number;
  onState: (state: SiteState) => void; onProblem: (problem: SiteProblem | null) => void; onExternal: (url: string) => void; onSockets: (open: number) => void; onScroll?: (direction: 'up' | 'down') => void; onBlocked?: () => void;
};

/** Runs before the page's own scripts: counts the sockets it opens and reports the number. */
export const SOCKET_COUNTER = `(function(){try{var W=window.WebSocket;if(!W)return;var n=0;function post(){try{window.ReactNativeWebView.postMessage('gora:ws:'+n);}catch(e){}}
function P(u,p){var s=p===undefined?new W(u):new W(u,p);n++;post();s.addEventListener('close',function(){n=Math.max(0,n-1);post();});return s;}
P.prototype=W.prototype;['CONNECTING','OPEN','CLOSING','CLOSED'].forEach(function(k){P[k]=W[k];});window.WebSocket=P;}catch(e){}})();true;`;
/** Reports the direction the page is scrolled in (a step of 24 px), so the project can fold its header away while the site reads and bring it back on the way up (B05). */
export const SCROLL_WATCH = `(function(){try{var last=0,dir='';function y(){return window.pageYOffset||document.documentElement.scrollTop||0;}
window.addEventListener('scroll',function(e){var t=e.target,c=(t&&t!==document&&typeof t.scrollTop==='number')?t.scrollTop:y(),d=c-last;if(Math.abs(d)<24&&c>=8)return;var n=(d>0&&c>=8)?'down':'up';last=c;if(n!==dir){dir=n;try{window.ReactNativeWebView.postMessage('gora:scroll:'+n);}catch(x){}}},{passive:true,capture:true});}catch(e){}})();true;`;
export const parseScrollMessage = (data: unknown): 'up' | 'down' | null => data === 'gora:scroll:up' ? 'up' : data === 'gora:scroll:down' ? 'down' : null;
export const parseSocketMessage = (data: unknown): number | null => {
  if (typeof data !== 'string' || data.length > 20) return null;
  const match = /^gora:ws:(\d{1,3})$/.exec(data);
  return match ? Number(match[1]) : null;
};

/** The part of react-native-webview that is used. Its published typings intersect the iOS, Android and Windows props into `never`, so the component is typed here. */
type NativeHandle = {goBack: () => void; reload: () => void; stopLoading: () => void; injectJavaScript: (code: string) => void; clearCache?: (includeDiskFiles: boolean) => void};
type LoadEvent = {nativeEvent: {url: string; canGoBack: boolean; loading?: boolean}};
type NativeProps = {
  ref?: React.Ref<NativeHandle>; style?: object; source: {uri: string}; originWhitelist: string[]; userAgent?: string; onShouldStartLoadWithRequest: (request: {url: string}) => boolean;
  setSupportMultipleWindows: boolean; javaScriptCanOpenWindowsAutomatically: boolean; javaScriptEnabled: boolean; domStorageEnabled: boolean; thirdPartyCookiesEnabled: boolean; sharedCookiesEnabled: boolean;
  cacheEnabled: boolean; allowFileAccess: boolean; allowFileAccessFromFileURLs: boolean; allowUniversalAccessFromFileURLs: boolean; geolocationEnabled: boolean; mixedContentMode: 'never';
  allowsLinkPreview: boolean; scalesPageToFit: boolean; setBuiltInZoomControls: boolean; textZoom: number; webviewDebuggingEnabled: boolean; injectedJavaScriptBeforeContentLoaded: string;
  onMessage: (event: {nativeEvent: {data: string}}) => void; onLoadStart: (event: LoadEvent) => void; onLoadEnd: (event: LoadEvent) => void; onNavigationStateChange: (event: {url: string; canGoBack: boolean; loading: boolean}) => void;
  onHttpError: (event: {nativeEvent: {statusCode: number; url: string}}) => void; onError: () => void;
};
const WebView = WebViewComponent as unknown as React.ComponentType<NativeProps>;

export const PreviewWebView = forwardRef<SiteWebHandle, SiteWebProps>(function PreviewWebView({base, initialUrl, userAgent, viewportWidth, onState, onProblem, onExternal, onSockets, onScroll}, ref) {
  const web = useRef<NativeHandle>(null), current = useRef(initialUrl), failed = useRef(false);
  useImperativeHandle(ref, () => ({
    goBack: () => web.current?.goBack(), reload: () => web.current?.reload(), stop: () => web.current?.stopLoading(),
    load: (url: string) => web.current?.injectJavaScript(`window.location.href=${JSON.stringify(url)};true;`),
    clearCache: () => web.current?.clearCache?.(true),
  }), []);
  const allow = useCallback((request: {url: string}) => {
    if (request.url.startsWith('about:') || isProxyUrl(request.url, base)) return true;
    onExternal(request.url); return false;
  }, [base, onExternal]);
  const message = useCallback((event: {nativeEvent: {data: string}}) => {
    const open = parseSocketMessage(event.nativeEvent.data); if (open !== null) {onSockets(open); return;}
    const way = parseScrollMessage(event.nativeEvent.data); if (way) onScroll?.(way);
  }, [onSockets, onScroll]);
  return <View style={s.fill}>
    <WebView ref={web} style={s.web} source={{uri: initialUrl}} originWhitelist={['*']} {...(userAgent ? {userAgent} : {})}
      onShouldStartLoadWithRequest={allow} setSupportMultipleWindows={false} javaScriptCanOpenWindowsAutomatically
      javaScriptEnabled domStorageEnabled thirdPartyCookiesEnabled={false} sharedCookiesEnabled={false} cacheEnabled
      allowFileAccess={false} allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false} geolocationEnabled={false} mixedContentMode="never"
      allowsLinkPreview={false} scalesPageToFit setBuiltInZoomControls={false} textZoom={100} webviewDebuggingEnabled={__DEV__}
      injectedJavaScriptBeforeContentLoaded={SOCKET_COUNTER + SCROLL_WATCH + (viewportWidth ? viewportScript(viewportWidth) : '')} onMessage={message}
      onLoadStart={event => {failed.current = false; current.current = event.nativeEvent.url; onProblem(null); onState({url: event.nativeEvent.url, canGoBack: event.nativeEvent.canGoBack, loading: true});}}
      onLoadEnd={event => onState({url: event.nativeEvent.url, canGoBack: event.nativeEvent.canGoBack, loading: false})}
      onNavigationStateChange={event => {current.current = event.url; onState({url: event.url, canGoBack: event.canGoBack, loading: event.loading});}}
      onHttpError={event => {
        const {statusCode, url} = event.nativeEvent;
        // only the page itself (a missing image or an API 500 of the site is the site's business)
        if (statusCode >= 500 && url === current.current) {failed.current = true; onProblem({kind: 'status', status: statusCode});}
      }}
      onError={() => {failed.current = true; onProblem({kind: 'unreachable'});}}/>
  </View>;
});
const s = StyleSheet.create({fill: {flex: 1, backgroundColor: palette.sunken}, web: {flex: 1, backgroundColor: 'transparent'}});
