import React, {useCallback, useRef, useState} from 'react';
import {Pressable, StyleSheet, Text, View, type NativeScrollEvent, type NativeSyntheticEvent} from 'react-native';
import {palette} from '../theme';
import {IconButton, ScreenHeader} from '../ui-base';

/**
 * ОП-1: the header of a service hub (Память, Файлы...): back on the left, the title in the large serif 28 with a live subtitle, at most two
 * icons on the right. On scroll it folds into the one-line sans 17 header. `useHubCollapse` gives the scroll handler and the state.
 */
export function useHubCollapse(threshold = 36) {
  const [collapsed, setCollapsed] = useState(false), state = useRef(false);
  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const next = event.nativeEvent.contentOffset.y > threshold;
    if (next !== state.current) {state.current = next; setCollapsed(next);}
  }, [threshold]);
  return {collapsed, onScroll, scrollEventThrottle: 32};
}
export function HubHeader({title, subtitle, back, actions, collapsed = false, onSubtitlePress, subtitleLabel}: {title: string; subtitle?: string; back: () => void; actions?: React.ReactNode; collapsed?: boolean; /** the subtitle is a control (Календарь: the month brings you back to today) */ onSubtitlePress?: () => void; subtitleLabel?: string}) {
  if (collapsed) return <ScreenHeader title={title} subtitle={subtitle} back={back} action={actions}/>;
  return <View style={s.bar}>
    <IconButton name="arrow-left" label="Назад" onPress={back}/>
    <View style={s.titles}>
      <Text numberOfLines={2} accessibilityRole="header" style={s.title}>{title}</Text>
      {subtitle ? onSubtitlePress ? <Pressable accessibilityRole="button" accessibilityLabel={subtitleLabel ?? subtitle} onPress={onSubtitlePress} hitSlop={{top: 6, bottom: 10}} style={s.subtitlePress}><Text numberOfLines={1} style={s.subtitle}>{subtitle}</Text></Pressable> : <Text numberOfLines={1} style={s.subtitle}>{subtitle}</Text> : null}
    </View>
    {actions}
  </View>;
}
const s = StyleSheet.create({
  bar: {flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 64, paddingLeft: 8, paddingRight: 8, paddingVertical: 8, backgroundColor: palette.bg},
  titles: {flex: 1, minWidth: 0},
  title: {fontFamily: 'serif', fontSize: 28, lineHeight: 34, fontWeight: '700', letterSpacing: -.3, color: palette.ink},
  subtitle: {fontSize: 13, lineHeight: 17, color: palette.muted}, subtitlePress: {alignSelf: 'flex-start', minHeight: 24, justifyContent: 'center'},
});
