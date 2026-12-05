import React, {forwardRef, useEffect, useImperativeHandle, useRef, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {PreviewWebView, type SiteProblem, type SiteState, type SiteWebHandle} from '../../components/PreviewWebView';
import {Button, Skeleton} from '../../ui-base';
import {Icon} from '../../icons';
import {siteUrl, windowOf, type WindowSize} from '../../gora/preview';
import {palette} from '../../theme';

export type {SiteWebHandle, SiteState, SiteProblem};
export const NOT_RESPONDING = (port: number) => `Сайт не отвечает на :${port}`;
export const RETRY_MS = 5000;

/**
 * One window of a site (B05, B10): the WebView filling the pane (the phone is the real screen; a tablet and a laptop are the same WebView with
 * the page laid out at the emulated width by Chromium through a viewport meta, never scaled by React Native), a skeleton until the first page, and over it the line «Сайт не
 * отвечает на :5173» with «Повторить» and «Журнал» when the page answers 5xx or not at all (it retries by itself every 5 s). A new size, port
 * or proxy secret builds the WebView again at the page the window is on; nothing else reloads it.
 */
export const PreviewWindow = forwardRef<SiteWebHandle, {
  base: string; port: number; path: string; size: WindowSize; landscape: boolean; onState: (state: SiteState) => void; onExternal: (url: string) => void;
  onSockets: (open: number) => void; onLog?: () => void; onScroll?: (direction: 'up' | 'down') => void;
}>(function PreviewWindow({base, port, path, size, landscape, onState, onExternal, onSockets, onLog, onScroll}, ref) {
  const web = useRef<SiteWebHandle>(null), latest = useRef(path);
  latest.current = path;
  useImperativeHandle(ref, () => ({
    goBack: () => web.current?.goBack(), reload: () => web.current?.reload(), stop: () => web.current?.stop(),
    load: url => web.current?.load(url), clearCache: () => web.current?.clearCache(),
  }), []);
  const [problem, setProblem] = useState<SiteProblem | null>(null), [loaded, setLoaded] = useState(false);
  const win = windowOf(size, landscape);
  const identity = `${base}|${port}|${size}|${landscape}`;
  const first = useRef(identity), startUrl = useRef(siteUrl(base, port, path));
  // a new size, port or secret: the window is built again, so «loaded» and the problem start over (set while rendering, before the new WebView reports)
  if (first.current !== identity) {first.current = identity; startUrl.current = siteUrl(base, port, latest.current); setLoaded(false); setProblem(null);}
  useEffect(() => {
    if (!problem) return;
    const timer = setInterval(() => web.current?.reload(), RETRY_MS);
    return () => clearInterval(timer);
  }, [problem]);
  const web$ = <PreviewWebView key={identity} ref={web} base={base} initialUrl={startUrl.current} userAgent={win.userAgent} viewportWidth={win.emulated ? win.width : undefined}
    onState={state => {if (!state.loading) setLoaded(true); onState(state);}} onProblem={setProblem} onExternal={onExternal} onSockets={onSockets} onScroll={onScroll}/>;
  return <View style={s.room}>
    {web$}
    {!loaded && !problem ? <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={s.skeleton}><Skeleton height={64} count={4}/></View> : null}
    {problem ? <View accessibilityLiveRegion="polite" style={s.problem}>
      <Icon name="alert" size={28} color={palette.muted} strokeWidth={1.7}/>
      <Text style={s.title}>{NOT_RESPONDING(port)}</Text>
      <Text style={s.detail}>{problem.kind === 'status' ? 'Сайт запущен, но страница не открывается. Проверю снова через несколько секунд.' : 'Страница не загрузилась. Проверю снова через несколько секунд.'}</Text>
      <View style={s.actions}>
        <Button title="Повторить" icon="refresh" variant="secondary" onPress={() => web.current?.reload()}/>
        {onLog ? <Button title="Журнал" variant="ghost" onPress={onLog}/> : null}
      </View>
    </View> : null}
  </View>;
});

const s = StyleSheet.create({
  room: {flex: 1, backgroundColor: palette.sunken, overflow: 'hidden'},
  skeleton: {...StyleSheet.absoluteFill, backgroundColor: palette.sunken, padding: 16},
  problem: {...StyleSheet.absoluteFill, backgroundColor: palette.bg, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24},
  title: {fontSize: 17, lineHeight: 22, fontWeight: '600', color: palette.ink, textAlign: 'center'},
  detail: {fontSize: 14, lineHeight: 19, color: palette.muted, textAlign: 'center'},
  actions: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'center', marginTop: 6},
});
