import React, {useEffect, useRef} from 'react';
import {Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import {Roll} from '../motion';
import {palette} from '../theme';
import {Icon, IconButton} from '../ui';
import {hitLabel, MIN_QUERY} from '../gora/conversation';

/**
 * Search in the chat (A17): a strip under the header with the field, «2 из 7», the two arrows and «Закрыть». Big fonts put the controls
 * on a second row. `earlier`: the loaded part has nothing and older messages exist («Искать в более ранних сообщениях»).
 */
export function ChatSearchBar({query, onQuery, current, count, onStep, onClose, offline = false, earlier, searching, onSearchEarlier, capped, onMore}: {
  query: string; onQuery: (value: string) => void; current: number; count: number; onStep: (direction: 1 | -1) => void; onClose: () => void; offline?: boolean;
  earlier?: boolean; searching?: string | null; onSearchEarlier?: () => void; capped?: boolean; onMore?: () => void;
}) {
  const input = useRef<React.ComponentRef<typeof TextInput>>(null);
  useEffect(() => {const timer = setTimeout(() => input.current?.focus(), 60); return () => clearTimeout(timer);}, []);
  const short = query.trim().length < MIN_QUERY;
  const note = offline ? 'Только в загруженном' : short ? '' : count ? '' : searching ? searching : 'Ничего не найдено';
  return <View style={s.bar} accessibilityRole="search">
    <View style={s.row}>
      <Icon name="search" size={18} color={palette.muted}/>
      <TextInput ref={input} value={query} onChangeText={onQuery} placeholder="Найти в чате" placeholderTextColor={palette.subtle} style={s.input} accessibilityLabel="Найти в чате"
        returnKeyType="search" blurOnSubmit={false} onSubmitEditing={() => onStep(1)} autoCorrect={false}/>
      {query ? <Pressable accessibilityRole="button" accessibilityLabel="Очистить" hitSlop={10} onPress={() => onQuery('')} style={s.clear}><Icon name="close" size={16} color={palette.muted}/></Pressable> : null}
    </View>
    <View style={s.controls}>
      <View style={s.count}>{count && !short ? <><Roll value={current + 1} style={s.countText}/><Text style={s.countText}> из {count}</Text></> : <Text style={s.countText} numberOfLines={1}>{note}</Text>}</View>
      <IconButton name="arrow-up" label="Вверх" size={44} disabled={!count} onPress={() => onStep(-1)}/>
      <IconButton name="arrow-down" label="Вниз" size={44} disabled={!count} onPress={() => onStep(1)}/>
      <Pressable accessibilityRole="button" accessibilityLabel="Закрыть" hitSlop={6} onPress={onClose} style={s.close}><Text style={s.closeText}>Закрыть</Text></Pressable>
    </View>
    {earlier && !short && !count && !offline ? <Pressable accessibilityRole="button" disabled={!!searching} onPress={onSearchEarlier} style={s.more}><Text style={s.moreText}>{searching || 'Искать в более ранних сообщениях'}</Text></Pressable> : null}
    {capped && count ? <Pressable accessibilityRole="button" onPress={onMore} style={s.more}><Text style={s.moreText}>Показать ещё результаты</Text></Pressable> : null}
  </View>;
}
export const searchLabel = hitLabel;

const s = StyleSheet.create({
  bar: {paddingHorizontal: 12, paddingTop: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line, backgroundColor: palette.bg},
  row: {flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 10, borderRadius: 12, backgroundColor: palette.surfaceAlt},
  input: {flex: 1, minHeight: 44, fontSize: 16, color: palette.ink, paddingVertical: 0},
  clear: {minWidth: 32, minHeight: 44, alignItems: 'center', justifyContent: 'center'},
  controls: {flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', minHeight: 48},
  count: {flex: 1, minWidth: 90, flexDirection: 'row', alignItems: 'center'},
  countText: {fontSize: 13.5, color: palette.muted},
  close: {minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 8},
  closeText: {fontSize: 14, fontWeight: '600', color: palette.accent},
  more: {minHeight: 44, justifyContent: 'center'},
  moreText: {fontSize: 14, fontWeight: '600', color: palette.accent},
});
