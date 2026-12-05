import React from 'react';
import {ActivityIndicator, Animated, Pressable, StyleSheet, Text} from 'react-native';
import {amount, usePress} from '../motion';
import {palette} from '../theme';

/** The family of the cards that wait for an answer (spec E): radius 18, padding 16, gap 12, `surfaceAlt` with a hairline, no top rule. */
export const cardStyles = StyleSheet.create({
  card: {gap: 12, padding: 16, borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line, backgroundColor: palette.surfaceAlt},
  head: {flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 24},
  title: {flex: 1, fontSize: 16, lineHeight: 22, fontWeight: '600', color: palette.ink},
  caption: {fontSize: 14, lineHeight: 20, color: palette.muted},
  /** a command or a path: darker than the card, mono 13.5/20 (the caller gives `numberOfLines={4}` and `selectable`) */
  mono: {fontFamily: 'monospace', fontSize: 13.5, lineHeight: 20, color: palette.ink, padding: 12, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line, backgroundColor: palette.bg, overflow: 'hidden'},
  link: {alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center'},
  linkText: {fontSize: 14, lineHeight: 20, fontWeight: '600', color: palette.accent},
  /** the row of pills; they share the width and go under each other when it is too narrow */
  pills: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  pillCell: {flexGrow: 1, flexBasis: 132},
  pill: {minHeight: 44, borderRadius: 22, paddingHorizontal: 20, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8},
  pillPrimary: {backgroundColor: palette.accent},
  pillSecondary: {backgroundColor: 'transparent', borderWidth: StyleSheet.hairlineWidth, borderColor: palette.lineStrong},
  pillText: {fontSize: 15, lineHeight: 20, fontWeight: '600', textAlign: 'center', flexShrink: 1},
  disabled: {opacity: .5},
});

/** A pill button of a card: 44 dp, radius 22; primary is `accent` with `onAccent`, secondary a hairline with ink. Fills its cell (`flex 1`). */
export function PillButton({title, variant = 'primary', onPress, disabled = false, loading = false}: {title: string; variant?: 'primary' | 'secondary'; onPress: () => void; disabled?: boolean; loading?: boolean}) {
  const press = usePress(amount.pressScale), primary = variant === 'primary', ink = primary ? palette.onAccent : palette.ink;
  return React.createElement(Pressable, {accessibilityRole: 'button', accessibilityLabel: title, accessibilityState: {disabled: disabled || loading, busy: loading}, disabled: disabled || loading, onPress, onPressIn: press.onPressIn, onPressOut: press.onPressOut, style: cardStyles.pillCell},
    React.createElement(Animated.View, {style: [cardStyles.pill, primary ? cardStyles.pillPrimary : cardStyles.pillSecondary, (disabled || loading) && cardStyles.disabled, {transform: [{scale: press.scale}]}]},
      loading ? React.createElement(ActivityIndicator, {color: ink, size: 'small'}) : null,
      React.createElement(Text, {numberOfLines: 2, maxFontSizeMultiplier: 1.3, style: [cardStyles.pillText, {color: ink}]}, title)));
}
