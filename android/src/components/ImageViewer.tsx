import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {ActivityIndicator, Animated, BackHandler, Image, Linking, Modal, PanResponder, Pressable, StatusBar, StyleSheet, Text, View, useWindowDimensions} from 'react-native';
import {palette} from '../theme';
import {Icon} from '../ui';
import {files} from '../gora/files';
import {errorCode, failureText} from '../native';
import {isOfflineProblem} from '../gora/reconnect';
import {imageActions, type ImageNote} from '../gora/image-actions';
import {spring, tween} from '../motion';

const TOP = (StatusBar.currentHeight || 24) + 64;

/** The chat's pictures in order (A24): the viewer pages through them with a swipe and loads each one itself. */
export type ViewerGallery = {pages: Array<{id: string; name: string; path: string}>; start: number; load: (id: string) => Promise<{uri: string; width: number; height: number}>};
type PageState = {uri: string; width: number; height: number} | {error: string; offline: boolean} | null;
export const PAGE_FAILED = 'Не удалось загрузить картинку', PAGE_OFFLINE = 'Нет связи';
export const counterText = (index: number, total: number) => `${index + 1} из ${total}`;

/** Full-screen image (CRM FileViewer chrome, image kind only): pinch, double-tap, pan, swipe down to close; with a `gallery` also a swipe sideways between the chat's pictures and «2 из 5». */
export function ImageViewer({uri, name, onClose, width, height, path, gallery}: {uri?: string; name: string; onClose: () => void; width?: number; height?: number; path?: string; gallery?: ViewerGallery}) {
  const [index, setIndex] = useState(() => gallery ? Math.max(0, Math.min(gallery.pages.length - 1, gallery.start)) : 0);
  const [pageStates, setPageStates] = useState<Record<string, PageState>>({}), [attempt, setAttempt] = useState(0);
  const page = gallery?.pages[index];
  useEffect(() => {
    if (!gallery || !page || pageStates[page.id]) return;
    let alive = true;
    gallery.load(page.id).then(value => {if (alive) setPageStates(previous => ({...previous, [page.id]: value}));})
      .catch(failure => {if (alive) setPageStates(previous => ({...previous, [page.id]: {error: isOfflineProblem(errorCode(failure)) ? PAGE_OFFLINE : PAGE_FAILED, offline: isOfflineProblem(errorCode(failure))}}));});
    return () => {alive = false;};
  }, [gallery, page?.id, attempt]); // eslint-disable-line react-hooks/exhaustive-deps
  const retry = () => {if (page) {setPageStates(previous => ({...previous, [page.id]: null})); setAttempt(value => value + 1);}};
  const step = (direction: 1 | -1) => {if (gallery) setIndex(value => Math.max(0, Math.min(gallery.pages.length - 1, value + direction)));};
  const state = page ? pageStates[page.id] ?? null : null;
  const shownUri = gallery ? (state && 'uri' in state ? state.uri : undefined) : uri;
  const shownName = page?.name ?? name, shownPath = page?.path ?? path;
  const known = state && 'uri' in state ? {w: state.width, h: state.height} : width && height ? {w: width, h: height} : undefined;
  return <Viewer uri={shownUri} name={shownName} path={shownPath} known={gallery ? known : width && height ? {w: width, h: height} : undefined} onClose={onClose}
    counter={gallery && gallery.pages.length > 1 ? counterText(index, gallery.pages.length) : undefined} onSwipe={gallery && gallery.pages.length > 1 ? step : undefined}
    problem={state && 'error' in state ? state : null} loading={!!gallery && !state} onRetry={retry} pageKey={page?.id ?? 'single'}/>;
}

function Viewer({uri, name, onClose, path, known, counter, onSwipe, problem, loading, onRetry, pageKey}: {uri?: string; name: string; onClose: () => void; path?: string; known?: {w: number; h: number}; counter?: string; onSwipe?: (direction: 1 | -1) => void;
  problem: {error: string; offline: boolean} | null; loading: boolean; onRetry: () => void; pageKey: string}) {
  const enter = useRef(new Animated.Value(0)).current, drag = useRef(new Animated.Value(0)).current;
  const [chrome, setChrome] = useState(true);
  const closing = useRef(false);
  // A24: «Поделиться» (system share) and «Сохранить» (gallery, album «Gora») at the bottom; the answer is a line in the viewer itself, because
  // a toast would hide behind this full-screen window. A picture without a drive path (a before/after snapshot) has neither.
  const [note, setNote] = useState<ImageNote | null>(null), [busy, setBusy] = useState(false);
  const actions = imageActions({path, canSave: files.canSaveToGallery()});
  const run = async (kind: 'share' | 'save') => {
    if (!path || busy) return;
    setBusy(true); setNote(kind === 'save' ? {text: 'Сохраняем…', tone: 'info'} : null);
    try {
      if (kind === 'share') await files.share([path]); else {await files.saveToGallery(path); setNote({text: 'Сохранено в галерею, альбом «Gora»', tone: 'ok'});}
    } catch (failure) {setNote(noteFor(failure));}
    setBusy(false);
  };
  useEffect(() => {tween(enter, 1, 'reveal').start();}, [enter]);
  const close = useCallback(() => {
    if (closing.current) return; closing.current = true;
    tween(enter, 0, 'sheetExit').start(() => onClose());
  }, [enter, onClose]);
  useEffect(() => {const sub = BackHandler.addEventListener('hardwareBackPress', () => {close(); return true;}); return () => sub.remove();}, [close]);
  const translateY = Animated.add(enter.interpolate({inputRange: [0, 1], outputRange: [40, 0]}), drag);
  const backdrop = drag.interpolate({inputRange: [-300, 0, 300], outputRange: [.3, 1, .3], extrapolate: 'clamp'});
  return <Modal visible transparent animationType="none" statusBarTranslucent onRequestClose={close}>
    <StatusBar barStyle="light-content"/>
    <Animated.View style={[StyleSheet.absoluteFill, {backgroundColor: '#000000', opacity: Animated.multiply(enter, backdrop)}]}/>
    <Animated.View style={[v.fill, {opacity: enter, transform: [{translateY}]}]}>
      <View style={v.stage}>
        {uri ? <ZoomImage key={pageKey} uri={uri} known={known} drag={drag} onDismiss={close} onTap={() => setChrome(value => !value)} onSwipe={onSwipe}/>
          : <PageStatus problem={problem} loading={loading} onRetry={onRetry} onTap={() => setChrome(value => !value)} onSwipe={onSwipe}/>}
      </View>
      {chrome && <View style={[v.bar, v.barDark]}>
        <Pressable accessibilityRole="button" accessibilityLabel="Закрыть" hitSlop={8} onPress={close} style={v.barButton}><Icon name="arrow-left" size={22} color="#FFFFFF"/></Pressable>
        <View style={{flex: 1, minWidth: 0}}><Text numberOfLines={1} style={[v.barTitle, {color: '#FFFFFF'}]}>{name}</Text></View>
        {counter ? <Text accessibilityLiveRegion="polite" style={v.counter}>{counter}</Text> : null}
      </View>}
      {chrome && actions.length ? <View style={[v.actions, v.barDark]}>
        {note ? <View style={v.note}><Text accessibilityLiveRegion="polite" style={[v.noteText, note.tone === 'error' && {color: '#FF8A80'}]}>{note.text}</Text>
          {note.settings ? <Pressable accessibilityRole="button" hitSlop={8} onPress={() => void Linking.openSettings()} style={v.noteLink}><Text style={v.noteLinkText}>Настройки</Text></Pressable> : null}</View> : null}
        <View style={v.actionRow}>{actions.map(action => <Pressable key={action.kind} accessibilityRole="button" accessibilityLabel={action.label} disabled={busy} onPress={() => void run(action.kind)}
          style={({pressed}) => [v.action, (pressed || busy) && {opacity: .6}]}><Icon name={action.kind === 'share' ? 'share' : 'download'} size={20} color="#FFFFFF"/><Text numberOfLines={1} style={v.actionText}>{action.label}</Text></Pressable>)}</View>
      </View> : null}
    </Animated.View>
  </Modal>;
}

/** A page that has no picture yet: the spinner, or «Не удалось загрузить картинку» / «Нет связи» with «Повторить». */
function PageStatus({problem, loading, onRetry, onTap, onSwipe}: {problem: {error: string; offline: boolean} | null; loading: boolean; onRetry: () => void; onTap: () => void; onSwipe?: (direction: 1 | -1) => void}) {
  const start = useRef(0);
  return <View style={v.center} onStartShouldSetResponder={() => true} onResponderGrant={event => {start.current = event.nativeEvent.pageX;}}
    onResponderRelease={event => {const dx = event.nativeEvent.pageX - start.current; if (onSwipe && Math.abs(dx) > 60) onSwipe(dx < 0 ? 1 : -1); else if (Math.abs(dx) < 6) onTap();}}>
    {problem ? <View style={v.failure}>
      <Text accessibilityLiveRegion="polite" style={[v.noteText, {fontSize: 15}]}>{problem.error}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Повторить" hitSlop={8} onPress={onRetry} style={v.retry}><Icon name="refresh" size={18} color="#FFFFFF"/><Text style={v.actionText}>Повторить</Text></Pressable>
    </View> : loading ? <ActivityIndicator color="#FFFFFF"/> : null}
  </View>;
}

const noteFor = (failure: unknown): ImageNote => {
  const text = failureText(failure);
  return /GALLERY_DENIED/u.test(String((failure as {code?: string; message?: string})?.code ?? (failure as Error)?.message ?? failure)) ? {text: 'Нет доступа к галерее', tone: 'error', settings: true} : {text, tone: 'error'};
};

/* ─────────────────────────── Image: pinch, double-tap, pan, swipe to close ─────────────────────────── */
type Touch = {pageX: number; pageY: number};
const distance = (a: Touch, b: Touch) => Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY);
export function ZoomImage({uri, known, drag, onDismiss, onTap, onSwipe}: {uri: string; known?: {w: number; h: number}; drag?: Animated.Value; onDismiss?: () => void; onTap?: () => void; onSwipe?: (direction: 1 | -1) => void}) {
  const swipeRef = useRef(onSwipe); swipeRef.current = onSwipe;
  const window = useWindowDimensions();
  const [size, setSize] = useState<{w: number; h: number} | null>(known ?? null);
  // Data URIs from the native loader come with their size; probing them with getSize is unreliable on Android.
  useEffect(() => {if (!known) Image.getSize(uri, (w, h) => setSize({w, h}), () => setSize({w: 4, h: 3}));}, [uri, known]);
  const fit = useMemo(() => {
    if (!size) return null;
    const scale = Math.min(window.width / size.w, window.height / size.h);
    return {w: size.w * scale, h: size.h * scale};
  }, [size, window.width, window.height]);
  const scale = useRef(new Animated.Value(1)).current, tx = useRef(new Animated.Value(0)).current, ty = useRef(new Animated.Value(0)).current;
  const local = useRef(new Animated.Value(0)).current, dismiss = drag || local;
  const st = useRef({scale: 1, x: 0, y: 0, pinch: 0, base: 1, bx: 0, by: 0, lastTap: 0, moved: false, mode: '' as '' | 'pinch' | 'pan' | 'dismiss' | 'swipe'}).current;
  const fitRef = useRef(fit); fitRef.current = fit;
  const clamp = (x: number, y: number, k: number) => {
    const f = fitRef.current; if (!f) return {x: 0, y: 0};
    const mx = Math.max(0, (f.w * k - window.width) / 2), my = Math.max(0, (f.h * k - window.height) / 2);
    return {x: Math.max(-mx, Math.min(mx, x)), y: Math.max(-my, Math.min(my, y))};
  };
  const animateTo = (k: number, x: number, y: number) => {
    st.scale = k; st.x = x; st.y = y;
    Animated.parallel([scale, tx, ty].map((value, index) => spring(value, [k, x, y][index], 'smooth'))).start();
  };
  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: event => {
      st.moved = false; st.mode = ''; st.bx = st.x; st.by = st.y; st.base = st.scale;
      const touches = event.nativeEvent.touches as unknown as Touch[];
      if (touches.length >= 2) {st.mode = 'pinch'; st.pinch = distance(touches[0], touches[1]);}
    },
    onPanResponderMove: (event, g) => {
      const touches = event.nativeEvent.touches as unknown as Touch[];
      if (Math.abs(g.dx) > 4 || Math.abs(g.dy) > 4) st.moved = true;
      if (touches.length >= 2) {
        if (st.mode !== 'pinch') {st.mode = 'pinch'; st.pinch = distance(touches[0], touches[1]); st.base = st.scale; st.bx = st.x; st.by = st.y;}
        const k = Math.max(.8, Math.min(6, st.base * distance(touches[0], touches[1]) / Math.max(1, st.pinch)));
        st.scale = k; scale.setValue(k);
        const c = clamp(st.bx * k / st.base, st.by * k / st.base, k); st.x = c.x; st.y = c.y; tx.setValue(c.x); ty.setValue(c.y);
        return;
      }
      if (st.mode === 'pinch') return;
      if (st.scale > 1.01) {st.mode = 'pan'; const c = clamp(st.bx + g.dx, st.by + g.dy, st.scale); st.x = c.x; st.y = c.y; tx.setValue(c.x); ty.setValue(c.y);}
      else if (onDismiss && Math.abs(g.dy) > Math.abs(g.dx)) {st.mode = 'dismiss'; dismiss.setValue(g.dy);}
      else if (swipeRef.current && Math.abs(g.dx) > 8) st.mode = 'swipe';
    },
    onPanResponderRelease: (event, g) => {
      if (st.mode === 'dismiss') {
        if (Math.abs(g.dy) > 120 || Math.abs(g.vy) > 1.1) onDismiss?.();
        else spring(dismiss, 0, 'release').start();
        return;
      }
      if (st.mode === 'pinch' || st.mode === 'pan') {if (st.scale < 1) animateTo(1, 0, 0); else {const c = clamp(st.x, st.y, st.scale); animateTo(st.scale, c.x, c.y);} return;}
      if (st.mode === 'swipe') {if (Math.abs(g.dx) > 60 || Math.abs(g.vx) > .7) swipeRef.current?.(g.dx < 0 ? 1 : -1); return;}
      if (st.moved) return;
      const now = Date.now();
      if (now - st.lastTap < 280) {
        st.lastTap = 0;
        if (st.scale > 1.05) animateTo(1, 0, 0);
        else {
          // Zoom towards the tapped point.
          const k = 2.6, px = event.nativeEvent.pageX - window.width / 2, py = event.nativeEvent.pageY - window.height / 2;
          const c = clamp(-px * (k - 1), -py * (k - 1), k); animateTo(k, c.x, c.y);
        }
      } else {st.lastTap = now; setTimeout(() => {if (st.lastTap === now) onTap?.();}, 290);}
    },
  }), [window.width, window.height, onDismiss, onTap]); // eslint-disable-line react-hooks/exhaustive-deps
  return <View style={v.center} {...responder.panHandlers}>
    {fit ? <Animated.Image source={{uri}} style={{width: fit.w, height: fit.h, transform: [{translateX: tx}, {translateY: ty}, {scale}]}} resizeMode="contain"/> : <ActivityIndicator color="#FFFFFF"/>}
  </View>;
}

const v = StyleSheet.create({
  fill: {flex: 1},
  stage: {flex: 1},
  center: {flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12},
  bar: {position: 'absolute', left: 0, right: 0, top: 0, flexDirection: 'row', alignItems: 'center', gap: 4, paddingTop: (StatusBar.currentHeight || 24) + 4, paddingBottom: 8, paddingHorizontal: 4},
  barDark: {backgroundColor: 'rgba(0,0,0,.55)'},
  barLight: {backgroundColor: palette.bg, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.line},
  actions: {position: 'absolute', left: 0, right: 0, bottom: 0, paddingTop: 8, paddingBottom: 16, paddingHorizontal: 8},
  actionRow: {flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 4},
  action: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 48, minWidth: 140, paddingHorizontal: 16, flexGrow: 1, flexBasis: 140},
  actionText: {color: '#FFFFFF', fontSize: 15, fontWeight: '600', flexShrink: 1},
  note: {flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 12, paddingBottom: 6},
  noteText: {color: '#FFFFFF', fontSize: 13.5, lineHeight: 19, textAlign: 'center'},
  noteLink: {minHeight: 44, justifyContent: 'center'},
  noteLinkText: {color: '#8FA6FF', fontSize: 13.5, fontWeight: '600'},
  counter: {color: '#FFFFFF', fontSize: 14, fontWeight: '600', paddingHorizontal: 12},
  retry: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 48, minWidth: 140, paddingHorizontal: 16},
  barButton: {width: 48, height: 48, alignItems: 'center', justifyContent: 'center'},
  barTitle: {fontSize: 16, fontWeight: '600'},
  barMeta: {fontSize: 12.5, marginTop: 1},
  failure: {alignItems: 'center', gap: 12, maxWidth: 320},
  failureIcon: {width: 60, height: 60, borderRadius: 30, backgroundColor: palette.dangerSoft, alignItems: 'center', justifyContent: 'center'},
  failureText: {fontSize: 14, lineHeight: 20, color: palette.muted, textAlign: 'center'},
  floating: {position: 'absolute', bottom: 28, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, height: 40, borderRadius: 20, backgroundColor: 'rgba(40,40,40,.92)'},
  floatingText: {color: '#FFFFFF', fontSize: 14, fontWeight: '600'},
  page: {backgroundColor: '#FFFFFF', marginBottom: 12, alignItems: 'center', justifyContent: 'center', borderRadius: 2},
  pageCounter: {position: 'absolute', bottom: 24, alignSelf: 'center', paddingHorizontal: 12, height: 28, borderRadius: 14, justifyContent: 'center', backgroundColor: 'rgba(40,40,40,.88)'},
  pageCounterText: {color: '#FFFFFF', fontSize: 13, fontWeight: '600'},
  play: {backgroundColor: 'rgba(255,255,255,.92)', alignItems: 'center', justifyContent: 'center'},
  triangle: {width: 0, height: 0, borderTopColor: 'transparent', borderBottomColor: 'transparent', borderLeftColor: '#000000'},
  duration: {position: 'absolute', right: 10, bottom: 10, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: 'rgba(0,0,0,.6)'},
  durationText: {color: '#FFFFFF', fontSize: 12, fontWeight: '600'},
  audioArt: {width: 180, height: 180, borderRadius: 36, backgroundColor: '#2B2F36', alignItems: 'center', justifyContent: 'center', marginBottom: 12},
  audioTitle: {fontSize: 18, fontWeight: '600', color: '#FFFFFF', textAlign: 'center', paddingHorizontal: 12},
  audioTrackWrap: {alignSelf: 'stretch', height: 32, justifyContent: 'center', marginHorizontal: 12, marginTop: 8},
  audioTrack: {height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,.22)', overflow: 'hidden'},
  audioFill: {height: 4, backgroundColor: '#FFFFFF'},
  audioKnob: {position: 'absolute', top: 9, width: 14, height: 14, borderRadius: 7, backgroundColor: '#FFFFFF'},
  audioTimes: {alignSelf: 'stretch', flexDirection: 'row', justifyContent: 'space-between', marginHorizontal: 12},
  audioTime: {fontSize: 12, color: 'rgba(255,255,255,.65)', fontVariant: ['tabular-nums']},
  audioButton: {width: 68, height: 68, borderRadius: 34, backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center', marginTop: 8},
  pauseBar: {width: 6, height: 22, borderRadius: 2, backgroundColor: '#000000'},
  sheetTabs: {gap: 6, paddingHorizontal: 12, paddingVertical: 8},
  sheetTab: {height: 32, paddingHorizontal: 14, borderRadius: 16, justifyContent: 'center', backgroundColor: palette.tinted, maxWidth: 200},
  sheetTabOn: {backgroundColor: palette.ink},
  sheetTabText: {fontSize: 13, fontWeight: '500', color: palette.ink}, sheetTabTextOn: {color: palette.inverse},
  row: {flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.line, backgroundColor: palette.surface},
  rowAlt: {backgroundColor: palette.bg},
  headRow: {backgroundColor: palette.tinted},
  cell: {paddingHorizontal: 8, paddingVertical: 7, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: palette.line, justifyContent: 'center'},
  rowNumber: {width: 44, alignItems: 'center', backgroundColor: palette.tinted},
  headText: {fontSize: 11.5, fontWeight: '600', color: palette.muted, textAlign: 'center'},
  cellText: {fontSize: 13, lineHeight: 18, color: palette.ink},
  cellStrong: {fontWeight: '600'},
  doc: {paddingTop: TOP + 8, paddingBottom: 48, paddingHorizontal: 20, gap: 10},
  docP: {fontSize: 15.5, lineHeight: 24, color: palette.ink},
  docTitle: {fontSize: 26, lineHeight: 32, fontWeight: '700', letterSpacing: -.4, marginBottom: 4},
  docH1: {fontSize: 22, lineHeight: 28, fontWeight: '700', marginTop: 10},
  docH2: {fontSize: 19, lineHeight: 25, fontWeight: '700', marginTop: 8},
  docH3: {fontSize: 16.5, lineHeight: 23, fontWeight: '700', marginTop: 6},
  docTable: {borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line, borderRadius: 8, overflow: 'hidden'},
  code: {fontFamily: 'monospace', fontSize: 12.5, lineHeight: 19, color: palette.ink},
  emptyDoc: {fontSize: 14, lineHeight: 20, color: palette.muted, textAlign: 'center', paddingVertical: 12},
  otherIcon: {width: 84, height: 100, borderRadius: 14, backgroundColor: palette.accentSoft, alignItems: 'center', justifyContent: 'flex-end', paddingBottom: 18, marginBottom: 8},
  otherExt: {fontSize: 15, fontWeight: '800', color: palette.accent},
});
