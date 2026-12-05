import React, {useEffect, useRef} from 'react';
import {Animated, Pressable, StyleSheet, Text, View} from 'react-native';
import {Icon} from '../../icons';
import {amount, ease, isReduced, spring, tween} from '../../motion';
import {Roll} from '../../components/Roll';
import {LockedNote, ROLE_WRITE_DENIED} from '../../components/NoAccess';
import {useBottomInset} from '../../components/Sheet';
import {setBarLift} from '../../gora/bar-hide';
import {palette} from '../../theme';
import {Button} from '../../ui-base';

/** Width of the place a checkbox takes in a row of the selection mode. */
export const CHECK_SLOT = 44;

/** The round checkbox of the selection mode: the fill arrives with `snap`, the tick pops in (§5.1, §5.8). */
export function SelectBox({selected}: {selected: boolean}) {
  const fill = useRef(new Animated.Value(selected ? 1 : 0)).current, tick = useRef(new Animated.Value(selected ? 1 : 0)).current;
  useEffect(() => {
    const moves = [spring(fill, selected ? 1 : 0, 'snap', {kind: 'opacity'}), spring(tick, selected ? 1 : 0, selected ? 'pop' : 'snap')];
    moves.forEach(move => move.start());
    return () => moves.forEach(move => move.stop());
  }, [selected, fill, tick]);
  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={s.box}>
    <Animated.View style={[StyleSheet.absoluteFill, s.boxFill, {opacity: fill}]}/>
    <Animated.View style={{opacity: tick, transform: [{scale: tick.interpolate({inputRange: [0, 1], outputRange: [.5, 1]})}]}}><Icon name="check" size={14} color={palette.onAccent} strokeWidth={2.8}/></Animated.View>
  </View>;
}

/** The place for a checkbox: it opens (`smooth`) for every row at once when the mode starts, so rows do not jump one by one. */
export function CheckSlot({open, children}: {open: boolean; children?: React.ReactNode}) {
  const width = useRef(new Animated.Value(open ? CHECK_SLOT : 0)).current, fade = useRef(new Animated.Value(open ? 1 : 0)).current;
  useEffect(() => {
    const moves = [spring(width, open ? CHECK_SLOT : 0, 'smooth', {native: false}), tween(fade, open ? 1 : 0, 'fade', {kind: 'opacity'})];
    moves.forEach(move => move.start());
    return () => moves.forEach(move => move.stop());
  }, [open, width, fade]);
  // The width is animated on the JS driver and the opacity on the native one: two values may not share one view.
  return <Animated.View pointerEvents="none" style={[s.slot, {width}]}><Animated.View style={{opacity: fade}}>{children}</Animated.View></Animated.View>;
}

/**
 * A row whose order is frozen shows what changed in place: a quiet `accentSoft` flash that fades over 600 ms when `signature`
 * changes (not on the first render, and not under Reduce motion).
 */
export function ChangeFlash({signature, children}: {signature: string; children: React.ReactNode}) {
  const flash = useRef(new Animated.Value(0)).current, last = useRef(signature);
  useEffect(() => {
    if (last.current === signature) return;
    last.current = signature;
    if (isReduced()) return;
    flash.setValue(1);
    const out = Animated.timing(flash, {toValue: 0, duration: amount.flashMs, easing: ease.standard, useNativeDriver: true});
    out.start();
    return () => out.stop();
  }, [signature, flash]);
  return <View>
    {children}
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, {backgroundColor: palette.accentSoft, opacity: flash}]}/>
  </View>;
}

/** The header of the selection mode: «Отмена», «Выбрано N» (the number rolls), «Все». */
export function SelectionHeader({count, onCancel, onAll, allLabel = 'Все'}: {count: number; onCancel: () => void; onAll: () => void; allLabel?: string}) {
  return <View style={s.bar}>
    <Pressable accessibilityRole="button" accessibilityLabel="Отмена" hitSlop={6} onPress={onCancel} style={s.barButton}><Text style={s.barText}>Отмена</Text></Pressable>
    <View accessible accessibilityLabel={`Выбрано ${count}`} accessibilityLiveRegion="polite" style={s.barTitle}><Text style={s.barCount}>Выбрано </Text><Roll value={count} style={s.barCount}/></View>
    <Pressable accessibilityRole="button" accessibilityLabel={allLabel} hitSlop={6} onPress={onAll} style={s.barButton}><Text style={s.barText}>{allLabel}</Text></Pressable>
  </View>;
}

export type PanelButton = {id: string; title: string; icon?: React.ComponentProps<typeof Button>['icon']; variant?: React.ComponentProps<typeof Button>['variant']; disabled?: boolean; loading?: boolean; onPress: () => void};
/**
 * The bottom panel of the selection mode (A12): buttons with words over a hairline, coming up with `smooth`. Buttons that do not fit
 * in a row wrap into the next one (large font). `locked`: the role may not write, the panel says so with the one formula and the lock.
 */
export function SelectionPanel({buttons, locked = false}: {buttons: PanelButton[]; locked?: boolean}) {
  const rise = useRef(new Animated.Value(0)).current, inset = useBottomInset();
  useEffect(() => {const move = spring(rise, 1, 'smooth'); move.start(); return () => move.stop();}, [rise]);
  useEffect(() => () => setBarLift(0), []);
  return <Animated.View onLayout={event => setBarLift(event.nativeEvent.layout.height)} style={[s.panel, {paddingBottom: 12 + inset, opacity: rise, transform: [{translateY: rise.interpolate({inputRange: [0, 1], outputRange: [24, 0]})}]}]}>
    {locked && !buttons.length ? <LockedNote text={ROLE_WRITE_DENIED}/> : null}
    <View style={s.buttons}>{buttons.map(button => <View key={button.id} style={s.buttonCell}><Button title={button.title} icon={button.icon} variant={button.variant ?? 'secondary'} disabled={button.disabled} loading={button.loading} onPress={button.onPress}/></View>)}</View>
  </Animated.View>;
}

const s = StyleSheet.create({
  box: {width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, borderColor: palette.lineStrong, alignItems: 'center', justifyContent: 'center', overflow: 'hidden'},
  boxFill: {backgroundColor: palette.accent},
  slot: {overflow: 'hidden', alignItems: 'flex-start', justifyContent: 'center', paddingLeft: 16},
  bar: {flexDirection: 'row', alignItems: 'center', minHeight: 64, paddingHorizontal: 8, backgroundColor: palette.bg},
  barButton: {minHeight: 44, minWidth: 64, paddingHorizontal: 8, justifyContent: 'center'},
  barText: {fontSize: 16, fontWeight: '600', color: palette.accent},
  barTitle: {flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center'},
  barCount: {fontSize: 17, lineHeight: 22, fontWeight: '600', color: palette.ink},
  panel: {gap: 10, paddingHorizontal: 16, paddingTop: 12, backgroundColor: palette.bg, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  buttons: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  buttonCell: {flexGrow: 1, flexBasis: 128},
});
