import React, {useEffect, useRef} from 'react';
import {Animated, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions} from 'react-native';
import {amount, spring, useReduceMotion} from '../motion';
import {palette} from '../theme';
import {Icon} from '../ui';
import {moreLabel} from '../gora/conversation';

/**
 * The one strip over the composer for what waits for an answer (A28, A14 п. 5): the first card, and «ещё N» under it when several wait
 * (a tap shows the next). The strip rises from below (`smooth`, 8 dp) when it appears; a long question scrolls inside (max 45% of the screen).
 */
export function CardStrip({id, more, onMore, children, maxHeight}: {id: string; more: number; onMore: () => void; children: React.ReactNode; maxHeight?: number}) {
  const window = useWindowDimensions(), limit = maxHeight ?? Math.round(window.height * 0.45);
  const reduced = useReduceMotion(), rise = useRef(new Animated.Value(reduced ? 0 : 1)).current;
  useEffect(() => {if (reduced) return; rise.setValue(1); spring(rise, 0, 'smooth').start();}, [id, reduced, rise]);
  return <Animated.View style={{opacity: rise.interpolate({inputRange: [0, 1], outputRange: [1, 0]}), transform: [{translateY: rise.interpolate({inputRange: [0, 1], outputRange: [0, amount.rise]})}]}}>
    <ScrollView key={id} style={[s.scroll, {maxHeight: limit}]} contentContainerStyle={s.box} keyboardShouldPersistTaps="handled" nestedScrollEnabled>{children}</ScrollView>
    {more > 0 ? <Pressable accessibilityRole="button" accessibilityLabel={`Показать следующее, ${moreLabel(more)}`} onPress={onMore} style={s.more}><Text style={s.moreText}>{moreLabel(more)}</Text><Icon name="chevron-right" size={16} color={palette.accent}/></Pressable> : null}
  </Animated.View>;
}
/** A card that is no longer valid: one grey line, no buttons (A28 п. 3). */
export function StaleLine({text}: {text: string}) {
  return <View style={s.stale} accessibilityRole="summary" accessibilityLiveRegion="polite"><Icon name="clock" size={18} color={palette.muted}/><Text style={s.staleText}>{text}</Text></View>;
}
const s = StyleSheet.create({
  scroll: {flexGrow: 0},
  box: {paddingHorizontal: 12, paddingBottom: 8},
  more: {flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', minHeight: 44, paddingHorizontal: 20, marginBottom: 4},
  moreText: {fontSize: 14, lineHeight: 20, fontWeight: '600', color: palette.accent},
  stale: {flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingVertical: 8},
  staleText: {flex: 1, fontSize: 14, lineHeight: 20, color: palette.muted},
});
