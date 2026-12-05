import React, {useEffect, useRef} from 'react';
import {Animated, Pressable, StyleSheet} from 'react-native';
import {Icon} from '../icons';
import {spring} from '../motion';
import {palette} from '../theme';
import {useReduceMotion} from './Skeleton';

/**
 * The check circle of a habit or a step (ОП-2, D13): an empty ring, an ink disc with a tick when done. A tap on the way to «done» pops the
 * circle once with the shared `pop` spring and the tick settles in with `snap`; Reduce motion draws the state at once. The hit area is
 * 44 dp wide even for a 28 dp circle. Colour never carries the meaning: the tick does.
 */
export function CheckCircle({done, size = 30, disabled = false, label, onPress}: {done: boolean; size?: number; disabled?: boolean; label: string; onPress: () => void}) {
  const reduced = useReduceMotion(), scale = useRef(new Animated.Value(1)).current, mark = useRef(new Animated.Value(done ? 1 : 0)).current;
  useEffect(() => {
    if (reduced) {mark.setValue(done ? 1 : 0); return;}
    spring(mark, done ? 1 : 0, 'snap').start();
  }, [done, reduced, mark]);
  const press = () => {
    if (!reduced && !done) Animated.sequence([spring(scale, 1.2, 'pop'), spring(scale, 1, 'snap')]).start();
    onPress();
  };
  return <Pressable accessibilityRole="checkbox" accessibilityState={{checked: done, disabled}} accessibilityLabel={label} disabled={disabled} hitSlop={8} onPress={press} style={s.hit}>
    <Animated.View style={[s.ring, {width: size, height: size, borderRadius: size / 2}, done && s.on, disabled && {opacity: .45}, {transform: [{scale}]}]}>
      <Animated.View style={{opacity: mark, transform: [{scale: mark.interpolate({inputRange: [0, 1], outputRange: [.6, 1]})}]}}><Icon name="check" size={Math.round(size * .55)} color={palette.bg} strokeWidth={2.4}/></Animated.View>
    </Animated.View>
  </Pressable>;
}
const s = StyleSheet.create({
  hit: {width: 44, height: 48, alignItems: 'center', justifyContent: 'center'},
  ring: {borderWidth: 1.5, borderColor: palette.lineStrong, alignItems: 'center', justifyContent: 'center'},
  on: {backgroundColor: palette.ink, borderColor: palette.ink},
});
