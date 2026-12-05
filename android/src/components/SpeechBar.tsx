import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {messageSpeech} from '../gora/message-speech';
import {palette} from '../theme';
import {Icon} from '../ui';

/** The mini-player over the composer while a message is read aloud (A18 / D47): «Озвучивание» and one word «Остановить». */
export function SpeechBar({starting}: {starting?: boolean}) {
  return <View style={s.bar} accessibilityLiveRegion="polite">
    <Icon name="volume" size={18} color={palette.accent}/>
    <Text style={s.text} numberOfLines={1}>{starting ? 'Озвучивание · Готовим голос…' : 'Озвучивание'}</Text>
    <Pressable accessibilityRole="button" accessibilityLabel="Остановить озвучивание" hitSlop={6} onPress={() => messageSpeech.stop()} style={s.stop}><Text style={s.stopText}>Остановить</Text></Pressable>
  </View>;
}
const s = StyleSheet.create({
  bar: {flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 12, paddingLeft: 12, minHeight: 44, borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  text: {flex: 1, fontSize: 14, color: palette.ink},
  stop: {minHeight: 44, minWidth: 44, justifyContent: 'center', paddingHorizontal: 8},
  stopText: {fontSize: 14, fontWeight: '600', color: palette.accent},
});
