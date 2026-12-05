import React from 'react';
import {Pressable, StyleSheet, Text} from 'react-native';
import {palette} from '../theme';

/** A text button with a word, 44 dp high, for the trailing end of a row («Остановить»): it takes its own press, not the row's. */
export function PressableText({label, onPress, accessibilityLabel, danger = false, disabled = false}: {label: string; onPress: () => void; accessibilityLabel?: string; danger?: boolean; disabled?: boolean}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{disabled}} disabled={disabled} hitSlop={4} onPress={onPress} style={[s.hit, disabled && {opacity: .45}]}>
    <Text numberOfLines={1} style={[s.text, danger && {color: palette.danger}]}>{label}</Text>
  </Pressable>;
}
const s = StyleSheet.create({
  hit: {minHeight: 44, justifyContent: 'center', paddingHorizontal: 6},
  text: {fontSize: 14, fontWeight: '600', color: palette.accent},
});
