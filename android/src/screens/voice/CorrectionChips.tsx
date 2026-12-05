import React, {useMemo, useState} from 'react';
import {Pressable, ScrollView, StyleSheet, Text} from 'react-native';
import {corrections, vocabulary, vocabularyUnavailable} from '../../gora/vocabulary';
import {errorText} from '../../native';
import {palette, radius} from '../../theme';
import {Icon, useToast} from '../../ui';

/**
 * 2.0.0-beta.13 «Исправить»: the user edited a recognised transcript — every changed word or phrase gets a chip
 * «Запомнить «X»» that puts X (with what was heard as an alias) into the recognition vocabulary. Renders nothing when the
 * texts match. One row, scrolls sideways.
 */
export function CorrectionChips({recognised, edited, style}: {recognised: string; edited: string; style?: object}) {
  const toast = useToast();
  const [done, setDone] = useState<Set<string>>(new Set()), [busy, setBusy] = useState<string | null>(null);
  const items = useMemo(() => recognised && edited && recognised !== edited ? corrections(recognised, edited) : [], [recognised, edited]);
  if (!items.length) return null;
  const remember = async (term: string, heard: string) => {
    if (done.has(term) || busy) return;
    setBusy(term);
    try {await vocabulary.add(term, heard ? [heard] : []); setDone(previous => new Set(previous).add(term)); toast.show('Добавлено в словарь');}
    catch (failure) {toast.show(vocabularyUnavailable(failure) ? 'Словарь появится после обновления сервера' : errorText(failure), 'error');}
    finally {setBusy(null);}
  };
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={style} contentContainerStyle={s.row}>
    {items.map(item => {
      const saved = done.has(item.term);
      return <Pressable key={item.term} accessibilityRole="button" accessibilityLabel={saved ? `«${item.term}» в словаре` : `Запомнить «${item.term}»${item.heard ? `, слышалось как «${item.heard}»` : ''}`}
        accessibilityState={{disabled: saved || busy === item.term}} disabled={saved || busy === item.term} onPress={() => void remember(item.term, item.heard)}
        style={({pressed}) => [s.chip, saved && s.chipDone, pressed && {opacity: .7}]}>
        <Icon name={saved ? 'check' : 'bookmark'} size={13} color={saved ? palette.success : palette.accent}/>
        <Text numberOfLines={1} style={[s.text, saved && {color: palette.success}]}>{saved ? `«${item.term}» в словаре` : `Запомнить «${item.term}»`}</Text>
      </Pressable>;
    })}
  </ScrollView>;
}

const s = StyleSheet.create({
  row: {flexDirection: 'row', gap: 6, paddingRight: 8},
  chip: {flexDirection: 'row', alignItems: 'center', gap: 5, height: 28, paddingHorizontal: 10, borderRadius: radius.pill, backgroundColor: palette.accentSoft, maxWidth: 260},
  chipDone: {backgroundColor: palette.successSoft},
  text: {fontSize: 12.5, fontWeight: '600', color: palette.accentInk, flexShrink: 1},
});
