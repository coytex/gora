import React, {useEffect, useRef} from 'react';
import {Animated, StyleSheet, Text, View} from 'react-native';
import {Icon} from '../../ui';
import {isReduced, spring} from '../../motion';
import {amount} from '../../motion-tokens';
import {palette} from '../../theme';

/** A check that pops once (the shared `pop` spring) and a line of words: the end of a sign-in, an install, an update. */
export function PopCheck({text}: {text: string}) {
  const scale = useRef(new Animated.Value(isReduced() ? 1 : .6)).current;
  useEffect(() => {if (!isReduced()) spring(scale, 1, 'pop').start();}, [scale]);
  return <View accessibilityRole="text" accessibilityLiveRegion="polite" accessibilityLabel={text} style={st.done}>
    <Animated.View style={[st.disc, {transform: [{scale}]}]}><Icon name="check" size={28} color="#FFFFFF" strokeWidth={2.4}/></Animated.View>
    <Text style={st.doneText}>{text}</Text>
  </View>;
}

/** The horizontal `shake` keyframes of a wrong code; `count` goes up each time the code is refused. */
export function useShake(count: number): Animated.Value {
  const x = useRef(new Animated.Value(0)).current, seen = useRef(count);
  useEffect(() => {
    if (count === seen.current) return;
    seen.current = count;
    if (isReduced()) return;
    Animated.sequence(amount.shake.map(value => Animated.timing(x, {toValue: value, duration: 50, useNativeDriver: true}))).start();
  }, [count, x]);
  return x;
}

/** A line in the monospace the page uses for commands and fingerprints: wraps by symbols, never cut, selectable. */
export const Mono = ({children, size = 14, strong}: {children: React.ReactNode; size?: number; strong?: boolean}) => <Text selectable style={[st.mono, {fontSize: size, lineHeight: size + 6}, strong && st.strong]}>{children}</Text>;
export const RedLine = ({text}: {text: string}) => <Text accessibilityRole="alert" style={st.red}>{text}</Text>;
export const Muted = ({text}: {text: string}) => <Text style={st.muted}>{text}</Text>;

const st = StyleSheet.create({
  done: {alignItems: 'center', gap: 12, paddingVertical: 24},
  disc: {width: 56, height: 56, borderRadius: 28, backgroundColor: palette.accent, alignItems: 'center', justifyContent: 'center'},
  doneText: {fontSize: 18, lineHeight: 24, fontWeight: '600', color: palette.ink, textAlign: 'center'},
  mono: {fontFamily: 'monospace', color: palette.ink}, strong: {fontWeight: '600', letterSpacing: 1},
  red: {fontSize: 14, lineHeight: 19, color: palette.danger},
  muted: {fontSize: 13, lineHeight: 18, color: palette.muted},
});
