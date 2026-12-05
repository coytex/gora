import React, {createContext, useCallback, useContext, useEffect, useMemo, useRef, useState} from 'react';
import {AccessibilityInfo, Animated, AppState, BackHandler, Dimensions, Easing, LayoutAnimation, PanResponder, StyleSheet, type LayoutChangeEvent, type StyleProp, type ViewStyle} from 'react-native';
import {palette} from './theme';
import {amount, duration, ease, springs, tweens, workingDot, type SpringPreset, type TweenPreset} from './motion-tokens';

export * from './motion-tokens';

/** Shared motion vocabulary for navigation: every push, pop and rise uses these (the numbers live in motion-tokens.ts). */
export const motion = {
  enter: tweens.route,
  exit: tweens.routeExit,
  /** a swipe that is let go too early returns with the same spring as every dragged thing */
  settle: springs.release,
};
export const EDGE = 28;
const screenWidth = () => Dimensions.get('window').width || 400;

/* ───────────── Reduce motion ───────────── */
let reducedNow = false, reducedStarted = false;
const reducedListeners = new Set<(value: boolean) => void>();
function setReduced(value: boolean) {
  if (value === reducedNow) return;
  reducedNow = value; reducedListeners.forEach(listener => listener(value));
}
function startReducedWatch() {
  if (reducedStarted) return;
  reducedStarted = true;
  try {
    void AccessibilityInfo.isReduceMotionEnabled?.().then(value => setReduced(!!value)).catch(() => {});
    AccessibilityInfo.addEventListener?.('reduceMotionChanged', value => setReduced(!!value));
  } catch {/* preview or tests without the module */}
}
/** The system «Reduce motion» setting without a hook: StyleSheet-time code and helpers read it here. */
export function isReduced(): boolean {startReducedWatch(); return reducedNow;}
/** Follows the system «reduce motion» setting. */
export function useReduceMotion(): boolean {
  startReducedWatch();
  const [reduced, setValue] = useState(reducedNow);
  useEffect(() => {reducedListeners.add(setValue); setValue(reducedNow); return () => {reducedListeners.delete(setValue);};}, []);
  return reduced;
}
/** For tests only: pretend the setting changed. */
export function __setReducedMotion(value: boolean) {reducedStarted = true; setReduced(value);}

/* ───────────── Helpers: one place that knows about Reduce motion ───────────── */
type Kind = 'transform' | 'opacity';
/**
 * A start delay without Animated's own `delay`: a timer of ours that `stop()` clears, and whose late start is swallowed when the
 * runtime is already gone (a test that ends before a staggered row begins must not take the whole process down).
 */
function delayed(animation: Animated.CompositeAnimation, ms?: number): Animated.CompositeAnimation {
  if (!ms || ms <= 0) return animation;
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    start: callback => {
      timer = setTimeout(() => {timer = null; try {animation.start(callback);} catch {callback?.({finished: false});}}, ms);
    },
    stop: () => {if (timer) clearTimeout(timer); timer = null; animation.stop();},
    reset: () => animation.reset(),
  } as Animated.CompositeAnimation;
}
type Options = {kind?: Kind; delay?: number; velocity?: number; native?: boolean};
/**
 * A spring by preset name. Under Reduce motion an opacity change becomes a 120 ms linear fade and anything else (a transform)
 * jumps to its final value, so the end state is always reached and the callback still fires.
 */
export function spring(value: Animated.Value, to: number, preset: SpringPreset = 'smooth', options: Options = {}): Animated.CompositeAnimation {
  const useNativeDriver = options.native !== false;
  if (isReduced()) {
    return options.kind === 'opacity'
      ? Animated.timing(value, {toValue: to, duration: duration.reduced, easing: Easing.linear, useNativeDriver})
      : Animated.timing(value, {toValue: to, duration: 0, useNativeDriver});
  }
  return delayed(Animated.spring(value, {toValue: to, ...springs[preset], velocity: options.velocity, useNativeDriver}), options.delay);
}
/** A tween by preset name; the same Reduce motion rule as `spring`. */
export function tween(value: Animated.Value, to: number, preset: TweenPreset = 'fade', options: Options = {}): Animated.CompositeAnimation {
  const useNativeDriver = options.native !== false;
  if (isReduced()) {
    return options.kind === 'opacity'
      ? Animated.timing(value, {toValue: to, duration: duration.reduced, easing: Easing.linear, useNativeDriver})
      : Animated.timing(value, {toValue: to, duration: 0, useNativeDriver});
  }
  return delayed(Animated.timing(value, {toValue: to, ...tweens[preset], useNativeDriver}), options.delay);
}

/** Finger down: a small dip; finger up: back with the same spring. `pressScale` for wide things, `tapScale` for small targets. */
export function usePress(to: number = amount.pressScale) {
  const scale = useRef(new Animated.Value(1)).current;
  const onPressIn = useCallback(() => {if (!isReduced()) spring(scale, to, 'press').start();}, [scale, to]);
  const onPressOut = useCallback(() => {spring(scale, 1, 'press').start();}, [scale]);
  return {scale, onPressIn, onPressOut};
}

// LayoutAnimation is on by default in the New Architecture (Fabric).
/**
 * Animates the next layout change (items appearing, disappearing or moving in lists). Rare cases only: it is not interruptible and
 * it also moves unrelated siblings. Lists use `EnterRow`, a segmented control uses `SlidingIndicator`.
 */
export function animateLayout() {
  if (isReduced()) return;
  LayoutAnimation.configureNext({duration: duration.d3, create: {type: 'easeInEaseOut', property: 'opacity'}, update: {type: 'easeInEaseOut'}, delete: {type: 'easeInEaseOut', property: 'opacity'}});
}

/* ───────────── Navigation ───────────── */
/** Screens such as drawing canvases opt out of the edge swipe because they need the left edge. */
const SwipeControl = createContext<{setEnabled: (enabled: boolean) => void}>({setEnabled: () => {}});
export function useDisableSwipeBack(disabled = true) {
  const control = useContext(SwipeControl);
  useEffect(() => {if (!disabled) return; control.setEnabled(false); return () => control.setEnabled(true);}, [control, disabled]);
}

/**
 * Interactive back gesture: a drag that starts at the left edge moves the screen with the finger;
 * releasing past a third of the width (or with a fling) completes, otherwise it springs back.
 */
export function useSwipeBack(offset: Animated.Value, onDismiss: () => void, onCancel?: () => void) {
  const enabled = useRef(true), dismiss = useRef(onDismiss), cancel = useRef(onCancel); dismiss.current = onDismiss; cancel.current = onCancel;
  const control = useMemo(() => ({setEnabled: (value: boolean) => {enabled.current = value;}}), []);
  const responder = useMemo(() => PanResponder.create({
    // Where the finger went down: gestureState.x0 is still 0 in the capture phase (no responder yet), so derive it from pageX.
    onMoveShouldSetPanResponderCapture: (event, state) => enabled.current && event.nativeEvent.pageX - state.dx < EDGE && state.dx > 8 && Math.abs(state.dy) < state.dx,
    onPanResponderTerminationRequest: () => false,
    onPanResponderMove: (_event, state) => offset.setValue(Math.max(0, state.dx)),
    onPanResponderRelease: (_event, state) => {
      const width = screenWidth();
      if (state.dx > width / 3 || state.vx > .6) Animated.timing(offset, {toValue: width, duration: Math.max(duration.d1, 220 * (1 - state.dx / width)), easing: ease.out, useNativeDriver: true}).start(() => dismiss.current());
      else spring(offset, 0, 'release').start(() => cancel.current?.());
    },
    onPanResponderTerminate: () => spring(offset, 0, 'release').start(),
  }), [offset]);
  return {handlers: responder.panHandlers, control};
}

/** A full-screen layer that slides in over its parent and leaves with an animated or swiped exit. */
export function SlideOver({onClose, children, backHandler = true}: {onClose: () => void; children: (close: () => void) => React.ReactNode; backHandler?: boolean}) {
  const width = screenWidth();
  const offset = useRef(new Animated.Value(width)).current, leaving = useRef(false);
  const closed = useRef(onClose); closed.current = onClose;
  useEffect(() => {Animated.timing(offset, {toValue: 0, ...motion.enter, useNativeDriver: true}).start();}, [offset]);
  const close = useCallback(() => {
    if (leaving.current) return; leaving.current = true;
    Animated.timing(offset, {toValue: width, ...motion.exit, useNativeDriver: true}).start(() => closed.current());
  }, [offset, width]);
  const swipe = useSwipeBack(offset, () => {leaving.current = true; closed.current();});
  useEffect(() => {
    if (!backHandler) return;
    const handler = BackHandler.addEventListener('hardwareBackPress', () => {close(); return true;});
    return () => handler.remove();
  }, [backHandler, close]);
  return <SwipeControl.Provider value={swipe.control}>
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, {backgroundColor: '#101828', opacity: offset.interpolate({inputRange: [0, width], outputRange: [.12, 0], extrapolate: 'clamp'})}]}/>
    <Animated.View {...swipe.handlers} style={[StyleSheet.absoluteFill, styles.layer, {transform: [{translateX: offset}]}]}>{children(close)}</Animated.View>
  </SwipeControl.Provider>;
}
export {SwipeControl};

/** Fades and lifts content in when it first mounts (sign-in, boot, empty → loaded). */
export function FadeIn({children, style}: {children: React.ReactNode; style?: object}) {
  const value = useRef(new Animated.Value(0)).current;
  useEffect(() => {tween(value, 1, 'fade', {kind: 'opacity'}).start();}, [value]);
  return <Animated.View style={[{flex: 1, opacity: value, transform: [{translateY: value.interpolate({inputRange: [0, 1], outputRange: [amount.rise, 0]})}]}, style]}>{children}</Animated.View>;
}

/* ───────────── Sliding indicator ───────────── */
export type Slot = {x: number; width: number};
/** Measure the items of a row (`onLayout` of each) for a SlidingIndicator. */
export function useSlots(count: number) {
  const [slots, setSlots] = useState<(Slot | undefined)[]>(() => Array.from({length: count}, () => undefined));
  const onLayout = useCallback((index: number) => (event: LayoutChangeEvent) => {
    const {x, width} = event.nativeEvent.layout;
    setSlots(previous => {
      const known = previous[index];
      if (known && known.x === x && known.width === width) return previous;
      const next = previous.slice(); next[index] = {x, width}; return next;
    });
  }, []);
  return {slots, onLayout};
}
const LINE_BASE = 100;
/**
 * One shared indicator under (or behind) a row of items: it slides to the active slot with `snap`. `line` (the tab bar and the project
 * segments) moves by native `translateX` and `scaleX`; `pill` (a selected background with rounded corners) moves `left` and `width`
 * on the JS driver, since scaling would squash its radius, and it is one small element. The first measurement is applied without motion.
 */
export function SlidingIndicator({slots, index, shape = 'line', preset = 'snap', style, color = palette.accent, inset = 0, edge = 'top'}: {slots: (Slot | undefined)[]; index: number; shape?: 'line' | 'pill'; preset?: SpringPreset; style?: StyleProp<ViewStyle>; color?: string; inset?: number; /** which edge of the row a `line` sits on */ edge?: 'top' | 'bottom'}) {
  const slot = slots[index];
  const x = useRef(new Animated.Value(0)).current, w = useRef(new Animated.Value(0)).current;
  const placed = useRef(false);
  const native = shape === 'line';
  useEffect(() => {
    if (!slot) return;
    const toX = slot.x + inset, toW = Math.max(0, slot.width - inset * 2);
    const targetW = native ? toW / LINE_BASE : toW;
    if (!placed.current) {placed.current = true; x.setValue(toX); w.setValue(targetW); return;}
    const animations = [spring(x, toX, preset, {native}), spring(w, targetW, preset, {native})];
    animations.forEach(animation => animation.start());
    return () => animations.forEach(animation => animation.stop());
  }, [slot?.x, slot?.width, inset, native, preset]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!slot) return null;
  return <Animated.View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
    style={native
      ? [styles.lineBase, edge === 'top' ? styles.lineTop : styles.lineBottom, {backgroundColor: color}, style, {transform: [{translateX: x}, {scaleX: w}]}]
      : [styles.pill, {backgroundColor: color}, style, {left: x, width: w}]}/>;
}

/* ───────────── Roll: a count that changes ───────────── */
function RollChar({char, style, height}: {char: string; style: StyleProp<object>; height: number}) {
  const previous = useRef(char), progress = useRef(new Animated.Value(1)).current;
  const [pair, setPair] = useState<{from: string; to: string; dir: 1 | -1} | null>(null);
  useEffect(() => {
    if (char === previous.current) return;
    const from = previous.current, up = Number.isNaN(Number(char)) || Number.isNaN(Number(from)) ? true : Number(char) >= Number(from);
    previous.current = char;
    setPair({from, to: char, dir: up ? 1 : -1});
    progress.setValue(0);
    const animation = spring(progress, 1, 'snap');
    animation.start(() => setPair(null));
    return () => animation.stop();
  }, [char, progress]);
  if (!pair) return <Animated.Text style={[style, {height}]}>{char}</Animated.Text>;
  const order = pair.dir === 1 ? [pair.from, pair.to] : [pair.to, pair.from];
  return <Animated.View style={{height, overflow: 'hidden'}}>
    <Animated.View style={{transform: [{translateY: progress.interpolate({inputRange: [0, 1], outputRange: pair.dir === 1 ? [0, -height] : [-height, 0]})}]}}>
      {order.map((item, position) => <Animated.Text key={position} style={[style, {height}]}>{item}</Animated.Text>)}
    </Animated.View>
  </Animated.View>;
}
/**
 * A count that rolls one digit up or down in the direction of the change (§5.6). Digits are aligned from the right, so only the
 * changed digit moves. Not for timers or percentages. Under Reduce motion it is the plain final text.
 */
export function Roll({value, style, lineHeight}: {value: number | string; style?: StyleProp<object>; lineHeight?: number}) {
  const text = String(value), reduced = useReduceMotion();
  const flat = StyleSheet.flatten(style) as {lineHeight?: number; fontSize?: number} | undefined;
  const height = lineHeight ?? flat?.lineHeight ?? Math.round((flat?.fontSize ?? 14) * 1.3);
  const merged = [{fontVariant: ['tabular-nums' as const]}, style];
  if (reduced) return <Animated.Text accessibilityLabel={text} style={merged}>{text}</Animated.Text>;
  const chars = Array.from(text);
  return <Animated.View accessible accessibilityLabel={text} style={styles.roll}>
    {chars.map((char, index) => <RollChar key={chars.length - index} char={char} style={merged} height={height}/>)}
  </Animated.View>;
}

/* ───────────── EnterRow: the first reveal of a list ───────────── */
const entered = new Map<string, Set<string>>();
/** Rows that have already been revealed on a screen do not play again when they scroll back into view. */
export const wasEntered = (scope: string, key: string) => entered.get(scope)?.has(key) ?? false;
export function markEntered(scope: string, key: string) {
  const set = entered.get(scope) ?? new Set<string>(); set.add(key); entered.set(scope, set);
  if (entered.size > 60) entered.delete(entered.keys().next().value!);
}
export function resetEntered(scope?: string) {if (scope) entered.delete(scope); else entered.clear();}
/** Keys that arrived after the first non-empty render (a new chat, a new task): they flash instead of staggering. */
export function useArrivals(keys: readonly string[]): ReadonlySet<string> {
  const known = useRef<Set<string> | null>(null), arrived = useRef(new Set<string>());
  if (keys.length) {
    if (!known.current) known.current = new Set(keys);
    else for (const key of keys) if (!known.current.has(key)) {known.current.add(key); arrived.current.add(key);}
  }
  return arrived.current;
}
/**
 * Wraps one list row. First reveal: the row rises 8 dp and fades in with a 40 ms stagger (the first 8 rows only, the rest come
 * together). `fresh` (it arrived later): rise and fade without stagger, with an `accentSoft` flash that fades over 600 ms. With `scope`
 * and `itemKey` a row that already played never plays again. Reduce motion and a restored screen (`skip`) show it at once.
 */
export function EnterRow({index = 0, scope, itemKey, fresh = false, skip = false, children, style}: {index?: number; scope?: string; itemKey?: string; fresh?: boolean; skip?: boolean; children: React.ReactNode; style?: StyleProp<ViewStyle>}) {
  const already = useRef(skip || (!!scope && itemKey !== undefined && wasEntered(scope, itemKey))).current;
  const progress = useRef(new Animated.Value(already ? 1 : 0)).current, flash = useRef(new Animated.Value(already || !fresh || isReduced() ? 0 : 1)).current;
  useEffect(() => {
    if (scope && itemKey !== undefined) markEntered(scope, itemKey);
    if (already) return;
    const wait = fresh ? 0 : Math.min(index, amount.staggerRows - 1) * amount.stagger;
    const animations = [fresh ? tween(progress, 1, 'fade', {kind: 'opacity'}) : spring(progress, 1, 'smooth', {delay: wait, kind: 'opacity'})];
    // Reduce motion (Android also reports it when animations are switched off): no flash, and never a stuck accentSoft wash.
    if (fresh && isReduced()) flash.setValue(0);
    if (fresh && !isReduced()) animations.push(Animated.timing(flash, {toValue: 0, duration: amount.flashMs, easing: ease.standard, useNativeDriver: true}));
    animations.forEach(animation => animation.start());
    return () => animations.forEach(animation => animation.stop());
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return <Animated.View style={[style, {opacity: progress, transform: [{translateY: progress.interpolate({inputRange: [0, 1], outputRange: [amount.rise, 0]})}]}]}>
    {fresh && !already ? <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, {backgroundColor: palette.accentSoft, opacity: flash}]}/> : null}
    {children}
  </Animated.View>;
}

/* ───────────── Working dot: one pulse for every visible dot ───────────── */
const ring = new Animated.Value(0);
let ringUsers = 0, ringLoop: Animated.CompositeAnimation | null = null, ringApp: {remove(): void} | null = null;
function runRing() {
  ring.setValue(0);
  ringLoop = Animated.loop(Animated.sequence([
    Animated.timing(ring, {toValue: 1, duration: workingDot.period, easing: ease.out, useNativeDriver: true}),
    Animated.delay(workingDot.pause),
  ]));
  ringLoop.start();
}
function retainRing() {
  if (ringUsers++ > 0) return;
  runRing();
  // Paused while the app is in the background, like AiMark.
  ringApp = AppState.addEventListener('change', state => {
    if (state === 'active') {if (!ringLoop) runRing();} else {ringLoop?.stop(); ringLoop = null;}
  });
}
function releaseRing() {
  if (--ringUsers > 0) return;
  ringUsers = 0; ringLoop?.stop(); ringLoop = null; ringApp?.remove(); ringApp = null;
}
/** The loop is running (for tests): true from the first mounted `WorkingDot` until the last unmounts. */
export const workingPulseRunning = () => ringUsers > 0;
/** A working agent: a steady dot with a soft ring that grows and fades, looping with a pause. Static under Reduce motion. */
export function WorkingDot({size = workingDot.size, color = palette.accent}: {size?: number; color?: string}) {
  const reduced = useReduceMotion();
  useEffect(() => {if (reduced) return; retainRing(); return releaseRing;}, [reduced]);
  const round = {width: size, height: size, borderRadius: size / 2, backgroundColor: color};
  return <Animated.View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{width: size, height: size}}>
    {reduced ? null : <Animated.View pointerEvents="none" style={[round, StyleSheet.absoluteFill, {opacity: ring.interpolate({inputRange: [0, 1], outputRange: [workingDot.ringOpacity, 0]}), transform: [{scale: ring.interpolate({inputRange: [0, 1], outputRange: [1, workingDot.ringScale]})}]}]}/>}
    <Animated.View style={round}/>
  </Animated.View>;
}

const styles = StyleSheet.create({
  layer: {backgroundColor: palette.bg, boxShadow: '-6px 0px 18px rgba(16,24,40,0.10)'},
  lineBase: {position: 'absolute', left: 0, width: LINE_BASE, height: 2, borderRadius: 1, transformOrigin: 'left center'},
  lineTop: {top: 0}, lineBottom: {bottom: 0},
  pill: {position: 'absolute', top: 0, bottom: 0, borderRadius: 999},
  roll: {flexDirection: 'row', overflow: 'hidden'},
});
