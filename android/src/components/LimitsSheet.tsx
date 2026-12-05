import React, {useCallback, useEffect, useState} from 'react';
import {Animated, StyleSheet, Text, View, Pressable} from 'react-native';
import {limitLines, limitsFor, loadLimits, refreshLimits, type LimitLine} from '../gora/conversation-actions';
import type {LimitsOverview} from '../gora/contracts';
import {creditsText, estimateShown, estimateText, momentText, NOTE_TEXT} from '../gora/settings/limits';
import {hasRoute} from '../gora/cross-routes';
import {palette} from '../theme';
import {Button, Sheet} from '../ui';
import {tween} from '../motion';

const TONE = {accent: palette.accent, warning: palette.warning, danger: palette.danger} as const;
function Bar({percent, tone}: {percent: number; tone: LimitLine['tone']}) {
  const value = React.useRef(new Animated.Value(0)).current;
  useEffect(() => {tween(value, Math.max(0, Math.min(100, percent)) / 100, 'fade').start();}, [percent, value]);
  return <View style={s.track}><Animated.View style={[s.fill, {backgroundColor: TONE[tone], transform: [{scaleX: value}]}]}/></View>;
}

/** «Лимиты · Claude» (A26): the windows of this chat's provider, a bar under each, «Сменить модель» when exhausted. The context row waits for S-A6. */
export function LimitsSheet({visible, onClose, provider, providerLabel, canChangeModel, onChangeModel, onAll}: {visible: boolean; onClose: () => void; provider: string | null; providerLabel: string; canChangeModel: boolean; onChangeModel?: () => void; onAll?: () => void}) {
  const [data, setData] = useState<LimitsOverview | null>(null), [state, setState] = useState<'loading' | 'ready' | 'error' | 'missing'>('loading');
  const load = useCallback(async (refresh: boolean) => {
    setState(previous => previous === 'ready' ? previous : 'loading');
    const result = await (refresh ? refreshLimits() : loadLimits());
    if (result.ok) {setData(result.value); setState('ready');} else setState(result.missing ? 'missing' : data ? 'ready' : 'error');
  }, [data]);
  useEffect(() => {if (visible) void load(false);}, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  const now = Date.now(), info = limitsFor(data, provider), lines = limitLines(info, now), exhausted = lines.some(line => line.state === 'exhausted');
  const until = info?.blockedUntil && info.blockedUntil > now ? info.blockedUntil : null;
  const credits = info ? creditsText(info.credits) : null, estimate = info && estimateShown(info) ? estimateText(info.estimate) : null, note = info?.note ? NOTE_TEXT[info.note] : null;
  const nothing = !lines.length && !credits && !estimate && !note && !until;
  return <Sheet visible={visible} onClose={onClose} title={`Лимиты · ${providerLabel}`}>
    {state === 'loading' ? <View style={{gap: 16}}>{[0, 1].map(item => <View key={item} style={s.skeleton}/>)}</View> : null}
    {state === 'error' || state === 'missing' ? <View style={{gap: 12}}>
      <Text style={s.text}>{state === 'missing' ? 'Этот сервер ещё не отдаёт лимиты.' : 'Лимиты не загрузились'}</Text>
      {state === 'error' ? <Button title="Обновить" variant="secondary" icon="refresh" onPress={() => void load(true)}/> : null}
    </View> : null}
    {state === 'ready' && nothing ? <Text style={s.text}>Для этого движка лимитов нет.</Text> : null}
    {state === 'ready' ? lines.map(line => <View key={line.id} style={s.line}><Text style={[s.text, line.state === 'unknown' || line.state === 'expired' ? s.muted : null]}>{line.text}</Text><Bar percent={line.fill} tone={line.tone}/></View>) : null}
    {state === 'ready' && credits ? <Text style={s.muted}>{credits}</Text> : null}
    {state === 'ready' && estimate ? <Text style={s.muted}>{estimate}</Text> : null}
    {state === 'ready' && note ? <Text style={s.muted}>{note}</Text> : null}
    {state === 'ready' && until ? <Text style={s.warn}>{exhausted ? 'Лимит исчерпан' : 'Запросы отклоняются'} до {momentText(until, now)}</Text> : null}
    {exhausted && canChangeModel && onChangeModel ? <Button title="Сменить модель" icon="sparkles" onPress={() => {onClose(); setTimeout(onChangeModel, 280);}}/> : null}
    {hasRoute('limits') && onAll ? <Pressable accessibilityRole="button" onPress={onAll} style={s.all}><Text style={s.allText}>Все лимиты</Text></Pressable> : null}
  </Sheet>;
}
const s = StyleSheet.create({
  text: {fontSize: 15, lineHeight: 21, color: palette.ink},
  muted: {fontSize: 14, lineHeight: 20, color: palette.muted},
  warn: {fontSize: 14, lineHeight: 20, color: palette.danger},
  line: {gap: 8},
  track: {height: 4, borderRadius: 2, backgroundColor: palette.tinted, overflow: 'hidden'},
  fill: {height: 4, borderRadius: 2, width: '100%', transformOrigin: 'left'},
  skeleton: {height: 28, borderRadius: 6, backgroundColor: palette.surfaceAlt},
  all: {minHeight: 44, justifyContent: 'center'},
  allText: {fontSize: 15, fontWeight: '600', color: palette.accent},
});
