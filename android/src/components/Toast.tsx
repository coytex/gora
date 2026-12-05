import React, {createContext, useCallback, useContext, useEffect, useMemo, useRef, useState} from 'react';
import {Animated, PanResponder, Pressable, StyleSheet, Text} from 'react-native';
import {amount, spring, toastMs, tween} from '../motion';
import {palette, radius, shadow, space} from '../theme';
import {Icon} from '../icons';

/**
 * An optional action button («Отменить») keeps the toast up for 6 s and makes it tappable (decision 10: a reversible action is done
 * at once and offers its undo here). `onExpire` runs when the toast goes away without the action (deferred deletes).
 */
export type ToastAction = {label: string; onPress: () => void; /** called when the toast goes away without the action (deferred deletes) */ onExpire?: () => void; duration?: number};
export type ToastTone = 'success' | 'error' | 'info';
type ToastValue = {show: (text: string, tone?: ToastTone, action?: ToastAction) => void; dismiss: () => void};
const ToastContext = createContext<ToastValue>({show: () => {}, dismiss: () => {}});
export function useToast() {return useContext(ToastContext);}

/**
 * How far the toast sits above the bottom edge: the tab bar and the floating «Агенты в работе» pill, whichever are showing. The tabs
 * report it (`setToastLift`), so a toast never covers the pill.
 */
let lift = 0;
const lifters = new Set<(value: number) => void>();
export function setToastLift(value: number) {if (value === lift) return; lift = value; lifters.forEach(listener => listener(value));}
export const toastLift = () => lift;
function useToastLift() {
  const [value, setValue] = useState(lift);
  useEffect(() => {lifters.add(setValue); setValue(lift); return () => {lifters.delete(setValue);};}, []);
  return value;
}
/** The time a toast stays: plain 2.6 s, with an action 6 s, an error 6 s (or until it is swiped away). */
export const toastLifetime = (tone: ToastTone, action?: ToastAction) => action ? action.duration ?? toastMs.action : tone === 'error' ? toastMs.error : toastMs.plain;

type Shown = {text: string; tone: ToastTone; id: number; action?: ToastAction};
const SWIPE_DOWN = 30, SWIPE_SIDE = 80;

/**
 * One toast at a time (§5.15). It enters with `smooth` (rises 16 dp while fading in, the icon pops 80 ms later) and leaves in 126 ms
 * (fades and drops 8 dp). A new toast replaces the current one: the old one leaves first, never a hard cut. A swipe down or sideways
 * dismisses it, a short swipe returns with `release`; while a finger is on it the timer waits.
 */
export function ToastProvider({children}: {children: React.ReactNode}) {
  const [toast, setToast] = useState<Shown | null>(null);
  const enter = useRef(new Animated.Value(0)).current, fade = useRef(new Animated.Value(0)).current, drop = useRef(new Animated.Value(0)).current, icon = useRef(new Animated.Value(0)).current;
  const drag = useRef(new Animated.ValueXY()).current;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null), deadline = useRef(0), left = useRef(0);
  const pending = useRef<ToastAction | null>(null), live = useRef<Shown | null>(null), queued = useRef<Shown | null>(null), leaving = useRef(false);
  const lifted = useToastLift();
  const mounted = useRef(true);

  const stopTimer = () => {if (timer.current) clearTimeout(timer.current); timer.current = null;};
  // A toast replaced or timed out without its action being used: its deferred work runs now.
  const expire = useCallback(() => {const action = pending.current; pending.current = null; action?.onExpire?.();}, []);

  const present = useCallback((next: Shown) => {
    live.current = next; leaving.current = false; pending.current = next.action ?? null;
    enter.setValue(0); fade.setValue(0); drop.setValue(0); icon.setValue(0); drag.setValue({x: 0, y: 0});
    setToast(next);
    spring(enter, 1, 'smooth').start(); tween(fade, 1, 'reveal', {kind: 'opacity'}).start(); spring(icon, 1, 'pop', {delay: 80}).start();
    stopTimer(); left.current = toastLifetime(next.tone, next.action); deadline.current = Date.now() + left.current;
    timer.current = setTimeout(() => {expire(); hide();}, left.current); // eslint-disable-line @typescript-eslint/no-use-before-define
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const hide = useCallback(() => {
    if (!live.current || leaving.current) return;
    leaving.current = true; stopTimer();
    tween(fade, 0, 'toastExit', {kind: 'opacity'}).start();
    tween(drop, 1, 'toastExit').start(() => {
      if (!mounted.current) return;
      live.current = null; leaving.current = false;
      const next = queued.current; queued.current = null;
      if (next) present(next); else setToast(null);
    });
  }, [present]); // eslint-disable-line react-hooks/exhaustive-deps
  const show = useCallback((text: string, tone: ToastTone = 'success', action?: ToastAction) => {
    expire();
    const next: Shown = {text, tone, id: Date.now() + Math.random(), action};
    pending.current = action ?? null;
    if (live.current) {queued.current = next; hide();} else present(next);
  }, [expire, hide, present]);
  const dismiss = useCallback(() => {expire(); hide();}, [expire, hide]);
  const act = useCallback(() => {
    const action = pending.current; pending.current = null; stopTimer();
    hide(); action?.onPress();
  }, [hide]);
  useEffect(() => () => {mounted.current = false; stopTimer(); const action = pending.current; pending.current = null; action?.onExpire?.();}, []);

  const hold = () => {if (timer.current) {left.current = Math.max(500, deadline.current - Date.now()); stopTimer();}};
  const resume = () => {
    if (!live.current || leaving.current || timer.current) return;
    deadline.current = Date.now() + left.current;
    timer.current = setTimeout(() => {expire(); hide();}, left.current);
  };
  const swipe = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_event, state) => Math.abs(state.dy) > 6 || Math.abs(state.dx) > 6,
    onPanResponderGrant: hold,
    onPanResponderMove: (_event, state) => drag.setValue({x: state.dx, y: Math.max(0, state.dy)}),
    onPanResponderRelease: (_event, state) => {
      if (state.dy > SWIPE_DOWN || Math.abs(state.dx) > SWIPE_SIDE) {drag.setValue({x: 0, y: 0}); expire(); hide(); return;}
      spring(drag.x, 0, 'release').start(); spring(drag.y, 0, 'release').start(); resume();
    },
    onPanResponderTerminate: () => {spring(drag.x, 0, 'release').start(); spring(drag.y, 0, 'release').start(); resume();},
  }), []); // eslint-disable-line react-hooks/exhaustive-deps

  const value = useMemo(() => ({show, dismiss}), [show, dismiss]);
  const failed = toast?.tone === 'error';
  return <ToastContext.Provider value={value}>{children}{toast && <Animated.View {...swipe.panHandlers} onTouchStart={hold} onTouchEnd={resume} pointerEvents="box-none" accessibilityLiveRegion={failed ? 'assertive' : 'polite'}
    style={[st.toast, {bottom: amount.toastRise - 4 + lifted, opacity: fade, transform: [
      {translateY: enter.interpolate({inputRange: [0, 1], outputRange: [amount.toastRise, 0]})},
      {translateY: drop.interpolate({inputRange: [0, 1], outputRange: [0, amount.toastFall]})},
      {translateX: drag.x}, {translateY: drag.y}]}]}>
    <Animated.View style={{transform: [{scale: icon.interpolate({inputRange: [0, 1], outputRange: [.6, 1]})}]}}>
      <Icon name={failed ? 'alert' : toast.tone === 'info' ? 'info' : 'check-circle'} size={18} color={failed ? palette.toastDanger : toast.tone === 'info' ? palette.toastNeutral : palette.toastSuccess}/>
    </Animated.View>
    <Text style={st.text}>{toast.text}</Text>
    {toast.action && <Pressable accessibilityRole="button" accessibilityLabel={toast.action.label} hitSlop={10} onPress={act} style={({pressed}) => [st.action, pressed && {opacity: .7}]}><Text style={st.actionText}>{toast.action.label}</Text></Pressable>}
  </Animated.View>}</ToastContext.Provider>;
}

const st = StyleSheet.create({
  toast: {position: 'absolute', left: space.lg, right: space.lg, flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: palette.toast, borderRadius: radius.lg, paddingHorizontal: 16, paddingVertical: 14, ...shadow.raised},
  text: {flex: 1, color: palette.toastInk, fontSize: 14, fontWeight: '500'},
  action: {paddingHorizontal: 6, paddingVertical: 4, minHeight: 32, justifyContent: 'center'}, actionText: {color: palette.toastAccent, fontSize: 14, fontWeight: '700'},
});
