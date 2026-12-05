import React from 'react';
import {Animated, Pressable, StyleSheet, View} from 'react-native';
import {useSession} from '../gora/session';
import {avatarLabel, avatarSignal, useUpdateSignal} from '../gora/shell-state';
import {palette} from '../theme';
import {AiMarkTile} from './AiMark';
import {useTabs} from '../tabs';
import {amount, metrics, usePress} from '../motion';

/**
 * The avatar at the right end of a root's header (A30 item 2): a 32 dp circle with Gora's mark on `tinted`, a 44 dp tap area, and the
 * one dot of the app — `warning` for a connection problem, `accent` for an update while there is no problem. A tap opens Настройки
 * on the stack of the current tab; the first line of Настройки says what the dot means. No long press.
 */
export function Avatar() {
  const tabs = useTabs(), session = useSession(), update = useUpdateSignal(), press = usePress(amount.tapScale);
  const signal = avatarSignal(session, update);
  return <Pressable accessibilityRole="button" accessibilityLabel={avatarLabel(signal)} hitSlop={6} onPress={() => tabs.openProfile()} onPressIn={press.onPressIn} onPressOut={press.onPressOut} style={s.hit}>
    <Animated.View style={[s.circle, {transform: [{scale: press.scale}]}]}>
      <AiMarkTile size={20}/>
      {signal ? <View testID="avatar-dot" style={[s.dot, {backgroundColor: signal === 'warning' ? palette.warning : palette.accent}]}/> : null}
    </Animated.View>
  </Pressable>;
}

const s = StyleSheet.create({
  hit: {width: 44, height: 44, alignItems: 'center', justifyContent: 'center'},
  circle: {width: metrics.avatar, height: metrics.avatar, borderRadius: metrics.avatar / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: palette.tinted},
  dot: {position: 'absolute', top: -2, right: -2, width: 10, height: 10, borderRadius: 5, borderWidth: 1.5, borderColor: palette.bg},
});
