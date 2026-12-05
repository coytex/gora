import React from 'react';
import {ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import {palette} from '../theme';
import {Icon} from '../ui';
import type {SecretOfferState} from '../gora/secrets';
import type {SecretScope} from '../gora/contracts';

type Props = {offer: SecretOfferState; onEdit: (patch: {name?: string; scope?: SecretScope}) => void; onAccept: () => void; onDismiss: () => void};

/**
 * A pasted key was cut out of the field: one compact card above the composer. NAME is prefilled and editable, the scope is «Проект» or
 * «Все проекты» (only the second where no project is known), «Сохранить» stores the value on the server, «Как текст» puts it back.
 */
export function SecretOffer({offer, onEdit, onAccept, onDismiss}: Props) {
  const {name, scope, canProject, more, tail, busy, error, replaces} = offer;
  const scopes: {value: SecretScope; label: string}[] = canProject ? [{value: 'project', label: 'Проект'}, {value: 'global', label: 'Все проекты'}] : [{value: 'global', label: 'Все проекты'}];
  return <View style={s.card} accessibilityLabel="Сохранить ключ как секрет">
    <View style={s.head}>
      <Icon name="key" size={16} color={palette.accent}/>
      <Text style={s.title} numberOfLines={1}>Сохранить как секрет</Text>
      <Text style={s.tail}>{`••••${tail}${more ? ` · ещё ${more}` : ''}`}</Text>
    </View>
    <TextInput value={name} onChangeText={value => onEdit({name: value})} autoCapitalize="characters" autoCorrect={false} spellCheck={false} maxLength={64} editable={!busy}
      accessibilityLabel="Имя секрета" placeholder="ИМЯ_СЕКРЕТА" placeholderTextColor={palette.subtle} style={s.name}/>
    {error ? <Text style={s.error}>{error}</Text> : replaces ? <Text style={s.hint}>Такой секрет уже есть: значение заменится</Text> : null}
    <View style={s.actions}>
      {(() => {
        const current = scopes.find(item => item.value === scope) ?? scopes[0], other = scopes.find(item => item.value !== current.value);
        return <Pressable accessibilityRole="button" accessibilityLabel={`Область: ${current.label}${other ? `. Нажмите, чтобы выбрать «${other.label}»` : ''}`} accessibilityState={{disabled: busy || !other}} disabled={busy || !other} hitSlop={6}
          onPress={() => other && onEdit({scope: other.value})} style={[s.scope, s.scopeOn]}>
          <Text style={[s.scopeText, s.scopeTextOn]} numberOfLines={1}>{current.label}</Text>
          {other ? <Icon name="repeat" size={12} color={palette.accent}/> : null}
        </Pressable>;
      })()}
      <View style={{flex: 1}}/>
      <Pressable accessibilityRole="button" accessibilityLabel="Вставить как текст" disabled={busy} hitSlop={6} onPress={onDismiss} style={s.text}><Text style={s.textLabel}>Как текст</Text></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="Сохранить как секрет" disabled={busy} hitSlop={6} onPress={onAccept} style={[s.save, busy && {opacity: .7}]}>
        {busy ? <ActivityIndicator size="small" color={palette.onAccent}/> : <Text style={s.saveLabel}>Сохранить</Text>}
      </Pressable>
    </View>
  </View>;
}

const s = StyleSheet.create({
  card: {gap: 8, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 14, backgroundColor: palette.surfaceAlt, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  head: {flexDirection: 'row', alignItems: 'center', gap: 8},
  title: {flex: 1, fontSize: 14, lineHeight: 19, fontWeight: '600', color: palette.ink},
  tail: {fontSize: 12.5, lineHeight: 17, color: palette.muted, fontVariant: ['tabular-nums']},
  name: {height: 36, paddingHorizontal: 10, borderRadius: 10, backgroundColor: palette.bg, color: palette.ink, fontSize: 14, fontFamily: 'monospace'},
  scopes: {flexDirection: 'row', gap: 4},
  scope: {height: 30, flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 1, paddingHorizontal: 10, borderRadius: 15, backgroundColor: palette.sunken},
  scopeOn: {backgroundColor: palette.accentSoft},
  scopeText: {fontSize: 13, lineHeight: 18, color: palette.muted},
  scopeTextOn: {color: palette.accent, fontWeight: '600'},
  hint: {fontSize: 12.5, lineHeight: 17, color: palette.muted},
  error: {fontSize: 12.5, lineHeight: 17, color: palette.danger},
  actions: {flexDirection: 'row', alignItems: 'center', gap: 6},
  text: {minHeight: 40, minWidth: 44, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center'},
  textLabel: {fontSize: 14, fontWeight: '500', color: palette.muted},
  save: {minHeight: 40, minWidth: 0, paddingHorizontal: 16, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: palette.accent},
  saveLabel: {fontSize: 14, fontWeight: '600', color: palette.onAccent},
});
