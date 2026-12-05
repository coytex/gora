import React, {useEffect, useRef, useState} from 'react';
import {Animated, Pressable, StyleSheet, Text, View, useWindowDimensions} from 'react-native';
import {isReduced, tween} from '../motion';
import {t} from '../ai-text';
import {Native} from '../native';
import {isDark, palette} from '../theme';
import {Icon, Sheet, useConfirm, useToast} from '../ui';
import type {IconName} from '../icons';
import {plainText} from './message-text';

/**
 * What the long-press sheet of one message offers (A18). The text group is always there; the conversation group is only given for chats
 * that can write (none in a task, a helper or for the viewer): the screen leaves `onRetry`, `onFork`, `onRollback` out then.
 * `busy`: the rollback is running (a spinner word in its row). `offline`: the conversation rows answer «Нет связи» instead of running.
 */
export type MenuTarget = {
  markdown: string; own?: boolean; speaking?: boolean;
  onSpeak?: () => void; onStopSpeaking?: () => void;
  onRetry?: () => void; onFork?: () => void; onRollback?: () => void;
  busy?: boolean; offline?: boolean;
};
type Row = {id: string; icon: IconName; label: string; detail?: string; run: () => void; disabled?: boolean};

export function MessageMenu({target, onClose}: {target: MenuTarget | null; onClose: () => void}) {
  const toast = useToast(), confirm = useConfirm();
  const [selecting, setSelecting] = useState<string | null>(null);
  const copy = (text: string) => void Native.copyText(text).then(() => toast.show(t('ai.copied'), 'success')).catch(() => {});
  const gated = (run?: () => void) => () => {if (target?.offline) toast.show('Нет связи', 'info'); else run?.();};
  const text: Row[] = target ? [
    {id: 'copy', icon: 'copy', label: t('ai.copy'), run: () => copy(target.markdown)},
    {id: 'select', icon: 'pen', label: t('msg.select'), run: () => setTimeout(() => setSelecting(plainText(target.markdown)), 280)},
    ...(target.speaking && target.onStopSpeaking ? [{id: 'speak', icon: 'volume' as const, label: 'Остановить озвучивание', run: target.onStopSpeaking}]
      : target.onSpeak ? [{id: 'speak', icon: 'volume' as const, label: 'Озвучить', run: target.onSpeak}] : []),
  ] : [];
  const chat: Row[] = target ? [
    ...(target.onRetry ? [{id: 'retry', icon: 'refresh' as const, label: t('msg.retry'), run: gated(target.onRetry)}] : []),
    ...(target.onFork ? [{id: 'fork', icon: 'branch' as const, label: 'Ответвить отсюда', run: gated(target.onFork)}] : []),
    ...(target.onRollback ? [{id: 'rollback', icon: 'undo' as const, label: 'Вернуться к этому месту', detail: target.busy ? 'Возвращаем…' : undefined, disabled: target.busy,
      run: gated(() => confirm.ask({title: 'Вернуться к этому месту?', text: 'Сообщения после этого будут убраны, файлы проекта вернутся к состоянию на тот момент.', confirm: 'Вернуться', danger: true, onConfirm: () => target.onRollback?.()}))}] : []),
  ] : [];
  const row = (item: Row) => <MenuRow key={item.id} item={item} onPress={() => {onClose(); item.run();}}/>;
  return <>
    <Sheet visible={!!target} onClose={onClose}>
      <View style={s.list}>
        {text.map(row)}
        {chat.length ? <View style={s.gap} accessibilityRole="none"/> : null}
        {chat.map(row)}
      </View>
    </Sheet>
    {confirm.sheet}
    <Sheet visible={selecting !== null} onClose={() => setSelecting(null)} title={t('msg.selectTitle')}>
      <Text selectable style={s.text}>{selecting ?? ''}</Text>
    </Sheet>
  </>;
}
/** One row of the sheet: 52 dp, a 20 dp glyph, the word at 16, no dividers; `detail` is the quiet word at the end («Возвращаем…»). */
function MenuRow({item, onPress}: {item: Row; onPress: () => void}) {
  const color = item.disabled ? palette.subtle : palette.ink;
  return <Pressable accessibilityRole="button" accessibilityLabel={item.detail ? `${item.label}. ${item.detail}` : item.label} accessibilityState={{disabled: !!item.disabled}} disabled={item.disabled} onPress={onPress}
    style={({pressed}) => [s.row, pressed && {backgroundColor: palette.surfaceAlt}]}>
    <Icon name={item.icon} size={20} color={color} strokeWidth={1.7}/>
    <Text numberOfLines={2} maxFontSizeMultiplier={1.3} style={[s.rowText, {color}]}>{item.label}</Text>
    {item.detail ? <Text style={s.rowDetail} maxFontSizeMultiplier={1.3}>{item.detail}</Text> : null}
  </Pressable>;
}
/** A small separator pill: the day of the messages below it. */
export function DaySeparator({label}: {label: string}) {
  return <View style={s.day}><Text style={s.dayText}>{label}</Text></View>;
}
/**
 * The round «вниз» button of a long chat; `fresh` messages came while the owner was reading history: a pill with a dot and «Новые».
 * It places itself: an absolute strip `bottom` dp above the bottom of the chat (the screen passes the composer zone plus 12), centred
 * like the sample chats, or at the right edge with `align="right"`; on a screen narrower than 360 dp the centred button moves to the
 * left so it never meets the floating agents button. It appears with a fade and an 8 dp rise (no motion under Reduce motion).
 */
export function ScrollDown({onPress, fresh = 0, bottom = 12, align = 'center'}: {onPress: () => void; fresh?: number; bottom?: number; align?: 'center' | 'right'}) {
  const width = useWindowDimensions().width, show = useRef(new Animated.Value(isReduced() ? 1 : 0)).current;
  useEffect(() => {tween(show, 1, 'fade', {kind: 'opacity'}).start();}, [show]);
  const side = align === 'right' ? 'flex-end' : width < 360 ? 'flex-start' : 'center';
  return <View pointerEvents="box-none" style={[s.strip, {bottom, alignItems: side}, side !== 'center' && {paddingHorizontal: 16}]}>
    <Animated.View style={{opacity: show, transform: [{translateY: show.interpolate({inputRange: [0, 1], outputRange: [8, 0]})}]}}>
      <Pressable accessibilityRole="button" accessibilityLabel={fresh ? `${t('msg.down')}. Новые сообщения` : t('msg.down')} onPress={onPress} hitSlop={4} style={({pressed}) => [fresh ? s.downFresh : s.down, pressed && {opacity: .7}]}>
        {fresh ? <View style={s.dot}/> : null}
        {fresh ? <Text style={s.freshText} maxFontSizeMultiplier={1.3}>Новые</Text> : null}
        <Icon name="arrow-down" size={20} color={palette.ink}/>
      </Pressable>
    </Animated.View>
  </View>;
}
const shell = {height: 44, minWidth: 44, borderRadius: 22, alignItems: 'center' as const, justifyContent: 'center' as const, backgroundColor: palette.surfaceAlt, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.lineStrong, boxShadow: isDark ? '0px 2px 8px rgba(0,0,0,0.25)' : '0px 2px 8px rgba(0,0,0,0.12)'};
const s = StyleSheet.create({
  text: {fontSize: 16, lineHeight: 24, color: palette.ink},
  list: {marginHorizontal: -16, paddingBottom: 8},
  gap: {height: 8},
  row: {flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 52, paddingHorizontal: 24, paddingVertical: 8},
  rowText: {flex: 1, fontSize: 16, lineHeight: 22},
  rowDetail: {fontSize: 14, lineHeight: 20, color: palette.muted},
  day: {alignSelf: 'center', paddingHorizontal: 12, paddingVertical: 4, borderRadius: 999, backgroundColor: palette.tinted},
  dayText: {fontSize: 12, fontWeight: '600', color: palette.muted},
  strip: {position: 'absolute', left: 0, right: 0},
  down: shell,
  downFresh: {...shell, flexDirection: 'row', gap: 8, paddingHorizontal: 16},
  dot: {width: 8, height: 8, borderRadius: 4, backgroundColor: palette.accent},
  freshText: {fontSize: 14, lineHeight: 20, fontWeight: '600', color: palette.ink},
});
