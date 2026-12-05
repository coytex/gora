import React, {forwardRef, useImperativeHandle, useRef} from 'react';
import {StyleSheet} from 'react-native';
import {WebView as NativeWebView, type WebViewProps} from 'react-native-webview';
import {palette} from '../../theme';

/** The page of the terminal: assets/terminal (xterm.js, bundled, no network), spoken to in JSON. The browser preview has its own `TerminalView.web.tsx` with the same props. */
export type TerminalViewHandle = {send: (message: Record<string, unknown>) => void};
export type TerminalViewProps = {onMessage: (raw: string) => void};
type Handle = {injectJavaScript: (script: string) => void};
/** The package types its ref as a class that is not exported; this is the part used. */
const WebView = NativeWebView as unknown as React.ComponentType<WebViewProps & {ref?: React.Ref<Handle>}>;
export const TERMINAL_PAGE = 'file:///android_asset/terminal/index.html';

export const TerminalView = forwardRef<TerminalViewHandle, TerminalViewProps>(function TerminalView({onMessage}, ref) {
  const web = useRef<Handle>(null);
  useImperativeHandle(ref, () => ({send: message => web.current?.injectJavaScript(`window.gora&&window.gora.recv(${JSON.stringify(message)});true;`)}), []);
  return <WebView ref={web} source={{uri: TERMINAL_PAGE}} originWhitelist={['file://*']} style={s.web} containerStyle={s.web}
    javaScriptEnabled domStorageEnabled={false} allowFileAccess allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false} setSupportMultipleWindows={false} mixedContentMode="never"
    textZoom={100} scrollEnabled={false} overScrollMode="never" bounces={false} androidLayerType="hardware" hideKeyboardAccessoryView keyboardDisplayRequiresUserAction={false}
    webviewDebuggingEnabled={__DEV__} onShouldStartLoadWithRequest={request => request.url.startsWith('file:///android_asset/terminal/')}
    onMessage={event => onMessage(event.nativeEvent.data)} accessibilityLabel="Экран терминала"/>;
});
const s = StyleSheet.create({web: {flex: 1, backgroundColor: palette.bg}});
