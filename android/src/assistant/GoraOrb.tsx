import React, {useEffect, useRef} from 'react';
import {Animated, Easing, StyleSheet, View} from 'react-native';
import {AiVortexView} from '../components/AiMark';
import {palette} from '../theme';

export type OrbMode = 'idle' | 'listen' | 'think' | 'speak';

/**
 * Gora's voice presence (2.0.0-beta.20): the living particle vortex — the same one as on the empty chat — inside a soft halo.
 * listen — the vortex swells with the microphone level, the halo breathes;
 * think  — the vortex spins up under a slow-rotating arc;
 * speak  — the vortex spins up and pulses with the speech level.
 * Everything runs on the native driver; nothing makes a sound.
 */
export function GoraOrb({mode, level = 0, size = 88}: {mode: OrbMode; level?: number; size?: number}) {
  const lvl = useRef(new Animated.Value(0)).current, breath = useRef(new Animated.Value(0)).current, spin = useRef(new Animated.Value(0)).current, active = useRef(new Animated.Value(0)).current;

  useEffect(() => {Animated.timing(lvl, {toValue: Math.max(0, Math.min(1, level)), duration: 90, easing: Easing.out(Easing.quad), useNativeDriver: true}).start();}, [level, lvl]);
  useEffect(() => {Animated.timing(active, {toValue: mode === 'idle' ? 0 : 1, duration: 260, useNativeDriver: true}).start();}, [mode, active]);
  useEffect(() => {
    const slow = mode !== 'speak';
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(breath, {toValue: 1, duration: slow ? 1500 : 700, easing: Easing.inOut(Easing.sin), useNativeDriver: true}),
      Animated.timing(breath, {toValue: 0, duration: slow ? 1500 : 700, easing: Easing.inOut(Easing.sin), useNativeDriver: true}),
    ]));
    loop.start();
    return () => loop.stop();
  }, [mode, breath]);
  useEffect(() => {
    if (mode !== 'think') return;
    spin.setValue(0);
    const loop = Animated.loop(Animated.timing(spin, {toValue: 1, duration: 1800, easing: Easing.linear, useNativeDriver: true}));
    loop.start();
    return () => loop.stop();
  }, [mode, spin]);

  const halo = size * 1.55, ring = size * 1.22;
  const swell = Animated.add(breath.interpolate({inputRange: [0, 1], outputRange: [0.94, 1.02]}), Animated.multiply(lvl, 0.12));  // stays inside its box: never covers the transcript
  const haloOpacity = Animated.multiply(active, Animated.add(breath.interpolate({inputRange: [0, 1], outputRange: [0.08, 0.14]}), Animated.multiply(lvl, 0.18)));
  const ringOpacity = Animated.multiply(active, mode === 'think' ? 0.9 : Animated.add(0.18, Animated.multiply(lvl, 0.5)));
  const ringScale = mode === 'think' ? 1 : Animated.add(1, Animated.multiply(lvl, 0.14));
  const rotate = spin.interpolate({inputRange: [0, 1], outputRange: ['0deg', '360deg']});
  const vortexScale = Animated.add(1, Animated.multiply(lvl, mode === 'idle' ? 0 : 0.16));

  return <View style={[s.box, {width: halo, height: halo, margin: halo * 0.1}]} accessible={false} importantForAccessibility="no-hide-descendants">
    <Animated.View style={[s.circle, {width: halo, height: halo, borderRadius: halo / 2, backgroundColor: palette.accent, opacity: haloOpacity, transform: [{scale: swell}]}]}/>
    <Animated.View style={[s.circle, {width: ring, height: ring, borderRadius: ring / 2, borderWidth: 2, borderColor: palette.accent, opacity: ringOpacity, transform: [{scale: ringScale}, {rotate}]}, mode === 'think' && {borderTopColor: 'transparent', borderRightColor: 'transparent'}]}/>
    <Animated.View style={{transform: [{scale: vortexScale}]}}><AiVortexView size={size} active={mode === 'think' || mode === 'speak'} disc/></Animated.View>
  </View>;
}

const s = StyleSheet.create({
  box: {alignItems: 'center', justifyContent: 'center'},
  circle: {position: 'absolute'},
});
