import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {palette} from '../theme';
import {Icon} from '../ui';
import {cardStyles} from './card-styles';

/**
 * A line of the chat that is not a message (offline, a limit, a failure): the family card, a coloured icon on the left (only the icon
 * carries the tone, the ground is always `surfaceAlt`), the text 14/20 and, below, text actions (`ChatNoticeAction`) that may wrap.
 */
export function ChatNotice({tone = 'info', text, actions}: {tone?: 'info' | 'warning' | 'error'; text: string; actions?: React.ReactNode}) {
  const color = tone === 'error' ? palette.danger : tone === 'warning' ? palette.warning : palette.muted;
  return <View accessibilityRole={tone === 'error' ? 'alert' : 'text'} style={[cardStyles.card, s.box]}>
    <View style={s.row}>
      <View style={s.icon}><Icon name={tone === 'info' ? 'info' : 'alert'} size={18} color={color}/></View>
      <Text style={s.text} maxFontSizeMultiplier={1.3}>{text}</Text>
    </View>
    {actions ? <View style={s.actions}>{actions}</View> : null}
  </View>;
}

/** A text button of a notice: accent 14/600, a 44 dp target; `muted` for the quiet second choice. */
export function ChatNoticeAction({label, onPress, muted = false}: {label: string; onPress: () => void; muted?: boolean}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={4} style={({pressed}) => [s.action, pressed && {opacity: .6}]}>
    <Text style={[s.actionText, muted && {color: palette.muted}]} maxFontSizeMultiplier={1.3}>{label}</Text>
  </Pressable>;
}

const s = StyleSheet.create({
  box: {gap: 4, paddingVertical: 12},
  row: {flexDirection: 'row', alignItems: 'flex-start', gap: 12},
  icon: {height: 20, justifyContent: 'center'},
  text: {flex: 1, fontSize: 14, lineHeight: 20, color: palette.ink},
  actions: {flexDirection: 'row', flexWrap: 'wrap', columnGap: 20, marginLeft: 30},
  action: {minHeight: 44, justifyContent: 'center'},
  actionText: {fontSize: 14, lineHeight: 20, fontWeight: '600', color: palette.accent},
});
