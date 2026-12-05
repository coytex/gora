import React, {useEffect, useRef, useState} from 'react';
import {Animated, Image, Modal, PanResponder, Pressable, ScrollView, StatusBar, StyleSheet, Text, View, useWindowDimensions, type HostInstance} from 'react-native';
import {compactPlayer, miniLine, nextRate, player, queueTitle, scrubTimes, speedLabel, usePlayer, type PlayerState} from '../gora/player';
import {amount, spring, tween, usePress} from '../motion';
import {isDark, palette, radius} from '../theme';
import {Icon, IconButton, useBottomInset} from '../ui';

/**
 * D47. The mini-player is a strip above the tab bar (on every tab while something is queued): the title, the artist or «1:23 / 4:56»
 * (an error in red), «Пауза»/«Играть» and «Закрыть плеер». Tapping it raises the full player out of the strip: header «Свернуть» · «3 из 12» ·
 * «Очередь», the cover (or a monochrome note), the title, a scrub bar with «1:23» and «−3:33», −15 s / play / +15 s and one speed chip.
 * The full player takes the app's own theme. No repeat, shuffle, «Офлайн» or previous/next: a track changes only from the queue.
 */
export function MiniPlayer({onHeight}: {onHeight?: (height: number) => void}) {
  const state = usePlayer();
  const [open, setOpen] = useState(false), [from, setFrom] = useState(0);
  const strip = useRef<HostInstance>(null);
  useEffect(() => {if (!state) onHeight?.(0);}, [state, onHeight]);
  if (!state) return null;
  const line = miniLine(state);
  /** The full player rises out of the strip: its place is measured first; if the measurement does not answer within a frame or two it rises from below. */
  const raise = () => {
    let done = false;
    const finish = (y: number) => {if (done) return; done = true; setFrom(y); setOpen(true);};
    try {strip.current?.measureInWindow((_x, y) => finish(y));} catch {/* no measurement: the timer opens it */}
    setTimeout(() => finish(0), 50);
  };
  return <>
    <View ref={strip} onLayout={event => onHeight?.(event.nativeEvent.layout.height)} style={s.mini}>
      <Progress state={state} style={s.miniProgress}/>
      <Pressable accessibilityRole="button" accessibilityLabel={`Сейчас играет: ${state.title ?? 'трек'}. Открыть плеер`} onPress={raise} style={s.miniText}>
        <Text numberOfLines={1} style={[s.miniTitle, !!state.error && {color: palette.danger}]}>{state.title || 'Без названия'}</Text>
        <Text numberOfLines={1} style={[s.miniLine, line.error && {color: palette.danger, fontWeight: '600'}]}>{line.text}</Text>
      </Pressable>
      <IconButton name={state.playing ? 'pause' : 'play'} label={state.playing ? 'Пауза' : 'Играть'} size={44} onPress={() => void player.toggle()}/>
      <IconButton name="close" label="Закрыть плеер" size={44} color={palette.muted} onPress={() => void player.stop()}/>
    </View>
    <FullPlayer visible={open} from={from} onClose={() => setOpen(false)}/>
  </>;
}

/** A thin line that grows from the left: `scaleX`, not a width. */
function Progress({state, style}: {state: PlayerState; style: object}) {
  const value = useRef(new Animated.Value(0)).current;
  const at = state.duration > 0 ? Math.min(1, state.position / state.duration) : 0;
  useEffect(() => {value.setValue(at);}, [value, at]);
  return <Animated.View pointerEvents="none" style={[style, {transform: [{scaleX: value}]}]}/>;
}

/** The cover when the file has artwork, otherwise one monochrome note on a quiet square. */
function Cover({state, size}: {state: PlayerState; size: number}) {
  if (state.artwork) return <Image source={{uri: state.artwork}} style={{width: size, height: size, borderRadius: radius.xl}} accessibilityIgnoresInvertColors/>;
  return <View style={[s.cover, {width: size, height: size, borderRadius: radius.xl}]}><Icon name="music" size={Math.round(size * .36)} color={palette.muted}/></View>;
}

/** Play and pause cross-fade in 120 ms instead of swapping. */
function PlayPause({playing, size, color}: {playing: boolean; size: number; color: string}) {
  const value = useRef(new Animated.Value(playing ? 1 : 0)).current;
  useEffect(() => {tween(value, playing ? 1 : 0, 'state', {kind: 'opacity'}).start();}, [playing, value]);
  return <View style={{width: size, height: size}}>
    <Animated.View style={[StyleSheet.absoluteFill, {opacity: Animated.subtract(1, value)}]}><Icon name="play" size={size} color={color}/></Animated.View>
    <Animated.View style={[StyleSheet.absoluteFill, {opacity: value}]}><Icon name="pause" size={size} color={color}/></Animated.View>
  </View>;
}

/** Drag or tap anywhere on the bar to seek; the knob follows the finger and the position is sent on release. */
function Scrubber({state}: {state: PlayerState}) {
  const [width, setWidth] = useState(1), [drag, setDrag] = useState<number | null>(null);
  const live = useRef({width: 1, duration: 0}); live.current = {width, duration: state.duration};
  const pan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true, onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: event => setDrag(Math.max(0, Math.min(1, event.nativeEvent.locationX / live.current.width))),
    onPanResponderMove: event => setDrag(Math.max(0, Math.min(1, event.nativeEvent.locationX / live.current.width))),
    onPanResponderRelease: event => {const at = Math.max(0, Math.min(1, event.nativeEvent.locationX / live.current.width)); setDrag(null); if (live.current.duration > 0) void player.seek(at * live.current.duration);},
    onPanResponderTerminate: () => setDrag(null),
  })).current;
  const known = state.duration > 0;
  const at = drag ?? (known ? state.position / state.duration : 0), buffered = known ? state.buffered / state.duration : 0;
  const times = scrubTimes(at * state.duration, state.duration);
  return <View>
    <View style={s.scrub} onLayout={event => setWidth(event.nativeEvent.layout.width)} {...pan.panHandlers}
      accessibilityRole="adjustable" accessibilityLabel="Позиция" accessibilityValue={{min: 0, max: 100, now: Math.round(at * 100), text: times.left}}
      accessibilityActions={[{name: 'increment'}, {name: 'decrement'}]} onAccessibilityAction={event => void player.skip(event.nativeEvent.actionName === 'increment' ? 15000 : -15000)}>
      <View style={s.track}><View style={[s.buffered, {width: `${Math.min(1, buffered) * 100}%`}]}/><View style={[s.played, {width: `${at * 100}%`}]}/></View>
      <View style={[s.knob, {left: Math.max(0, at * width - 8)}, drag !== null && s.knobBig]}/>
    </View>
    <View style={s.times}><Text style={s.time}>{times.left}</Text><Text style={s.time}>{times.right}</Text></View>
  </View>;
}

function Round({label, size, onPress, children, filled}: {label: string; size: number; onPress: () => void; children: React.ReactNode; filled?: boolean}) {
  const press = usePress(amount.tapScale);
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} onPressIn={press.onPressIn} onPressOut={press.onPressOut}>
    <Animated.View style={[{width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center'}, filled && {backgroundColor: palette.accent}, {transform: [{scale: press.scale}]}]}>{children}</Animated.View>
  </Pressable>;
}

export function FullPlayer({visible, from = 0, onClose}: {visible: boolean; from?: number; onClose: () => void}) {
  const state = usePlayer(), {width, height, fontScale} = useWindowDimensions();
  const [queue, setQueue] = useState(false), [shown, setShown] = useState(visible), bottom = useBottomInset();
  const enter = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (visible) {setShown(true); spring(enter, 1, 'smooth').start();}
    else if (shown) tween(enter, 0, 'sheetExit').start(() => setShown(false));
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!state || !shown) return null;
  const compact = compactPlayer(width, fontScale), side = compact ? 44 : 56, play = compact ? 56 : 72;
  const rise = enter.interpolate({inputRange: [0, 1], outputRange: [from > 0 ? from : Math.round(height * .85), 0]});
  const error = state.error;
  return <Modal visible transparent animationType="none" onRequestClose={onClose} statusBarTranslucent>
    <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'}/>
    <Animated.View style={[s.full, {paddingBottom: 20 + bottom, opacity: enter.interpolate({inputRange: [0, .6, 1], outputRange: [0, 1, 1]}), transform: [{translateY: rise}]}]}>
      <View style={{height: StatusBar.currentHeight ?? 24}}/>
      <View style={s.fullHead}>
        <IconButton name="chevron-down" label="Свернуть" size={44} onPress={onClose}/>
        <Text style={s.fullHeadText} numberOfLines={1}>{queueTitle(state)}</Text>
        <IconButton name="list" label="Очередь" size={44} color={queue ? palette.accent : palette.ink} onPress={() => setQueue(value => !value)}/>
      </View>
      {queue ? <ScrollView style={{flex: 1}} contentContainerStyle={{paddingVertical: 8}}>
        {state.queue.map((item, index) => <Pressable key={`${item.id}-${index}`} accessibilityRole="button" accessibilityState={{selected: index === state.index}} accessibilityLabel={`${item.title || 'Без названия'}${index === state.index ? ', играет' : ''}`} onPress={() => void player.jump(index)} style={s.qRow}>
          <Text style={s.qNum}>{index + 1}</Text>
          <View style={{flex: 1}}><Text numberOfLines={2} style={[s.qTitle, index === state.index && {color: palette.accent}]}>{item.title || 'Без названия'}</Text>{item.artist ? <Text numberOfLines={1} style={s.qArtist}>{item.artist}</Text> : null}</View>
          {index === state.index ? <Text style={s.qNow}>играет</Text> : null}
        </Pressable>)}
      </ScrollView> : <View style={s.art}><Cover state={state} size={compact ? 200 : 280}/></View>}
      <View style={s.meta}>
        <Text numberOfLines={2} style={[s.title, !!error && {color: palette.ink}]}>{state.title || 'Без названия'}</Text>
        <Text numberOfLines={1} style={s.artist}>{[state.artist, state.album].filter(Boolean).join(' · ') || 'Gora'}</Text>
        {error ? <Text style={s.error} accessibilityLiveRegion="polite">{error}</Text> : null}
      </View>
      <Scrubber state={state}/>
      <View style={s.controls}>
        <Round label="Назад на 15 секунд" size={side} onPress={() => void player.skip(-15000)}><Icon name="undo" size={24} color={palette.ink}/><Text style={s.skipText}>15</Text></Round>
        <Round label={state.playing ? 'Пауза' : 'Играть'} size={play} filled onPress={() => void player.toggle()}><PlayPause playing={state.playing} size={Math.round(play * .45)} color={palette.onAccent}/></Round>
        <Round label="Вперёд на 15 секунд" size={side} onPress={() => void player.skip(15000)}><View style={{transform: [{scaleX: -1}]}}><Icon name="undo" size={24} color={palette.ink}/></View><Text style={s.skipText}>15</Text></Round>
      </View>
      <View style={s.extras}>
        <Pressable accessibilityRole="button" accessibilityLabel={`Скорость ${speedLabel(state.rate)}`} onPress={() => void player.rate(nextRate(state.rate))} style={s.chip}><Text style={s.chipText}>{speedLabel(state.rate)}</Text></Pressable>
      </View>
    </Animated.View>
  </Modal>;
}

const s = StyleSheet.create({
  mini: {flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: 16, paddingRight: 2, minHeight: 56, backgroundColor: palette.surface, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.line, overflow: 'hidden'},
  miniProgress: {position: 'absolute', left: 0, right: 0, top: 0, height: 2, backgroundColor: palette.accent, transformOrigin: 'left'},
  miniText: {flex: 1, minWidth: 0, minHeight: 44, justifyContent: 'center'},
  miniTitle: {fontSize: 15, lineHeight: 20, fontWeight: '600', color: palette.ink},
  miniLine: {fontSize: 13, lineHeight: 17, color: palette.muted, fontVariant: ['tabular-nums']},
  full: {flex: 1, backgroundColor: palette.bg, paddingHorizontal: 20},
  fullHead: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  fullHeadText: {color: palette.muted, fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums']},
  art: {flex: 1, alignItems: 'center', justifyContent: 'center'},
  cover: {backgroundColor: palette.sunken, alignItems: 'center', justifyContent: 'center', overflow: 'hidden'},
  meta: {marginTop: 12, gap: 4},
  title: {color: palette.ink, fontSize: 22, lineHeight: 28, fontWeight: '700', letterSpacing: -.3},
  artist: {color: palette.muted, fontSize: 15, lineHeight: 20},
  error: {color: palette.danger, fontSize: 13, lineHeight: 18, fontWeight: '600'},
  scrub: {height: 32, justifyContent: 'center', marginTop: 16},
  track: {height: 4, borderRadius: 2, backgroundColor: palette.line, overflow: 'hidden'},
  buffered: {position: 'absolute', left: 0, top: 0, bottom: 0, backgroundColor: palette.lineStrong},
  played: {position: 'absolute', left: 0, top: 0, bottom: 0, backgroundColor: palette.accent},
  knob: {position: 'absolute', width: 16, height: 16, borderRadius: 8, backgroundColor: palette.accent, top: 8},
  knobBig: {transform: [{scale: 1.35}]},
  times: {flexDirection: 'row', justifyContent: 'space-between'},
  time: {color: palette.muted, fontSize: 12, fontVariant: ['tabular-nums']},
  controls: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-evenly', marginTop: 12},
  skipText: {position: 'absolute', bottom: 6, color: palette.ink, fontSize: 10, fontWeight: '700'},
  extras: {flexDirection: 'row', justifyContent: 'center', marginTop: 14},
  chip: {minHeight: 44, minWidth: 64, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16, borderRadius: radius.pill, backgroundColor: palette.tinted},
  chipText: {color: palette.ink, fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums']},
  qRow: {flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.line},
  qNum: {width: 24, textAlign: 'center', color: palette.muted, fontSize: 13, fontVariant: ['tabular-nums']},
  qTitle: {color: palette.ink, fontSize: 15, lineHeight: 20, fontWeight: '500'},
  qArtist: {color: palette.muted, fontSize: 13},
  qNow: {color: palette.accent, fontSize: 13, fontWeight: '600'},
});
