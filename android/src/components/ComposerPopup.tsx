import React, {useEffect, useRef} from 'react';
import {Animated, PixelRatio, Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import {amount, tween} from '../motion';
import {palette} from '../theme';
import {Icon, Skeleton, type IconName} from '../ui';
import {CHAT} from '../screens/chat/chat-metrics';

/**
 * The popup over the composer for «/» (A21) and «@» (A22): a few rows (five at a time, then it scrolls), optionally in titled groups,
 * lifting 8 dp and fading in over 180 ms (no stagger: the list is short). It is part of the composer, not a bar of its own.
 * A line in place of rows says why there are none («Нет такой команды», «Ничего не найдено», «Нет связи»).
 */
export type PopupRow = {key: string; icon: IconName; title: string; line?: string; /** «своя» on a command of the owner's */ tag?: string; onPress: () => void};
export type PopupSection = {key: string; title?: string; rows: PopupRow[]};
export const ROW_HEIGHT = 48;
const MAX_HEIGHT = 260;
export function ComposerPopup({sections, empty, note, loading = false, label}: {sections: PopupSection[]; empty?: string; note?: string; loading?: boolean; label: string}) {
  const enter = useRef(new Animated.Value(0)).current;
  useEffect(() => {tween(enter, 1, 'fade', {kind: 'opacity'}).start();}, [enter]);
  const scale = PixelRatio.getFontScale(), rows = sections.reduce((sum, section) => sum + section.rows.length, 0);
  const visible = Math.min(rows, 5) + sections.filter(section => section.title).length * .6;
  const maxHeight = Math.min(MAX_HEIGHT, Math.round(visible * ROW_HEIGHT * Math.max(1, scale)));
  return <Animated.View accessibilityLabel={label} accessibilityLiveRegion="polite" style={[s.popup, {opacity: enter, transform: [{translateY: enter.interpolate({inputRange: [0, 1], outputRange: [amount.rise, 0]})}]}]}>
    {note ? <Text style={s.note}>{note}</Text> : null}
    {loading && !rows ? <View style={s.pad}><Skeleton height={ROW_HEIGHT - 12} count={1}/></View> : null}
    {rows ? <ScrollView keyboardShouldPersistTaps="always" style={{maxHeight}} nestedScrollEnabled>
      {sections.map(section => section.rows.length ? <View key={section.key}>
        {section.title ? <Text style={s.title}>{section.title}</Text> : null}
        {section.rows.map(row => <Pressable key={row.key} accessibilityRole="button" accessibilityLabel={`${row.title}${row.line ? `. ${row.line}` : ''}${row.tag ? `. ${row.tag}` : ''}`} onPress={row.onPress} style={({pressed}) => [s.row, pressed && {backgroundColor: palette.sunken}]}>
          <Icon name={row.icon} size={20} color={palette.muted}/>
          <View style={s.text}>
            <Text numberOfLines={1} style={s.rowTitle}>{row.title}</Text>
            {row.line ? <Text numberOfLines={scale > 1.3 ? 2 : 1} style={s.line}>{row.line}</Text> : null}
          </View>
          {row.tag ? <Text style={s.tag}>{row.tag}</Text> : null}
        </Pressable>)}
      </View> : null)}
    </ScrollView> : !loading && empty ? <Text style={s.empty}>{empty}</Text> : null}
  </Animated.View>;
}

const s = StyleSheet.create({
  popup: {borderRadius: CHAT.cardRadius, backgroundColor: palette.surfaceAlt, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line, marginHorizontal: CHAT.composerMargin, marginBottom: CHAT.composerGap, overflow: 'hidden'},
  pad: {padding: 8},
  note: {fontSize: 12.5, color: palette.muted, paddingHorizontal: 14, paddingTop: 8},
  title: {fontSize: 13, lineHeight: 18, fontWeight: '600', color: palette.muted, paddingHorizontal: 16, paddingTop: 10, paddingBottom: 2},
  row: {flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: ROW_HEIGHT, paddingHorizontal: 16, paddingVertical: 6},
  text: {flex: 1, minWidth: 0},
  rowTitle: {fontSize: 16, lineHeight: 22, color: palette.ink},
  line: {fontSize: 13, color: palette.muted},
  tag: {fontSize: 12, color: palette.muted},
  empty: {fontSize: 14, color: palette.muted, paddingHorizontal: 14, paddingVertical: 14},
});
