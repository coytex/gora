import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Animated, Dimensions, KeyboardAvoidingView, Modal, NativeEventEmitter, NativeModules, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, View, type LayoutChangeEvent} from 'react-native';
import {amount, isReduced, spring, tween, useReduceMotion} from '../motion';
import {palette, radius, shadow, space, type} from '../theme';
import {useBackLayer} from '../gora/back';
import {Button, Icon, IconButton, ListItem, type IconName} from '../ui-base';

/**
 * Height of the system navigation bar in dp (GoraNative constants + `insetsChanged`). Modal windows are edge-to-edge on
 * Android 15+, so a sheet must keep its last buttons above the bar itself (2.0.0-beta.3).
 */
export function useBottomInset() {
  const native = NativeModules.GoraNative as {insetsNow?: () => string; getConstants?: () => {insets?: {bottom?: number}}; insets?: {bottom?: number}} | undefined;
  const read = () => {
    try {const live = native?.insetsNow ? (JSON.parse(native.insetsNow()) as {bottom?: number}).bottom : undefined; if (live) return live;} catch {/* older native */}
    try {return native?.getConstants?.().insets?.bottom ?? native?.insets?.bottom ?? 0;} catch {return 0;}
  };
  const [inset, setInset] = useState(read);
  useEffect(() => {
    if (!native) return;
    const sub = new NativeEventEmitter(native as never).addListener('insetsChanged', raw => {try {const value = (typeof raw === 'string' ? JSON.parse(raw) : raw) as {bottom?: number}; setInset(value.bottom ?? 0);} catch {/* ignore */}});
    return () => sub.remove();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return inset;
}
/** Fixed-height sheets take this share of the window. */
export const FIXED_SHEET_SHARE = 0.78;
/** The sheet's exit is 160 ms, so a Modal opened right after one waits this long (it was 280 for the old 220 ms exit). */
export const MODAL_CLOSE_MS = 240;
/** The height the last sheet measured: the next one rises over that distance. */
let lastHeight = 0;
/** When an ActionSheet row was last pressed: a sheet opened right after it waits for the menu's Modal to leave (Android). */
let sheetClosedAt = 0;
export const delayAfterSheet = (now = Date.now()) => Math.max(0, MODAL_CLOSE_MS - (now - sheetClosedAt));
export const markSheetClosed = (now = Date.now()) => {sheetClosedAt = now;};

/**
 * The one bottom sheet (§5.5). It rises with the clamped `smooth` spring from its measured height, the dim layer follows the
 * progress, and it leaves in 160 ms. A short drag returns with `release`; past 110 dp (or a fling) it closes with the finger's
 * speed; pulled up it gives a little (`dragElastic`). The title and the body fade in and rise 6 dp once the sheet is up. Under
 * Reduce motion the sheet does not travel: it fades.
 *
 * `fixedHeight`: a browser-like sheet (long lists that change under the finger) keeps one height instead of growing and shrinking.
 * The height is absolute (a share of the window measured when the sheet opens), so the keyboard never resizes it; on Android the
 * keyboard-avoiding view does nothing for such a sheet. `header` stays above the scrolling body (a search field must not scroll away).
 */
export function Sheet({visible, onClose, title, subtitle, action, children, header, footer, scroll = true, fixedHeight = false}: {visible: boolean; onClose: () => void; title?: string; subtitle?: string; /** One word at the right of the title («Скрыть завершённые»). */ action?: {label: string; onPress: () => void}; children: React.ReactNode; header?: React.ReactNode; footer?: React.ReactNode; scroll?: boolean; fixedHeight?: boolean}) {
  const window = Dimensions.get('window').height || 800;
  const offset = useRef(new Animated.Value(window)).current, fade = useRef(new Animated.Value(0)).current, content = useRef(new Animated.Value(0)).current;
  const bottom = useBottomInset(), reducedNow = useReduceMotion();
  const fixed = useRef(0), wasVisible = useRef(false), measured = useRef(lastHeight || Math.round(window * .5));
  if (visible && !wasVisible.current) fixed.current = Math.round(window * FIXED_SHEET_SHARE);
  wasVisible.current = visible;
  const [shown, setShown] = useState(visible);
  const closeRef = useRef(onClose); closeRef.current = onClose;
  // The same Back order on every platform: an open sheet is closed before anything under it (Android's Modal does this too).
  useBackLayer('sheet', () => {closeRef.current(); return true;}, visible);
  const visibleRef = useRef(visible); visibleRef.current = visible;

  const enter = useCallback(() => {
    if (isReduced()) {offset.setValue(0); tween(fade, 1, 'fade', {kind: 'opacity'}).start(); tween(content, 1, 'fade', {kind: 'opacity'}).start(); return;}
    offset.setValue(measured.current);
    spring(offset, 0, 'smooth').start();
    tween(content, 1, 'fade', {delay: 60}).start();
  }, [offset, fade, content]);
  useEffect(() => {
    if (visible) {
      // It rises from the height measured the last time (any sheet's; half the window before the first one): the distance is real, not a guess of 800.
      setShown(true); content.setValue(0); fade.setValue(0);
      enter();
      return;
    }
    if (shown) {
      const leave = isReduced() ? tween(fade, 0, 'sheetExit', {kind: 'opacity'}) : tween(offset, measured.current, 'sheetExit');
      leave.start(() => {if (!visibleRef.current) setShown(false);});
    }
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  const onLayout = (event: LayoutChangeEvent) => {
    measured.current = lastHeight = Math.max(1, Math.round(event.nativeEvent.layout.height));
  };
  // Drag the handle/header down to dismiss; the sheet follows the finger and returns if released early.
  const drag = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_event, state) => state.dy > 6 && Math.abs(state.dy) > Math.abs(state.dx),
    onPanResponderMove: (_event, state) => offset.setValue(state.dy >= 0 ? state.dy : Math.max(-24, state.dy * amount.dragElastic)),
    onPanResponderRelease: (_event, state) => {
      if (state.dy > 110 || state.vy > .8) closeRef.current();
      else spring(offset, 0, 'release').start();
    },
    onPanResponderTerminate: () => spring(offset, 0, 'release').start(),
  }), [offset]);
  if (!shown) return null;
  const dim = reducedNow ? fade : offset.interpolate({inputRange: [0, Math.max(1, measured.current / 2)], outputRange: [1, 0], extrapolate: 'clamp'});
  const rise = content.interpolate({inputRange: [0, 1], outputRange: [amount.riseSmall, 0]});
  return <Modal visible transparent animationType="none" statusBarTranslucent onRequestClose={onClose}>
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : fixedHeight ? undefined : 'height'} style={st.root}>
      <Animated.View style={[StyleSheet.absoluteFill, {backgroundColor: palette.overlay, opacity: dim}]}><Pressable accessibilityLabel="Закрыть" style={st.fill} onPress={onClose}/></Animated.View>
      <Animated.View accessibilityViewIsModal onLayout={onLayout} style={[st.sheet, fixedHeight && {height: fixed.current}, {paddingBottom: space.md + bottom}, reducedNow ? {opacity: fade} : {transform: [{translateY: offset}]}]}>
        <View {...drag.panHandlers}>
          <View style={st.handle}/>
          {(title || subtitle) && <Animated.View style={[st.header, {opacity: content, transform: [{translateY: rise}]}]}><View style={st.grow}>{!!title && <Text style={st.title}>{title}</Text>}{!!subtitle && <Text style={st.subtitle}>{subtitle}</Text>}</View>{action ? <Pressable accessibilityRole="button" accessibilityLabel={action.label} hitSlop={8} onPress={action.onPress} style={st.headerAction}><Text style={st.headerActionText}>{action.label}</Text></Pressable> : null}<IconButton name="close" label="Закрыть" size={32} variant="surface" onPress={onClose}/></Animated.View>}
        </View>
        {header ? <View style={st.headerSlot}>{header}</View> : null}
        <Animated.View style={[fixedHeight ? st.grow : st.shrink, {opacity: content, transform: [{translateY: rise}]}]}>
          {scroll ? <ScrollView style={fixedHeight ? st.grow : st.scroll} contentContainerStyle={st.body} keyboardShouldPersistTaps="handled">{children}</ScrollView> : <View style={st.body}>{children}</View>}
        </Animated.View>
        {footer && <View style={st.footer}>{footer}</View>}
      </Animated.View>
    </KeyboardAvoidingView>
  </Modal>;
}

export type SheetAction = {id?: string; label: string; detail?: string; icon?: IconName; danger?: boolean; selected?: boolean; disabled?: boolean; onPress: () => void};
/**
 * Simple action list rendered inside a Sheet. 2.0.0-beta.41: `subtitle` under the title, `detail` under a row, `disabled` rows
 * (greyed, not tappable) and `wrap` for long names (a task's title is shown whole instead of cut with «…»).
 */
export function ActionSheet({visible, onClose, title, subtitle, wrap, actions}: {visible: boolean; onClose: () => void; title?: string; subtitle?: string; wrap?: boolean; actions: SheetAction[]}) {
  return <Sheet visible={visible} onClose={onClose} title={title} subtitle={subtitle}>
    <View style={st.group}>{actions.map((action, index) => <View key={action.id ?? index} style={action.disabled ? {opacity: .45} : undefined}>{index > 0 && <View style={st.divider}/>}
      <ListItem title={action.label} detail={action.detail} lines={wrap ? 0 : 1} danger={action.danger} leading={action.icon ? <Icon name={action.icon} color={action.danger ? palette.danger : palette.text} size={20}/> : undefined} trailing={action.selected ? <Icon name="check" color={palette.accent} size={20}/> : <View/>} onPress={action.disabled ? undefined : () => {markSheetClosed(); onClose(); action.onPress();}}/>
    </View>)}</View>
  </Sheet>;
}

/** 2.0.0-beta.41 one confirmation for every destructive action: a sheet like the rest of the app (not the system dialog). */
export type ConfirmRequest = {title: string; text?: string; confirm: string; danger?: boolean; onConfirm: () => void};
export function ConfirmSheet({request, onClose}: {request: ConfirmRequest | null; onClose: () => void}) {
  const last = useRef<ConfirmRequest | null>(null);
  if (request) last.current = request;
  const shown = request ?? last.current;
  return <Sheet visible={!!request} onClose={onClose} title={shown?.title ?? ''} subtitle={shown?.text}
    footer={<View style={st.confirmRow}>
      <View style={st.grow}><Button title="Отмена" variant="secondary" size="lg" onPress={onClose}/></View>
      <View style={st.grow}><Button title={shown?.confirm ?? 'Да'} variant={shown?.danger ? 'danger' : 'primary'} size="lg" onPress={() => {const run = shown?.onConfirm; onClose(); run?.();}}/></View>
    </View>}><View/></Sheet>;
}
export function useConfirm() {
  const [request, setRequest] = useState<ConfirmRequest | null>(null);
  const close = useCallback(() => setRequest(null), []);
  // Asked from a menu row: the menu's Modal is still animating out, a second Modal opened in the same tick can be swallowed on Android.
  const ask = useCallback((next: ConfirmRequest) => {
    const wait = delayAfterSheet();
    if (wait > 0) setTimeout(() => setRequest(next), wait); else setRequest(next);
  }, []);
  return {ask, sheet: <ConfirmSheet request={request} onClose={close}/>};
}

const st = StyleSheet.create({
  fill: {flex: 1}, grow: {flex: 1, minWidth: 0}, shrink: {flexShrink: 1},
  root: {flex: 1, justifyContent: 'flex-end'},
  sheet: {backgroundColor: palette.surface, borderTopLeftRadius: radius.xxl, borderTopRightRadius: radius.xxl, maxHeight: '92%', paddingBottom: space.md, ...shadow.raised},
  handle: {alignSelf: 'center', width: 40, height: 5, borderRadius: 3, backgroundColor: palette.lineStrong, marginTop: 10, marginBottom: 4},
  header: {flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingTop: 4, paddingBottom: 4},
  title: {...type.title, color: palette.ink}, subtitle: {...type.subhead, color: palette.muted, marginTop: 2},
  headerAction: {minHeight: 44, justifyContent: 'center', flexShrink: 1}, headerActionText: {fontSize: 13, fontWeight: '600', color: palette.accent},
  headerSlot: {paddingHorizontal: space.lg, paddingTop: space.sm},
  scroll: {flexGrow: 0, flexShrink: 1}, body: {paddingHorizontal: space.lg, paddingTop: space.sm, paddingBottom: space.md, gap: 14},
  footer: {paddingHorizontal: space.lg, paddingTop: space.sm, gap: space.sm},
  confirmRow: {flexDirection: 'row', gap: 10},
  group: {backgroundColor: palette.surface, marginHorizontal: -space.lg},
  divider: {height: StyleSheet.hairlineWidth, backgroundColor: palette.line, marginLeft: 56},
});
