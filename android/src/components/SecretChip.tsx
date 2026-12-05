import React, {createContext, useContext} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {palette} from '../theme';
import {Icon} from '../ui';
import type {SecretMeta} from '../gora/contracts';

/** The secrets of the open chat (name → meta) for the chips of its bubbles; null while unknown. */
export const SecretsContext = createContext<Map<string, SecretMeta> | null>(null);

/** «NAME ••••tail» with a key; a deleted secret reads «NAME · удалён». The value is never here. */
export function SecretChipView({name, tail, gone = false}: {name: string; tail?: string; gone?: boolean}) {
  const suffix = gone ? ' · удалён' : tail ? ` ••••${tail}` : '';
  return <View accessible accessibilityLabel={gone ? `Секрет ${name} удалён` : `Секрет ${name}, значение скрыто`} style={[s.chip, gone && s.gone]}>
    <Icon name="key" size={12} color={gone ? palette.subtle : palette.accent}/>
    <Text numberOfLines={1} ellipsizeMode="middle" style={[s.text, gone && s.goneText]}>{name}</Text>
    {suffix ? <Text numberOfLines={1} style={[s.tail, gone && s.goneText]}>{suffix}</Text> : null}
  </View>;
}
export function SecretChip({name}: {name: string}) {
  const map = useContext(SecretsContext), meta = map?.get(name);
  return <SecretChipView name={name} tail={meta?.last4} gone={!!map && !meta}/>;
}
/** A row of chips for the tokens of a text or a message. */
export function SecretChips({names, style}: {names: string[]; style?: object}) {
  const unique = [...new Set(names)];
  return unique.length ? <View style={[s.row, style]}>{unique.map(name => <SecretChip key={name} name={name}/>)}</View> : null;
}

const s = StyleSheet.create({
  row: {flexDirection: 'row', flexWrap: 'wrap', gap: 6},
  chip: {flexDirection: 'row', alignItems: 'center', gap: 5, maxWidth: '86%', height: 26, paddingHorizontal: 9, borderRadius: 13, backgroundColor: palette.accentSoft},
  gone: {backgroundColor: palette.surfaceAlt},
  text: {fontSize: 12.5, lineHeight: 17, fontWeight: '500', color: palette.ink, flexShrink: 1},
  tail: {fontSize: 12.5, lineHeight: 17, color: palette.muted, flexShrink: 0, fontVariant: ['tabular-nums']},
  goneText: {color: palette.subtle, textDecorationLine: 'line-through'},
});
