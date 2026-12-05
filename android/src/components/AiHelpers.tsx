import React, {useEffect, useRef, useState} from 'react';
import {AccessibilityInfo, ActivityIndicator, Animated, Easing, Pressable, StyleSheet, Text, View} from 'react-native';
import Svg, {Circle, ClipPath, Defs, Ellipse, G, Path, Rect} from 'react-native-svg';
import {agentNameKey, agentNumber, agentPersona, agentPortrait, agentProgress, type AgentRef, type AgentShape} from '../crm/ai-agents';
import {aiTaskActive, type AiTaskCard} from '../crm/ai-cards';
import {label, t} from '../ai-text';
import {palette} from '../theme';
import {Icon} from '../ui';

export const refOf = (card: AiTaskCard): AgentRef => ({taskId: card.taskId, replyId: card.replyId, index: card.index});
export const helperName = (card: AiTaskCard) => t(agentNameKey(agentPersona(refOf(card))));

function Shape({shape}: {shape: AgentShape}) {
  const paint = {fill: shape.fill ?? 'none', stroke: shape.stroke, strokeWidth: shape.width, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const};
  switch (shape.kind) {
    case 'circle': return <Circle cx={shape.cx} cy={shape.cy} r={shape.r} {...paint}/>;
    case 'ellipse': return <Ellipse cx={shape.cx} cy={shape.cy} rx={shape.rx} ry={shape.ry} {...paint}/>;
    case 'rect': return <Rect x={shape.x} y={shape.y} width={shape.w} height={shape.h} rx={shape.rx} {...paint}/>;
    case 'path': return <Path d={shape.d} {...paint}/>;
  }
}

/** A helper's line-art portrait (the same faces as on the web). */
export function AgentAvatar({persona, size = 28}: {persona: number; size?: number}) {
  const id = `agent-clip-${persona}`;
  return <Svg width={size} height={size} viewBox="0 0 32 32">
    <Defs><ClipPath id={id}><Circle cx="16" cy="16" r="16"/></ClipPath></Defs>
    <G clipPath={`url(#${id})`}>{agentPortrait(persona).map((shape, index) => <Shape key={index} shape={shape}/>)}</G>
  </Svg>;
}

const TONE: Record<string, string> = {done: '#4ADE80', running: '#4ADE80', waiting: '#FBBF24', failed: palette.danger, cancelled: palette.muted, queued: palette.muted};

/** The dotted strip that fills as a helper works; lit dots breathe while it is busy. */
export function DotProgress({status, steps}: {status: string; steps?: number | null}) {
  const {tone, filled} = agentProgress({status, steps});
  const columns = 14, lit = Math.round(filled * columns);
  const pulse = useRef(new Animated.Value(1)).current;
  const busy = tone === 'running' || tone === 'waiting';
  useEffect(() => {
    if (!busy) return;
    let loop: Animated.CompositeAnimation | null = null, cancelled = false;
    void AccessibilityInfo.isReduceMotionEnabled().then(reduced => {
      if (reduced || cancelled) return;
      loop = Animated.loop(Animated.sequence([
        Animated.timing(pulse, {toValue: .35, duration: 700, easing: Easing.inOut(Easing.sin), useNativeDriver: true}),
        Animated.timing(pulse, {toValue: 1, duration: 700, easing: Easing.inOut(Easing.sin), useNativeDriver: true}),
      ]));
      loop.start();
    }).catch(() => {});
    return () => {cancelled = true; loop?.stop(); pulse.setValue(1);};
  }, [busy, pulse]);
  const row = (key: number) => <View key={key} style={s.dotRow}>{Array.from({length: columns}, (_, column) => <View key={column} style={[s.dot, column < lit && {backgroundColor: TONE[tone]}]}/>)}</View>;
  return <Animated.View style={{gap: 2.5, opacity: busy ? pulse : 1}} importantForAccessibility="no-hide-descendants">{[0, 1, 2].map(row)}</Animated.View>;
}

/** One helper: face, name, number, task, steps and progress. */
export function HelperCard({card, onOpen}: {card: AiTaskCard; onOpen: () => void}) {
  const ref = refOf(card), persona = agentPersona(ref), name = t(agentNameKey(persona));
  const active = aiTaskActive(card);
  const detail = card.status === 'failed' && card.error ? label(card.error) : active && card.current ? label(card.current) : '';
  return <Pressable accessibilityRole="button" accessibilityLabel={t('ai.helpers.open', {name})} onPress={onOpen} style={({pressed}) => [s.card, pressed && {opacity: .8}]}>
    <View style={s.top}>
      <AgentAvatar persona={persona} size={26}/>
      <Text style={s.name} numberOfLines={1}>{name}</Text>
      <Text style={s.number}>{agentNumber(ref)}</Text>
    </View>
    <Text style={s.task} numberOfLines={2}>{card.title}</Text>
    {detail ? <Text style={[s.detail, card.status === 'failed' && {color: palette.danger}]} numberOfLines={1}>{detail}</Text> : null}
    <View style={s.bottom}>
      <Text style={s.meta}>{card.status === 'running' || card.status === 'done' ? t('ai.helpers.steps', {count: card.steps ?? 0}) : t(`ai.project.task.${card.status}`)}</Text>
      <DotProgress status={card.status} steps={card.steps}/>
    </View>
  </Pressable>;
}

/** The helpers an answer started, under a foldable header. */
export function HelpersBlock({cards, onOpen}: {cards: AiTaskCard[]; onOpen: (taskId: string) => void}) {
  const [folded, setFolded] = useState(false);
  const active = cards.filter(aiTaskActive).length, done = cards.filter(card => card.status === 'done').length;
  const sorted = [...cards].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  return <View style={{gap: 10}}>
    <Pressable accessibilityRole="button" accessibilityState={{expanded: !folded}} onPress={() => setFolded(value => !value)} style={s.head} hitSlop={6}>
      {active ? <ActivityIndicator size="small" color={palette.accent}/> : <Icon name="users" size={15} color={palette.muted}/>}
      <Text style={s.headText}>{active ? t('ai.helpers.working', {done, total: cards.length}) : t('ai.helpers.done', {count: cards.length})}</Text>
      <Icon name={folded ? 'chevron-right' : 'chevron-down'} size={14} color={palette.muted}/>
    </Pressable>
    {folded ? null : <View style={{gap: 8}}>{sorted.map(card => <HelperCard key={card.taskId} card={card} onOpen={() => onOpen(card.taskId)}/>)}</View>}
  </View>;
}

/** Overlapping faces of the helpers an answer sums up. */
export function HelperFaces({cards}: {cards: AiTaskCard[]}) {
  return <View style={{flexDirection: 'row'}}>{cards.slice(0, 5).map((card, index) => <View key={card.taskId} style={[s.face, index > 0 && {marginLeft: -6}]}><AgentAvatar persona={agentPersona(refOf(card))} size={18}/></View>)}</View>;
}

const s = StyleSheet.create({
  head: {flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start'},
  headText: {fontSize: 13.5, color: palette.muted},
  card: {gap: 8, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 14, backgroundColor: palette.surface},
  top: {flexDirection: 'row', alignItems: 'center', gap: 10},
  name: {flex: 1, fontSize: 15, fontWeight: '600', color: palette.ink},
  number: {fontSize: 14, fontWeight: '700', color: palette.ink, fontVariant: ['tabular-nums'], letterSpacing: .5},
  task: {fontSize: 14.5, lineHeight: 20, color: palette.muted},
  detail: {fontSize: 12.5, color: palette.subtle},
  bottom: {flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12},
  meta: {fontSize: 12.5, color: palette.subtle},
  dotRow: {flexDirection: 'row', gap: 2.5},
  dot: {width: 3, height: 3, borderRadius: 1, backgroundColor: palette.line},
  face: {borderRadius: 10, borderWidth: 2, borderColor: palette.bg},
});
