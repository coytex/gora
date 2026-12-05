import React, {useEffect, useRef} from 'react';
import {Animated, Pressable, ScrollView, StyleSheet, Text} from 'react-native';
import {amount, spring, tween} from '../../motion';
import {palette} from '../../theme';
import {KEY_ROW, type KeyDef, type KeyId} from '../../gora/terminal';

/**
 * The row over the keyboard (B23): what a phone keyboard lacks. 44 dp high, a hairline on top, it scrolls sideways. «Ctrl» sticks for one character
 * (its ground snaps to the accent in 120 ms). When the keyboard comes up the row rises with it; without the keyboard it is just there.
 * `disabled` (a phone that may only read) keeps the row visible and dim.
 */
export function TerminalKeys({ctrl, disabled, keyboard, onKey}: {ctrl: boolean; disabled: boolean; keyboard: boolean; onKey: (id: KeyId) => void}) {
  const rise = useRef(new Animated.Value(1)).current, first = useRef(true);
  useEffect(() => {
    if (first.current) {first.current = false; return;}
    if (!keyboard) {rise.setValue(1); return;}
    rise.setValue(0); spring(rise, 1, 'smooth', {kind: 'opacity'}).start();
  }, [keyboard, rise]);
  return <Animated.View style={[s.row, {opacity: rise.interpolate({inputRange: [0, 1], outputRange: [.4, 1]}), transform: [{translateY: rise.interpolate({inputRange: [0, 1], outputRange: [amount.rise, 0]})}]}, disabled && s.dim]}>
    <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false} contentContainerStyle={s.content}>
      {KEY_ROW.map(key => <Key key={key.id} def={key} on={key.id === 'ctrl' && ctrl} disabled={disabled} onPress={() => onKey(key.id)}/>)}
    </ScrollView>
  </Animated.View>;
}

function Key({def, on, disabled, onPress}: {def: KeyDef; on: boolean; disabled: boolean; onPress: () => void}) {
  const ground = useRef(new Animated.Value(on ? 1 : 0)).current;
  useEffect(() => {tween(ground, on ? 1 : 0, 'state', {kind: 'opacity'}).start();}, [on, ground]);
  return <Pressable accessibilityRole="button" accessibilityLabel={def.name} accessibilityState={{disabled, selected: on}} disabled={disabled} focusable={false} onPress={onPress} style={s.key}>
    <Animated.View pointerEvents="none" style={[s.ground, {opacity: ground}]}/>
    <Text allowFontScaling style={[s.label, on && s.labelOn]}>{def.label}</Text>
  </Pressable>;
}

const s = StyleSheet.create({
  row: {minHeight: 44, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line, backgroundColor: palette.bg},
  dim: {opacity: .45},
  content: {paddingHorizontal: 4},
  key: {minWidth: 44, minHeight: 44, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center'},
  ground: {position: 'absolute', left: 5, top: 5, right: 5, bottom: 5, borderRadius: 8, backgroundColor: palette.accentSoft},
  label: {fontSize: 15, fontWeight: '600', color: palette.ink},
  labelOn: {color: palette.accentInk},
});
