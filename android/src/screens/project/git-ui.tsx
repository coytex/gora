import React, {useEffect, useRef} from 'react';
import {Animated, Pressable, StyleSheet, Text, View} from 'react-native';
import {Icon} from '../../icons';
import {amount, spring, useReduceMotion} from '../../motion';
import {StateView} from '../../components/StateView';
import {procedureMissing} from '../../gora/capabilities';
import {palette} from '../../theme';

/** A check box with a 44 dp target: the box snaps to the accent, the tick pops in (still under Reduce motion). */
export function CheckBox({checked, onChange, label, disabled = false}: {checked: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean}) {
  const reduced = useReduceMotion(), mark = useRef(new Animated.Value(checked ? 1 : 0)).current;
  useEffect(() => {
    if (reduced) {mark.setValue(checked ? 1 : 0); return;}
    spring(mark, checked ? 1 : 0, checked ? 'pop' : 'snap').start();
  }, [checked, reduced, mark]);
  return <Pressable accessibilityRole="checkbox" accessibilityLabel={label} accessibilityState={{checked, disabled}} disabled={disabled} onPress={() => onChange(!checked)} style={s.hit}>
    <View style={[s.box, checked && s.boxOn, disabled && {opacity: .45}]}>
      <Animated.View style={{opacity: mark, transform: [{scale: mark.interpolate({inputRange: [0, 1], outputRange: [.6, 1]})}]}}><Icon name="check" size={16} color={palette.onAccent} strokeWidth={2.6}/></Animated.View>
    </View>
  </Pressable>;
}

/** «+12 −3»: the plus in the success colour, the minus in the danger one; nothing for a file with no counted lines. */
export function PlusMinus({additions, deletions, size = 13}: {additions: number; deletions: number; size?: number}) {
  if (!additions && !deletions) return null;
  return <Text accessibilityLabel={`Добавлено строк ${additions}, удалено ${deletions}`} style={[s.stat, {fontSize: size, lineHeight: size + 5}]}>
    <Text style={{color: palette.success}}>{`+${additions}`}</Text><Text style={{color: palette.muted}}> </Text><Text style={{color: palette.danger}}>{`−${deletions}`}</Text>
  </Text>;
}

/** Content that rises by `rise` dp and fades in the first time `visible` becomes true (the commit bar of «Изменения»). */
export function RiseIn({visible, children}: {visible: boolean; children: React.ReactNode}) {
  const progress = useRef(new Animated.Value(visible ? 1 : 0)).current, shown = useRef(visible);
  useEffect(() => {
    if (!visible || shown.current) return;
    shown.current = true; progress.setValue(0); spring(progress, 1, 'smooth', {kind: 'opacity'}).start();
  }, [visible, progress]);
  if (!visible) return null;
  return <Animated.View style={{opacity: progress, transform: [{translateY: progress.interpolate({inputRange: [0, 1], outputRange: [amount.rise, 0]})}]}}>{children}</Animated.View>;
}

/** The thin line above a list when a refresh failed but the list is still there. */
export function RefreshLine({onRetry, text = 'Не удалось обновить'}: {onRetry: () => void; text?: string}) {
  return <View accessibilityRole="alert" style={s.thin}>
    <Text style={s.thinText}>{text}</Text>
    <Pressable accessibilityRole="button" accessibilityLabel="Повторить" hitSlop={8} onPress={onRetry} style={s.thinAction}><Text style={s.thinLink}>Повторить</Text></Pressable>
  </View>;
}

const s = StyleSheet.create({
  hit: {width: 44, height: 44, alignItems: 'center', justifyContent: 'center'},
  box: {width: 22, height: 22, borderRadius: 6, borderWidth: 1.5, borderColor: palette.lineStrong, alignItems: 'center', justifyContent: 'center'},
  boxOn: {backgroundColor: palette.accent, borderColor: palette.accent},
  stat: {fontVariant: ['tabular-nums']},
  thin: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, minHeight: 36, paddingHorizontal: 16, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  thinText: {flex: 1, fontSize: 13, lineHeight: 18, color: palette.muted}, thinAction: {minHeight: 44, justifyContent: 'center'}, thinLink: {fontSize: 13, fontWeight: '600', color: palette.accent},
});

/** What every page of the project folder knows: the project, its folder on the server, its chat, and how to hand a line to that chat (the pages close, the chat shows). */
export type FolderCtx = {name: string; path: string; chatId: string; ask: (text: string, send?: boolean) => void;};

/** A server that does not have the procedure yet (the phone is ahead of it): a calm page instead of an error. */
export const SERVER_OLD = {title: 'Раздел заработает после обновления сервера', detail: 'Эту часть сервер пока не умеет. Обновите Gora на сервере.'};
export const serverTooOld = (code: string | undefined) => !!code && procedureMissing({code});
export const ServerOld = () => <StateView icon="info" title={SERVER_OLD.title} detail={SERVER_OLD.detail}/>;
