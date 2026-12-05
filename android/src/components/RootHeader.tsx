import React from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {palette} from '../theme';
import {Avatar} from './Avatar';
import {IconButton} from '../ui';
import {ConnectionStrip} from './ConnectionStrip';

/**
 * Root screens (A30 item 2): the serif title of the tab on the left (a subtitle under it when there is one), the tab's own actions,
 * and the avatar as the last icon on the right — a tap opens Настройки, a dot says there is a connection problem or an update.
 * `onBack` turns the row into a pushed page's header and drops the avatar.
 */
export function RootHeader({title, actions, subtitle, avatar = true, onBack}: {title: string; actions?: React.ReactNode; subtitle?: string; avatar?: boolean; onBack?: () => void}) {
  return <>
  <View style={s.bar}>
    {onBack && <IconButton name="arrow-left" label="Назад" onPress={onBack}/>}
    <View style={s.titles}>
      <Text numberOfLines={1} accessibilityRole="header" style={s.title}>{title}</Text>
      {subtitle ? <Text numberOfLines={1} style={s.subtitle}>{subtitle}</Text> : null}
    </View>
    {actions}
    {avatar && !onBack ? <Avatar/> : null}
  </View>
  {avatar && !onBack ? <ConnectionStrip/> : null}
  </>;
}
const s = StyleSheet.create({
  bar: {flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 64, paddingLeft: 16, paddingRight: 8, paddingVertical: 8, backgroundColor: palette.bg},
  titles: {flex: 1, minWidth: 0},
  title: {fontFamily: 'serif', fontSize: 26, lineHeight: 32, fontWeight: '700', letterSpacing: -.3, color: palette.ink},
  subtitle: {fontSize: 13, lineHeight: 17, color: palette.muted},
});
