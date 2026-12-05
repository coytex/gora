import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {palette} from '../../theme';
import type {SummaryLines, YesterdayLine} from '../../gora/home-today';

/**
 * «Сводка» under the greeting: up to three lines of plain text, no card. The fact of the moment, the quiet progress of the day
 * («Сделано 3 из 8») and «Вчера: …» (the first sentence of yesterday's analysis, a tap opens it; when it is not made yet, a quiet link
 * to make it). Nothing to say: nothing is drawn.
 */
export function DaySummary({summary, yesterday, onYesterday}: {summary: SummaryLines; yesterday: YesterdayLine; onYesterday: () => void}) {
  if (!summary.mood && !summary.progress && !yesterday) return null;
  return <View style={s.wrap}>
    {summary.mood ? <Text style={s.mood}>{summary.mood}</Text> : null}
    {summary.progress ? <Text style={s.quiet}>{summary.progress}</Text> : null}
    {yesterday ? <Pressable accessibilityRole="button" accessibilityLabel={yesterday.kind === 'ready' ? `Вчера: ${yesterday.text}. Открыть итоги` : 'Собрать итоги вчера'} onPress={onYesterday} style={s.link}>
      {yesterday.kind === 'ready'
        ? <Text numberOfLines={2} style={s.quiet}>Вчера: {yesterday.text}</Text>
        : <Text style={s.make}>Собрать итоги вчера</Text>}
    </Pressable> : null}
  </View>;
}

const s = StyleSheet.create({
  wrap: {paddingHorizontal: 16, paddingTop: 2, paddingBottom: 4},
  mood: {fontSize: 15, lineHeight: 22, color: palette.ink},
  quiet: {fontSize: 14, lineHeight: 20, color: palette.muted},
  link: {minHeight: 44, justifyContent: 'center'},
  make: {fontSize: 14, lineHeight: 20, fontWeight: '600', color: palette.accent},
});
