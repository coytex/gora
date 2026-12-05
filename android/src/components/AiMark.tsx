import React, {useEffect, useMemo, useRef, useState} from 'react';
import {AccessibilityInfo, AppState, Animated, Easing, Image, StyleSheet, View} from 'react-native';
import {useScreenActive} from '../nav';
import Svg, {Circle, Defs, RadialGradient, Stop} from 'react-native-svg';
import {isDark} from '../theme';

/** Follows the system "reduce motion" setting. */
function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let current = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(value => {if (current) setReduced(value);}).catch(() => {});
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => {current = false; subscription.remove();};
  }, []);
  return reduced;
}

/**
 * 2.0.0-beta.26: animations run only while they can be seen — the app in the foreground and the screen not covered by another one
 * (hidden tabs stay mounted with `display: none`, and native-driver loops would keep ticking there).
 */
function useVisible() {
  const screen = useScreenActive();
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  useEffect(() => {const sub = AppState.addEventListener('change', state => setForeground(state === 'active')); return () => sub.remove();}, []);
  return screen && foreground;
}

/** A value that runs 0 → 1 forever; `seconds` is one full turn. */
function useTurn(seconds: number, enabled: boolean) {
  const value = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!enabled) return;
    value.setValue(0);
    const loop = Animated.loop(Animated.timing(value, {toValue: 1, duration: seconds * 1000, easing: Easing.linear, useNativeDriver: true}));
    loop.start();
    return () => loop.stop();
  }, [seconds, enabled, value]);
  return value.interpolate({inputRange: [0, 1], outputRange: ['0deg', '360deg']});
}

const SPRITE = require('../assets/golem/gora-tile-16.png');
const IDLE = require('../assets/golem/idle.png');
const WORKING = require('../assets/golem/working.png');

/**
 * Gora's mark: the stone golem in pixel art. Small tiles (under 48dp) show the 16px head sprite on its blue tile (bare, its
 * dark outline would vanish on the dark theme), bigger ones the 48px figure (`live` swaps in the working pose), which sits on a
 * light tile in the dark theme for the same reason. It is drawn at a whole multiple of its native size, never stretched, so the
 * pixels stay square. `color` is kept for old callers; the golem has its own colours.
 */
export function AiMarkTile({size = 64, live = false}: {size?: number; live?: boolean; color?: string}) {
  const base = size >= 48 ? 48 : 16;
  const pose = base === 48;
  // On the dark theme the figure sits on a light tile; from 64dp up the tile has an 8dp margin, so the whole-number scale is taken from what is left.
  const pad = pose && isDark && size >= 64 ? 8 : 0;
  const room = size - 2 * pad;
  const shown = Math.max(base, Math.floor(room / base) * base);
  const source = pose ? (live ? WORKING : IDLE) : SPRITE;
  return <View style={{width: size, height: size, alignItems: 'center', justifyContent: 'center'}} accessible={false} importantForAccessibility="no-hide-descendants">
    <View style={pose && isDark ? {padding: pad, borderRadius: 12, backgroundColor: '#ECECEA'} : undefined}>
      <Image source={source} style={{width: shown, height: shown}} resizeMode="contain" resizeMethod="scale" fadeDuration={0}/>
    </View>
  </View>;
}

/* ───────────── The living vortex ───────────── */
const ARMS = 5, INWARD = 0.11, SWIRL = 0.62, CORE = 0.25;
const rimTurn = SWIRL / (1 + CORE);
/** The same spiral the web vortex follows: arms wind tighter towards the eye. */
const windAt = (r: number) => (SWIRL / INWARD) * Math.log((1 + CORE) / (r + CORE)) - (rimTurn * (1 - r)) / INWARD;
const colour = (r: number, tint: number, alpha: number) => {
  const hue = r > 0.55 ? 190 + (1 - r) * 120 + tint * 14 : 248 + r * 30 - tint * 10;
  const light = r < 0.22 ? 88 - r * 80 : 62 + (1 - r) * 8;
  return `hsla(${hue.toFixed(0)}, 92%, ${light.toFixed(0)}%, ${alpha.toFixed(3)})`;
};

type Dot = {x: number; y: number; r: number; fill: string};
/**
 * Light along the arms within one ring of the whirl; deterministic so it never flickers between
 * renders. SVG has no additive blending, so the dots are brighter and larger than on the web.
 */
function ring(inner: number, outer: number, count: number, seed: number): Dot[] {
  let state = seed;
  const random = () => {state = (state * 16807) % 2147483647; return (state - 1) / 2147483646;};
  return Array.from({length: count}, () => {
    const r = inner + (outer - inner) * random();
    const dust = random() < 0.22;
    const angle = (Math.floor(random() * ARMS) * 2 * Math.PI) / ARMS + windAt(r) + (random() - 0.5) * (dust ? 2.4 : 0.3 * (0.4 + r));
    const edge = Math.min(1, (1.06 - r) * 6);
    return {
      x: 50 + Math.cos(angle) * r * 47.5, y: 50 + Math.sin(angle) * r * 47.5,
      r: (dust ? 0.35 + random() * 0.4 : 0.5 + random() * 0.95) * (0.6 + (1 - r) * 0.85),
      fill: colour(r, random(), Math.min(1, Math.max(0, edge) * (0.5 + (1 - r) * 0.7) * (dust ? 0.5 : 1))),
    };
  });
}

/**
 * The assistant's living mark: rings of light turning at different speeds (the inner ones faster),
 * so the arms keep twisting like a whirlpool, around a breathing eye. `active` spins it up.
 * With "reduce motion" it stays still. `disc` (2.0.0-beta.20) sets it on the logo's night disc, so the light glows on a
 * light sheet too (the assistant overlay).
 */
export function AiVortexView({size = 120, active = false, disc = false}: {size?: number; active?: boolean; disc?: boolean}) {
  const reduced = useReducedMotion(), visible = useVisible(), run = !reduced && visible;
  const pace = active ? 0.45 : 1;
  const outer = useTurn(11 * pace, run), middle = useTurn(6.5 * pace, run), inner = useTurn(3.6 * pace, run);
  const breath = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!run) return;
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(breath, {toValue: 1, duration: active ? 500 : 1400, easing: Easing.inOut(Easing.sin), useNativeDriver: true}),
      Animated.timing(breath, {toValue: 0, duration: active ? 500 : 1400, easing: Easing.inOut(Easing.sin), useNativeDriver: true}),
    ]));
    loop.start();
    return () => loop.stop();
  }, [run, active, breath]);
  // 2.0.0-beta.20 budget: small marks (the assistant header and strip) draw a third of the light, the eye can't tell at that size.
  const density = size < 64 ? 0.35 : size < 100 ? 0.7 : 1;
  const rings = useMemo(() => [ring(0.62, 1.04, Math.round(200 * density), 7), ring(0.32, 0.62, Math.round(150 * density), 11), ring(0.06, 0.32, Math.round(100 * density), 13)], [density]);
  const layer = (dots: Dot[], rotate: Animated.AnimatedInterpolation<string>, key: string) =>
    <Animated.View key={key} style={[StyleSheet.absoluteFill, {transform: [{rotate}]}]}>
      <Svg width={size} height={size} viewBox="0 0 100 100">{dots.map((dot, index) => <Circle key={index} cx={dot.x} cy={dot.y} r={dot.r} fill={dot.fill}/>)}</Svg>
    </Animated.View>;
  return <View style={[{width: size, height: size}, disc && {borderRadius: size / 2, overflow: 'hidden'}]} accessible={false} importantForAccessibility="no-hide-descendants">
    {disc ? <Svg width={size} height={size} viewBox="0 0 100 100" style={StyleSheet.absoluteFill}>
      <Defs><RadialGradient id="disc" cx="50%" cy="45%" r="60%"><Stop offset="0" stopColor="#272263"/><Stop offset="0.6" stopColor="#141230"/><Stop offset="1" stopColor="#09090F"/></RadialGradient></Defs>
      <Circle cx="50" cy="50" r="50" fill="url(#disc)"/>
    </Svg> : null}
    <Svg width={size} height={size} viewBox="0 0 100 100" style={StyleSheet.absoluteFill}>
      <Defs><RadialGradient id="halo" cx="50%" cy="50%" r="50%"><Stop offset="0" stopColor="#7C5CFF" stopOpacity="0.18"/><Stop offset="0.6" stopColor="#3878FF" stopOpacity="0.06"/><Stop offset="1" stopColor="#000000" stopOpacity="0"/></RadialGradient></Defs>
      <Circle cx="50" cy="50" r="50" fill="url(#halo)"/>
    </Svg>
    {layer(rings[0], outer, 'outer')}
    {layer(rings[1], middle, 'middle')}
    {layer(rings[2], inner, 'inner')}
    <Animated.View style={[StyleSheet.absoluteFill, {opacity: breath.interpolate({inputRange: [0, 1], outputRange: [0.8, 1]}), transform: [{scale: breath.interpolate({inputRange: [0, 1], outputRange: [0.88, 1.08]})}]}]}>
      <Svg width={size} height={size} viewBox="0 0 100 100">
        <Defs><RadialGradient id="core" cx="50%" cy="50%" r="50%"><Stop offset="0" stopColor="#FFFFFF" stopOpacity="0.95"/><Stop offset="0.18" stopColor="#C4B5FD" stopOpacity="0.75"/><Stop offset="0.5" stopColor="#7C5CFF" stopOpacity="0.28"/><Stop offset="1" stopColor="#22C3EE" stopOpacity="0"/></RadialGradient></Defs>
        <Circle cx="50" cy="50" r="19" fill="url(#core)"/>
      </Svg>
    </Animated.View>
  </View>;
}

