import React, {useCallback, useEffect, useRef} from 'react';
import {Animated, Pressable, StyleSheet, Text, View} from 'react-native';
import {isReduced, tween} from '../../motion';
import {Icon} from '../../ui';
import {palette} from '../../theme';
import {FULL_DIM, FULL_FADE_MS} from '../../gora/preview-fullscreen';

/**
 * The one control of «На весь экран»: a small pill «Свернуть» at the bottom centre (the site's menus live at the top), solid on light and dark sites,
 * fading to low opacity after three seconds and back on any touch (`wake` is handed to the parent, which listens to touches on the whole screen).
 */
export function FullscreenPill({onClose, bind}: {onClose: () => void; bind: (wake: () => void) => void}) {
  const dim = useRef(new Animated.Value(1)).current, timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wake = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    if (isReduced()) dim.setValue(1); else tween(dim, 1, 'state', {kind: 'opacity'}).start();
    timer.current = setTimeout(() => {if (isReduced()) dim.setValue(FULL_DIM); else tween(dim, FULL_DIM, 'fade', {kind: 'opacity'}).start();}, FULL_FADE_MS);
  }, [dim]);
  useEffect(() => {bind(wake); wake(); return () => {if (timer.current) clearTimeout(timer.current);};}, [bind, wake]);
  return <View pointerEvents="box-none" style={s.dock}>
    <Animated.View style={{opacity: dim}}>
      <Pressable accessibilityRole="button" accessibilityLabel="Свернуть" hitSlop={8} onPress={onClose} style={s.pill}>
        <Icon name="close" size={16} color={palette.toastInk}/><Text style={s.text}>Свернуть</Text>
      </Pressable>
    </Animated.View>
  </View>;
}
const s = StyleSheet.create({
  dock: {position: 'absolute', left: 0, right: 0, bottom: 24, alignItems: 'center'},
  pill: {flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 18, borderRadius: 22, backgroundColor: palette.toast, shadowColor: '#000000', shadowOpacity: 0.3, shadowRadius: 8, shadowOffset: {width: 0, height: 2}, elevation: 6},
  text: {fontSize: 15, fontWeight: '600', color: palette.toastInk},
});
