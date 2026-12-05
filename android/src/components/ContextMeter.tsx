import React, {useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {CONTEXT_FULL_PERCENT, CONTEXT_WARN_PERCENT, tokenCount, type ContextMeterValue} from '../gora/context-usage';
import {palette} from '../theme';
import {Sheet} from '../ui';

const tone = (percent: number) => percent >= CONTEXT_FULL_PERCENT ? palette.danger : percent >= CONTEXT_WARN_PERCENT ? palette.warning : palette.muted;
/** What the sheet says when the room is running out; empty while there is plenty. */
export const contextAdvice = (percent: number): string => percent >= CONTEXT_FULL_PERCENT ? 'Места почти нет. Начните новую беседу, иначе ответы могут оборваться.'
  : percent >= CONTEXT_WARN_PERCENT ? 'Беседа заполняется. Для новой темы лучше начать новую беседу.' : '';

/**
 * How much of the model's memory this chat uses: one small percent in the chat header (muted, amber near the limit, red when full);
 * a tap opens a tiny sheet with the tokens. Nothing is drawn without a measure (the screen passes null).
 */
export function ContextMeter({value, initiallyOpen = false}: {value: ContextMeterValue; initiallyOpen?: boolean}) {
  const [open, setOpen] = useState(initiallyOpen);
  const color = tone(value.percent), advice = contextAdvice(value.percent);
  const approx = value.assumed ? 'около ' : '';
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel={`Контекст беседы заполнен на ${value.percent} процентов`} hitSlop={6} onPress={() => setOpen(true)} style={s.pill}>
      <View style={[s.dot, {backgroundColor: color}]}/>
      <Text maxFontSizeMultiplier={1.3} style={[s.text, {color}]}>{value.percent}%</Text>
    </Pressable>
    <Sheet visible={open} onClose={() => setOpen(false)} title="Контекст беседы">
      <View style={s.body}>
        <Text style={s.line}>{`Занято ${approx}${tokenCount(value.tokens)} из ${tokenCount(value.window)} токенов, ${value.percent}%.`}</Text>
        <View style={s.track}><View style={[s.fill, {width: `${Math.max(2, Math.min(100, value.percent))}%`, backgroundColor: color}]}/></View>
        {advice ? <Text style={[s.line, {color}]}>{advice}</Text> : <Text style={s.hint}>Это память модели в этой беседе: вопросы, ответы и файлы.</Text>}
      </View>
    </Sheet>
  </>;
}

const s = StyleSheet.create({
  pill: {flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 32, paddingHorizontal: 8},
  dot: {width: 6, height: 6, borderRadius: 3},
  text: {fontSize: 12.5, lineHeight: 16, fontWeight: '600'},
  body: {gap: 12},
  line: {fontSize: 15, lineHeight: 21, color: palette.ink},
  hint: {fontSize: 14, lineHeight: 20, color: palette.muted},
  track: {height: 4, borderRadius: 2, backgroundColor: palette.tinted, overflow: 'hidden'},
  fill: {height: 4, borderRadius: 2},
});
