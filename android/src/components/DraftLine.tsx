import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {palette} from '../theme';

/** «Не отправлено: Отправить / Удалить» (ОП-9): one muted line at the top of the thing whose text is only on this phone. */
export const UNSENT = 'Не отправлено';
export function DraftLine({text = UNSENT, send = 'Отправить', onSend, onDiscard, busy = false}: {text?: string; send?: string; onSend?: () => void; onDiscard: () => void; busy?: boolean}) {
  return <View accessibilityRole="summary" style={s.row}>
    <Text numberOfLines={2} style={s.text}>{text}</Text>
    {onSend ? <Pressable accessibilityRole="button" accessibilityLabel={send} disabled={busy} hitSlop={6} onPress={onSend} style={s.action}><Text style={[s.link, busy && {opacity: .5}]}>{send}</Text></Pressable> : null}
    <Pressable accessibilityRole="button" accessibilityLabel="Удалить черновик" hitSlop={6} onPress={onDiscard} style={s.action}><Text style={s.discard}>Удалить</Text></Pressable>
  </View>;
}
const s = StyleSheet.create({
  row: {flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, paddingLeft: 16, paddingRight: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  text: {flex: 1, fontSize: 13, lineHeight: 18, color: palette.muted},
  action: {minHeight: 44, minWidth: 44, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center'},
  link: {fontSize: 13, fontWeight: '600', color: palette.accent},
  discard: {fontSize: 13, color: palette.muted},
});
