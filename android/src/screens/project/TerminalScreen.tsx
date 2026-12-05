import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {PixelRatio, Pressable, StyleSheet, Text, View} from 'react-native';
import {Native, bridge, call} from '../../native';
import {useNav} from '../../nav';
import {useKeyboardVisible} from '../../keyboard';
import {isDark, palette} from '../../theme';
import {ActionSheet, Button, Icon, IconButton, LockedNote, NoAccess, ScreenHeader, StateView, ui, useConfirm, useToast} from '../../ui';
import {ConnectionStrip} from '../../components/ConnectionStrip';
import {delayAfterSheet} from '../../components/Sheet';
import {ROLE_WRITE_DENIED} from '../../components/NoAccess';
import {recheckAccess, useDeviceAccess} from '../../gora/device-access';
import {subscribeTo, type SubscribeBridge} from '../../gora/rpc';
import {setSensorOrientation} from '../../gora/orientation';
import {
  COPY_LINES, FONT_STEPS, TERMINAL_TEXT as T, TerminalSession, applyCtrl, createWriteBatcher, fontPx, keyData, parsePageMessage, rememberFontStep, rememberedFontStep, shortPath, terminalTheme,
  type FontStep, type KeyId, type PageMessage, type Problem, type TerminalState,
} from '../../gora/terminal';
import type {ProjectPageProps} from './pages';
import {TerminalView, type TerminalViewHandle} from './TerminalView';
import {TerminalKeys} from './TerminalKeys';

const COPY_CHARS = 400000;
const HINT_W = 112;

/**
 * B23 «Терминал»: the page of the project folder's shell (keyboard over the whole screen). The screen is a thin shell around `TerminalSession`
 * (gora/terminal.ts): it hands the session to the page of xterm.js, keeps the sticky Ctrl, the menu and the floating «Копировать». The shell lives on
 * the server: leaving the page only detaches, coming back attaches to the same session and redraws it from the saved history.
 */
export function TerminalScreen({projectId, path}: ProjectPageProps) {
  const nav = useNav(), toast = useToast(), confirm = useConfirm(), access = useDeviceAccess(), keyboard = useKeyboardVisible();
  const [forcedRead, setForcedRead] = useState(false);
  const canRead = access.canRead('terminal'), canWrite = access.canWrite('terminal') && !forcedRead;
  const writeRef = useRef(canWrite); writeRef.current = canWrite;
  const [state, setState] = useState<TerminalState>({phase: 'connecting', asReader: false});
  const [ctrl, setCtrl] = useState(false), ctrlRef = useRef(false);
  const [step, setStep] = useState<FontStep['id']>(rememberedFontStep());
  const [menu, setMenu] = useState(false), [fontMenu, setFontMenu] = useState(false);
  const [selection, setSelection] = useState<{text: string; x: number; y: number} | null>(null);
  const [area, setArea] = useState({w: 0, h: 0});
  const view = useRef<TerminalViewHandle>(null), session = useRef<TerminalSession | null>(null), ready = useRef(false);
  const appCursor = useRef(false), size = useRef({cols: 80, rows: 24}), dumps = useRef(new Map<number, (text: string) => void>()), dumpId = useRef(0), lastNoLink = useRef(0);
  const theme = useMemo(() => terminalTheme(isDark, palette), []);
  const fontScale = PixelRatio.getFontScale();
  const stepRef = useRef(step); stepRef.current = step;

  const noLink = useCallback(() => {
    const now = Date.now();
    if (now - lastNoLink.current < 2500) return;
    lastNoLink.current = now; toast.show(T.noLink, 'error');
  }, [toast]);
  const problem = useCallback((kind: Problem) => {
    if (kind === 'offline') noLink(); else if (kind === 'denied') setForcedRead(true); else toast.show('Не удалось отправить', 'error');
  }, [noLink, toast]);

  // The session: one per project and mode (a refusal turns the page into a read-only one).
  useEffect(() => {
    if (!canRead) return;
    setState({phase: 'connecting', asReader: !writeRef.current});
    const batcher = createWriteBatcher((data, end) => view.current?.send({t: 'write', data, end}));
    const next = new TerminalSession({
      projectId, path, canWrite: () => writeRef.current, cols: size.current.cols, rows: size.current.rows, onState: setState, onProblem: problem,
      deps: {
        call: (procedure, input, mutation) => call(procedure, input, mutation),
        subscribe: (procedure, input, handlers) => subscribeTo(bridge as unknown as SubscribeBridge, procedure, input, {onData: handlers.onData, onClosed: handlers.onClosed}),
      },
      sink: {reset: () => {batcher.clear(); view.current?.send({t: 'reset'});}, write: (data, end) => batcher.push(data, end)},
    });
    session.current = next;
    if (ready.current) void next.start();
    return () => {batcher.clear(); next.dispose(); if (session.current === next) session.current = null;};
  }, [projectId, path, canRead, forcedRead]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {if (state.phase === 'denied' && !state.asReader && canRead) setForcedRead(true);}, [state.phase, state.asReader, canRead]);

  // Rotation is allowed on this page only: landscape keeps more lines above the keyboard.
  useEffect(() => {setSensorOrientation(true); return () => setSensorOrientation(false);}, []);
  useEffect(() => {if (ready.current) view.current?.send({t: 'readonly', value: !canWrite});}, [canWrite]);
  useEffect(() => {if (ready.current) view.current?.send({t: 'font', size: fontPx(step, fontScale)});}, [step, fontScale]);

  const setCtrlOn = (value: boolean) => {ctrlRef.current = value; setCtrl(value);};
  const send = useCallback((data: string) => {
    let out = data;
    if (ctrlRef.current) {out = applyCtrl(out); setCtrlOn(false);}
    const result = session.current?.write(out);
    if (result === 'offline') noLink();
  }, [noLink]);

  const onPage = useCallback((raw: string) => {
    const message: PageMessage | null = parsePageMessage(raw);
    if (!message) return;
    switch (message.t) {
      case 'hello': view.current?.send({t: 'init', theme, fontSize: fontPx(stepRef.current, fontScale), readOnly: !writeRef.current, scrollback: COPY_LINES}); break;
      case 'ready':
        size.current = {cols: message.cols, rows: message.rows};
        ready.current = true;
        session.current?.resize(message.cols, message.rows);
        void session.current?.start();
        break;
      case 'resize': size.current = {cols: message.cols, rows: message.rows}; session.current?.resize(message.cols, message.rows); break;
      case 'input': send(message.data); break;
      case 'written': session.current?.confirmed(message.end); break;
      case 'mode': appCursor.current = message.appCursor; break;
      case 'selection': setSelection(message.text ? {text: message.text, x: message.x ?? 0, y: message.y ?? 0} : null); break;
      case 'dump': dumps.current.get(message.id)?.(message.text); break;
      case 'haptic': Native.haptic('longPress'); break;
    }
  }, [send, theme, fontScale]);

  const onKey = (id: KeyId) => {
    if (id === 'ctrl') {setCtrlOn(!ctrlRef.current); return;}
    setCtrlOn(false);
    const result = session.current?.write(keyData(id, appCursor.current));
    if (result === 'offline') noLink();
  };
  const copySelection = () => {
    if (!selection) return;
    void Native.copyText(selection.text); toast.show(T.copiedSelection, 'info');
    view.current?.send({t: 'deselect'}); setSelection(null);
  };

  const readDump = () => new Promise<string>((resolve, reject) => {
    const id = ++dumpId.current;
    const timer = setTimeout(() => {dumps.current.delete(id); reject(new Error('timeout'));}, 4000);
    dumps.current.set(id, text => {clearTimeout(timer); dumps.current.delete(id); resolve(text);});
    view.current?.send({t: 'dump', id, lines: COPY_LINES});
  });
  const copyAll = async () => {
    try {
      const text = await readDump();
      if (!text.trim()) {toast.show(T.emptyOutput, 'info'); return;}
      await Native.copyText(text.length > COPY_CHARS ? text.slice(text.length - COPY_CHARS) : text);
      toast.show(T.copied, 'info');
    } catch {toast.show('Не удалось скопировать', 'error');}
  };
  const paste = async () => {
    if (state.phase !== 'live') {if (state.phase === 'offline' || state.phase === 'connecting') noLink(); return;}
    try {
      const text = await bridge.readClipboardText();
      if (!text) {toast.show(T.clipboardEmpty, 'info'); return;}
      setCtrlOn(false);
      view.current?.send({t: 'paste', text});
    } catch {toast.show('Не удалось вставить', 'error');}
  };
  const run = async (action: Promise<Problem | 'ok'> | undefined) => {
    const result = await action;
    if (result && result !== 'ok') problem(result);
  };
  const askKill = () => confirm.ask({title: T.killTitle, text: T.killText, confirm: T.kill, danger: true, onConfirm: () => void run(session.current?.kill())});
  const later = (open: () => void) => {const wait = delayAfterSheet(); if (wait > 0) setTimeout(open, wait); else open();};

  const locked = !canWrite, live = state.phase === 'live' || state.phase === 'offline';
  const denied = locked ? {detail: ROLE_WRITE_DENIED} : {};
  const currentFont = FONT_STEPS.find(item => item.id === step)!;
  const menuActions = [
    {label: T.interrupt, icon: 'stop' as const, disabled: locked, ...(locked ? denied : {}), onPress: () => {Native.haptic('confirm'); void run(session.current?.interrupt());}},
    {label: T.paste, icon: 'clipboard' as const, disabled: locked, ...(locked ? denied : {}), onPress: () => void paste()},
    {label: T.copyAll, icon: 'copy' as const, onPress: () => void copyAll()},
    {label: T.clear, icon: 'eraser' as const, disabled: locked, ...(locked ? denied : {}), onPress: () => {view.current?.send({t: 'clear'}); void run(session.current?.clearScrollback());}},
    {label: T.end, icon: 'power' as const, danger: true, disabled: locked || state.phase === 'ended', ...(locked ? denied : {}), onPress: askKill},
    {label: T.fontSize, icon: 'type' as const, detail: currentFont.label, onPress: () => later(() => setFontMenu(true))},
  ];
  const fontActions = FONT_STEPS.map(item => ({label: item.label, detail: `${item.sp} sp`, selected: item.id === step, onPress: () => {rememberFontStep(item.id); setStep(item.id);}}));

  const header = <ScreenHeader title={T.title} subtitle={shortPath(path)} back={nav.pop} action={<IconButton name="more" label="Меню терминала" onPress={() => setMenu(true)}/>}/>;
  if (!canRead || (state.phase === 'denied' && state.asReader)) return <View style={ui.screen}><ScreenHeader title={T.title} subtitle={shortPath(path)} back={nav.pop}/><NoAccess area="terminal" section={T.title} onBack={nav.pop} onRecheck={async () => {await recheckAccess();}}/></View>;

  const cover = (node: React.ReactNode) => <View style={s.cover}>{node}</View>;
  let overlay: React.ReactNode = null;
  if (state.phase === 'connecting') overlay = cover(<Text accessibilityLiveRegion="polite" style={s.connecting}>{T.connecting}</Text>);
  else if (state.phase === 'none') overlay = cover(<StateView icon="terminal" title={T.none} detail={T.noneDetail}/>);
  else if (state.phase === 'error') overlay = cover(<StateView icon="alert" title={T.failed} action={<Button title={T.retry} icon="refresh" variant="secondary" onPress={() => void session.current?.retry()}/>}/>);
  else if (state.phase === 'old') overlay = cover(<StateView icon="info" title={T.tooOld} detail={T.tooOldDetail}/>);

  const hintLeft = selection ? Math.max(8, Math.min(area.w - HINT_W - 8, selection.x - HINT_W / 2)) : 0;
  const hintTop = selection ? (selection.y < 56 ? selection.y + 28 : selection.y - 52) : 0;
  return <View style={ui.screen}>
    {header}
    <ConnectionStrip/>
    <View style={s.body} onLayout={event => setArea({w: event.nativeEvent.layout.width, h: event.nativeEvent.layout.height})}>
      <TerminalView ref={view} onMessage={onPage}/>
      {overlay}
      {selection && live ? <Pressable accessibilityRole="button" accessibilityLabel={T.copy} onPress={copySelection} style={[s.hint, {left: hintLeft, top: hintTop}]}>
        <Icon name="copy" size={16} color={palette.inverse}/><Text style={s.hintText}>{T.copy}</Text>
      </Pressable> : null}
    </View>
    {state.phase === 'ended' ? <View accessibilityLiveRegion="polite" style={s.ended}>
      <Text style={s.endedText}>{T.ended}</Text>
      {canWrite ? <Button title={T.restart} size="sm" variant="secondary" onPress={() => void session.current?.restart()}/> : null}
    </View> : null}
    {locked ? <View style={s.locked}><LockedNote text={T.readOnly}/>{live ? <Text style={s.newOnly}>{T.newOnly}</Text> : null}</View> : null}
    <TerminalKeys ctrl={ctrl} disabled={locked} keyboard={keyboard} onKey={onKey}/>
    <ActionSheet visible={menu} onClose={() => setMenu(false)} title={T.title} subtitle={shortPath(path)} actions={menuActions}/>
    <ActionSheet visible={fontMenu} onClose={() => setFontMenu(false)} title={T.fontSize} actions={fontActions}/>
    {confirm.sheet}
  </View>;
}

const s = StyleSheet.create({
  body: {flex: 1, backgroundColor: palette.bg},
  cover: {position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, backgroundColor: palette.bg, alignItems: 'center', justifyContent: 'center'},
  connecting: {fontSize: 15, color: palette.muted},
  hint: {position: 'absolute', width: HINT_W, minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 12, backgroundColor: palette.toast},
  hintText: {fontSize: 15, fontWeight: '600', color: palette.toastInk},
  ended: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 52, paddingHorizontal: 16, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  endedText: {flex: 1, fontSize: 15, color: palette.ink},
  locked: {borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  newOnly: {fontSize: 13, lineHeight: 17, color: palette.muted, paddingHorizontal: 16, paddingBottom: 8},
});
