import React, {useEffect, useMemo, useState} from 'react';
import {ActivityIndicator, Modal, Pressable, ScrollView, StatusBar, StyleSheet, Text, View} from 'react-native';
import {artifactDocument, artifactKindOf, artifactTitle, kindLabel} from '../gora/artifacts';
import type {AssetInfo} from '../gora/assets';
import {failureText, bridge} from '../native';
import {isDark, palette} from '../theme';
import {Icon} from '../ui';
import {AiMarkdown} from './AiMarkdown';

/** The part of react-native-webview that is used (its published typings intersect the platforms' props into `never`). */
type NavRequest = {url: string};
type NativeProps = {
  style?: object; source: {html: string; baseUrl: string}; originWhitelist: string[]; onShouldStartLoadWithRequest: (request: NavRequest) => boolean;
  setSupportMultipleWindows: boolean; javaScriptCanOpenWindowsAutomatically: boolean; javaScriptEnabled: boolean; domStorageEnabled: boolean; thirdPartyCookiesEnabled: boolean; sharedCookiesEnabled: boolean;
  cacheEnabled: boolean; allowFileAccess: boolean; allowFileAccessFromFileURLs: boolean; allowUniversalAccessFromFileURLs: boolean; geolocationEnabled: boolean; mixedContentMode: 'never';
  allowsLinkPreview: boolean; webviewDebuggingEnabled: boolean; allowsInlineMediaPlayback: boolean; mediaPlaybackRequiresUserAction: boolean;
};
/** Loaded when an artifact is first opened, not when the chat screen is: the native module is only needed here (and the screens' import graph stays as it was). */
let webView: React.ComponentType<NativeProps> | null = null;
const loadWebView = () => webView ??= (require('react-native-webview') as {default: unknown}).default as React.ComponentType<NativeProps>; // eslint-disable-line @typescript-eslint/no-require-imports

/** The page is the document itself: the first load is `about:blank` (the base of `source.html`); every other navigation (a link, a redirect, a form) is refused. */
export const allowArtifactLoad = (request: NavRequest) => request.url === 'about:blank';
/**
 * The same rules as the desktop sandbox (`sandbox="allow-scripts"`, no same-origin): scripts run, in an opaque `about:blank` page with no
 * cookies, no storage, no files, no location, no second window, no navigation, and the page's CSP (`<meta>`) lets it load libraries only from
 * cdnjs, jsDelivr and unpkg. The app injects nothing into it and listens to nothing it posts.
 */
export const ARTIFACT_WEB_PROPS = {
  originWhitelist: ['about:*'], setSupportMultipleWindows: false, javaScriptCanOpenWindowsAutomatically: false, javaScriptEnabled: true, domStorageEnabled: false,
  thirdPartyCookiesEnabled: false, sharedCookiesEnabled: false, cacheEnabled: true, allowFileAccess: false, allowFileAccessFromFileURLs: false, allowUniversalAccessFromFileURLs: false,
  geolocationEnabled: false, mixedContentMode: 'never' as const, allowsLinkPreview: false, webviewDebuggingEnabled: false, allowsInlineMediaPlayback: true, mediaPlaybackRequiresUserAction: true,
};
export const ARTIFACT_TOO_BIG = 'Телефон получил страницу не целиком, а обрезанную запускать нельзя. Откройте её на компьютере или сохраните файл.';

type Loaded = {state: 'loading'} | {state: 'error'; message: string} | {state: 'ready'; text: string; cut: boolean};

/** The text of a version, read once. */
function useArtifactText(id: string, attempt: number): Loaded {
  const [loaded, setLoaded] = useState<Loaded>({state: 'loading'});
  useEffect(() => {
    let alive = true; setLoaded({state: 'loading'});
    bridge.readArtifactText(id).then(read => {if (alive) setLoaded({state: 'ready', text: read.text, cut: read.cut});}, failure => {if (alive) setLoaded({state: 'error', message: failureText(failure)});});
    return () => {alive = false;};
  }, [id, attempt]);
  return loaded;
}

/**
 * A published artifact opened full screen: the page runs in a sandboxed WebView (html, svg, mermaid), Markdown goes through the app's own renderer.
 * «Исходник» shows the text; Сохранить and Поделиться hand over the file.
 */
export function ArtifactViewer({info, onClose, onSave, onShare}: {info: AssetInfo; onClose: () => void; onSave: () => void; onShare: () => void}) {
  const kind = artifactKindOf(info) ?? 'html';
  const [attempt, setAttempt] = useState(0), [source, setSource] = useState(false);
  const loaded = useArtifactText(info.id, attempt);
  const whole = loaded.state === 'ready' && !loaded.cut;
  const html = useMemo(() => loaded.state === 'ready' && whole && kind !== 'markdown' ? artifactDocument(kind, loaded.text, isDark) : null, [loaded, whole, kind]);
  const title = artifactTitle(info.name);
  let body: React.ReactNode;
  if (loaded.state === 'loading') body = <View style={s.center}><ActivityIndicator color={palette.accent}/></View>;
  else if (loaded.state === 'error') body = <View style={s.center}><Text style={s.notice}>{loaded.message}</Text><Pressable accessibilityRole="button" accessibilityLabel="Повторить" onPress={() => setAttempt(value => value + 1)} style={s.retry}><Text style={s.retryText}>Повторить</Text></Pressable></View>;
  else if (source) body = <ScrollView contentContainerStyle={s.pad}><Text selectable style={s.mono}>{loaded.text}</Text></ScrollView>;
  else if (kind === 'markdown') body = <ScrollView contentContainerStyle={s.pad}><AiMarkdown text={loaded.text}/></ScrollView>;
  else if (!html) body = <View style={s.center}><Text style={s.notice}>{ARTIFACT_TOO_BIG}</Text></View>;
  else { const WebView = loadWebView(); body = <WebView key={html.length} style={s.web} source={{html, baseUrl: 'about:blank'}} onShouldStartLoadWithRequest={allowArtifactLoad} {...ARTIFACT_WEB_PROPS}/>; }
  return <Modal visible animationType="slide" statusBarTranslucent onRequestClose={onClose}>
    <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'}/>
    <View style={s.fill} accessibilityViewIsModal>
      <View style={s.bar}>
        <Pressable accessibilityRole="button" accessibilityLabel="Закрыть" hitSlop={8} onPress={onClose} style={s.button}><Icon name="arrow-left" size={22} color={palette.ink}/></Pressable>
        <View style={s.titleBox}><Text numberOfLines={1} style={s.title}>{title}</Text><Text numberOfLines={1} style={s.kind}>{kindLabel(kind)}</Text></View>
        <Pressable accessibilityRole="button" accessibilityLabel="Исходник" accessibilityState={{selected: source}} hitSlop={6} onPress={() => setSource(value => !value)} style={[s.button, source && s.on]}><Icon name="file-text" size={20} color={source ? palette.accentInk : palette.ink}/></Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={`Сохранить ${info.name}`} hitSlop={6} onPress={onSave} style={s.button}><Icon name="download" size={20} color={palette.ink}/></Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={`Поделиться ${info.name}`} hitSlop={6} onPress={onShare} style={s.button}><Icon name="share" size={20} color={palette.ink}/></Pressable>
      </View>
      <View style={s.fill}>{body}</View>
    </View>
  </Modal>;
}

const s = StyleSheet.create({
  fill: {flex: 1, backgroundColor: palette.bg},
  bar: {flexDirection: 'row', alignItems: 'center', gap: 2, paddingTop: (StatusBar.currentHeight || 24) + 4, paddingBottom: 6, paddingHorizontal: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.line, backgroundColor: palette.bg},
  button: {width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center'},
  on: {backgroundColor: palette.accentSoft},
  titleBox: {flex: 1, minWidth: 0, paddingHorizontal: 4},
  title: {fontSize: 16, fontWeight: '600', color: palette.ink},
  kind: {fontSize: 12, color: palette.muted},
  web: {flex: 1, backgroundColor: palette.bg},
  center: {flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12},
  notice: {fontSize: 14.5, lineHeight: 21, color: palette.muted, textAlign: 'center'},
  retry: {minHeight: 44, justifyContent: 'center', paddingHorizontal: 16},
  retryText: {fontSize: 14.5, fontWeight: '600', color: palette.accent},
  pad: {padding: 16},
  mono: {fontFamily: 'monospace', fontSize: 12.5, lineHeight: 18, color: palette.ink},
});
