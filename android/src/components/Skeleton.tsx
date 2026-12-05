import React, {useEffect, useRef} from 'react';
import {Animated, StyleSheet, View, type DimensionValue, type StyleProp, type ViewStyle} from 'react-native';
import {palette, radius, space} from '../theme';
import {ease, skeleton, tween, useReduceMotion} from '../motion';

export {useReduceMotion};

/**
 * Skeleton placeholders. One shared native-driven opacity pulse drives every visible block (a single Animated loop,
 * started by the first mounted Shimmer and stopped with the last), so a screen of 20 blocks costs one animation.
 */
const pulse = new Animated.Value(skeleton.high);
let users = 0;
let loop: Animated.CompositeAnimation | null = null;
function retain() {
  if (users++ > 0) return;
  pulse.setValue(skeleton.high);
  loop = Animated.loop(Animated.sequence([
    Animated.timing(pulse, {toValue: skeleton.low, duration: skeleton.period / 2, easing: ease.standard, useNativeDriver: true}),
    Animated.timing(pulse, {toValue: skeleton.high, duration: skeleton.period / 2, easing: ease.standard, useNativeDriver: true}),
  ]));
  loop.start();
}
function release() {
  if (--users > 0) return;
  users = 0; loop?.stop(); loop = null;
}

/** Wraps skeleton blocks: pulses them together, labels the group for screen readers. Static under reduce-motion. */
export function Shimmer({children, style}: {children: React.ReactNode; style?: StyleProp<ViewStyle>}) {
  const reduced = useReduceMotion();
  useEffect(() => {if (reduced) return; retain(); return release;}, [reduced]);
  return <Animated.View accessible accessibilityLabel="Загрузка…" accessibilityState={{busy: true}} importantForAccessibility="yes"
    style={[style, {opacity: reduced ? skeleton.rest : pulse}]}>{children}</Animated.View>;
}

export type BlockProps = {w?: DimensionValue; h?: number; radius?: number; style?: StyleProp<ViewStyle>};
/** A solid placeholder rectangle (pass `radius = h / 2` for a pill/circle). */
export function SkeletonBlock({w = '100%', h = 14, radius: r = 6, style}: BlockProps) {
  return <View style={[{width: w, height: h, borderRadius: r, backgroundColor: palette.sunken}, style]}/>;
}

/** Lines of text of varied widths. */
function Lines({widths, h = 13, gap = 8}: {widths: DimensionValue[]; h?: number; gap?: number}) {
  return <View style={{gap}}>{widths.map((w, index) => <SkeletonBlock key={index} w={w} h={h} radius={h / 2}/>)}</View>;
}

// Mirrors Conversation / AnswerCard: feed padding 16, 22 between rows, user bubble radius 18 / 6 corner, AiMark 26.
const CHAT_ROWS: ({kind: 'user'; w: DimensionValue; h: number} | {kind: 'ai'; lines: DimensionValue[]})[] = [
  {kind: 'user', w: '58%', h: 44},
  {kind: 'ai', lines: ['92%', '100%', '64%']},
  {kind: 'user', w: '36%', h: 44},
  {kind: 'ai', lines: ['100%', '84%']},
  {kind: 'user', w: '66%', h: 66},
  {kind: 'ai', lines: ['96%', '100%', '88%', '48%']},
  {kind: 'user', w: '44%', h: 44},
  {kind: 'ai', lines: ['100%', '72%']},
];
function ChatRow({row}: {row: (typeof CHAT_ROWS)[number]}) {
  if (row.kind === 'user') return <View style={s.userRow}><SkeletonBlock w={row.w} h={row.h} radius={18} style={{borderBottomRightRadius: 6}}/></View>;
  return <View style={s.aiRow}><SkeletonBlock w={26} h={26} radius={13}/><View style={s.aiBody}><Lines widths={row.lines}/></View></View>;
}
/**
 * A conversation while it loads. `full` fills the screen bottom-up like the real (inverted) feed; `count` rows without
 * `full` make the compact variant shown at the top while older messages are paged in.
 */
export function ChatSkeleton({count = CHAT_ROWS.length, full = false}: {count?: number; full?: boolean}) {
  // Newest at the bottom: take the tail of the list so the last row is always an assistant answer.
  const rows = CHAT_ROWS.slice(Math.max(0, CHAT_ROWS.length - count));
  return <Shimmer style={full ? s.chatFull : s.chatCompact}>{rows.map((row, index) => <ChatRow key={index} row={row}/>)}</Shimmer>;
}

/** List rows: a circle/tile + two lines (chat list, files, boards, spaces). */
export function ListSkeleton({count = 5, rowHeight = 60, round = true, style}: {count?: number; rowHeight?: number; round?: boolean; style?: StyleProp<ViewStyle>}) {
  const widths: DimensionValue[][] = [['58%', '36%'], ['44%', '62%'], ['66%', '30%'], ['52%', '48%']];
  const icon = Math.min(40, rowHeight - 12);
  return <Shimmer style={[s.list, style]}>{Array.from({length: count}, (_, index) =>
    <View key={index} style={[s.listRow, {height: rowHeight}]}>
      <SkeletonBlock w={icon} h={icon} radius={round ? icon / 2 : 10}/>
      <View style={s.listBody}><Lines widths={widths[index % widths.length]} h={12} gap={8}/></View>
    </View>)}</Shimmer>;
}

/** Cards (home blocks, summaries): a rounded slab with a short title line and a body line. */
export function CardSkeleton({count = 1, height = 72, style}: {count?: number; height?: number; style?: StyleProp<ViewStyle>}) {
  return <Shimmer style={[s.cards, style]}>{Array.from({length: count}, (_, index) =>
    <View key={index} style={[s.card, {height}]}>
      <SkeletonBlock w={index % 2 ? '38%' : '46%'} h={12} radius={6}/>
      {height >= 60 ? <SkeletonBlock w={index % 2 ? '72%' : '60%'} h={12} radius={6}/> : null}
    </View>)}</Shimmer>;
}

/** Fades its children in (180 ms, `ease.out`) the first time they appear; at once under reduce-motion or when `skip`. */
export function FadeIn({children, skip = false, style}: {children: React.ReactNode; skip?: boolean; style?: StyleProp<ViewStyle>}) {
  const reduced = useReduceMotion();
  const opacity = useRef(new Animated.Value(skip ? 1 : 0)).current;
  useEffect(() => {
    if (skip || reduced) {opacity.setValue(1); return;}
    const animation = tween(opacity, 1, 'fade', {kind: 'opacity'});
    animation.start();
    return () => animation.stop();
  }, [skip, reduced, opacity]);
  return <Animated.View style={[style, {opacity}]}>{children}</Animated.View>;
}

/**
 * `<Loading loading skeleton={<ListSkeleton/>}>…content…</Loading>`: shows the skeleton, then cross-fades the content in.
 * Content that was never behind a skeleton (cache hit on first render) appears without a fade.
 */
export function Loading({loading, skeleton, children, style}: {loading: boolean; skeleton: React.ReactNode; children: React.ReactNode; style?: StyleProp<ViewStyle>}) {
  const waited = useRef(loading);
  if (loading) {waited.current = true; return <>{skeleton}</>;}
  return <FadeIn skip={!waited.current} style={style}>{children}</FadeIn>;
}

const s = StyleSheet.create({
  chatFull: {flex: 1, justifyContent: 'flex-end', overflow: 'hidden', padding: 16, paddingBottom: 24, gap: 22},
  chatCompact: {paddingVertical: 8, gap: 22, marginBottom: 12},
  userRow: {alignItems: 'flex-end'},
  aiRow: {flexDirection: 'row', alignItems: 'flex-start', gap: 10},
  aiBody: {flex: 1, minWidth: 0, paddingTop: 4},
  list: {gap: space.md},
  listRow: {flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: 4},
  listBody: {flex: 1},
  cards: {gap: space.md},
  card: {justifyContent: 'center', gap: 10, paddingHorizontal: space.lg, borderRadius: radius.xl, backgroundColor: palette.tinted},
});
